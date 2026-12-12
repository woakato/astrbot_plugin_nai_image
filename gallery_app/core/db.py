"""SQLite 索引层。

只存元数据（路径、尺寸、提示词、标记），图片本体始终留在来源目录里，
扫描只做「读 header + 读侧写文件」，不做任何复制或移动。
"""

from __future__ import annotations

import base64
import json
import sqlite3
import time
from pathlib import Path
from typing import Any, Iterable

SCHEMA_VERSION = 4

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sources (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    name      TEXT NOT NULL,
    root      TEXT NOT NULL UNIQUE,
    adapter   TEXT NOT NULL,
    enabled   INTEGER NOT NULL DEFAULT 1,
    last_scan REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS images (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id   INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    rel_path    TEXT NOT NULL,
    mtime_ns    INTEGER NOT NULL,
    size        INTEGER NOT NULL,
    sha256      TEXT,
    width       INTEGER,
    height      INTEGER,
    ext         TEXT,
    prompt      TEXT NOT NULL DEFAULT '',
    model       TEXT,
    steps       INTEGER,
    scale       REAL,
    seed        TEXT,
    sampler     TEXT,
    transport   TEXT,
    extra_json  TEXT,
    nsfw        INTEGER NOT NULL DEFAULT 0,
    nsfw_src    TEXT NOT NULL DEFAULT 'none',
    favorite    INTEGER NOT NULL DEFAULT 0,
    created_at  REAL NOT NULL,
    deleted_at  REAL,
    UNIQUE (source_id, rel_path)
);

CREATE INDEX IF NOT EXISTS idx_images_order
    ON images (deleted_at, mtime_ns DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_images_nsfw
    ON images (nsfw, deleted_at);
CREATE INDEX IF NOT EXISTS idx_images_source
    ON images (source_id, deleted_at);
"""

_IMAGE_COLUMNS = (
    "source_id",
    "rel_path",
    "mtime_ns",
    "size",
    "sha256",
    "width",
    "height",
    "ext",
    "prompt",
    "model",
    "steps",
    "scale",
    "seed",
    "sampler",
    "transport",
    "extra_json",
    "nsfw",
    "nsfw_src",
)


def open_db(path: str | Path) -> sqlite3.Connection:
    """打开（必要时创建）索引库，并设置并发友好的 pragma。"""
    db_path = Path(path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(
        str(db_path), timeout=15.0, isolation_level=None, check_same_thread=False
    )
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.executescript(_SCHEMA)
    _migrate(conn)
    return conn


def _migrate(conn: sqlite3.Connection) -> None:
    """按 schema_version 逐级补列（幂等）。

    两种库都可能没有版本行：全新库（刚跑完 _SCHEMA）与「images 表已存在但从未
    写过 meta」的旧库。后者若直接把版本写成最新，会永久跳过补列，之后
    stats() / set_favorite() 全部报 `no such column: favorite` 且不再自愈——
    所以这里把「没有版本行」按 v1 处理，补列语句自身按 PRAGMA 结果做幂等判断。
    """
    columns = {
        row["name"] for row in conn.execute("PRAGMA table_info(images)").fetchall()
    }
    version = get_meta(conn, "schema_version")
    try:
        current = 1 if version is None else int(version)
    except (TypeError, ValueError):
        current = 1
    if current < 2:
        # v2：新增收藏标记，历史记录默认为未收藏。
        if "favorite" not in columns:
            conn.execute(
                "ALTER TABLE images ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0"
            )
    if "sha256" not in columns:
        # v3：内容哈希。老库补列后是 NULL，由扫描侧「未变但无哈希」的分支补算。
        conn.execute("ALTER TABLE images ADD COLUMN sha256 TEXT")
    if not _sources_has_unique_root(conn):
        # v4：唯一键从 name 换成 root。两个 同名不同路径 的目录曾互相覆盖：
        # 后登记的 root 会顶掉先登记的，旧 root 下已索引的行整批指向错路径。
        _rebuild_sources_for_unique_root(conn)
    # 索引与版本号解耦：历史库可能已被标成 v2、却从未建过这个索引
    # （v2 分支只在「版本 < 2」时执行，而新建库当年直接写 2 就 return）。
    # CREATE INDEX IF NOT EXISTS 本身幂等，无条件执行才不会再被版本号挡住。
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_images_favorite "
        "ON images (favorite, deleted_at)"
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_images_sha256 ON images (sha256)")
    if current < SCHEMA_VERSION or version is None:
        set_meta(conn, "schema_version", str(SCHEMA_VERSION))


def get_meta(conn: sqlite3.Connection, key: str) -> str | None:
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else None


def _sources_has_unique_root(conn: sqlite3.Connection) -> bool:
    """sources 表当前是否以 root 为唯一键。"""
    for index in conn.execute("PRAGMA index_list(sources)").fetchall():
        if not index["unique"]:
            continue
        columns = [
            row["name"]
            for row in conn.execute(f"PRAGMA index_info('{index['name']}')").fetchall()
        ]
        if columns == ["root"]:
            return True
    return False


def _rebuild_sources_for_unique_root(conn: sqlite3.Connection) -> None:
    """把 sources 的唯一键从 name 改成 root（v4 迁移）。

    顺序是关键：``images.source_id`` 带 ``ON DELETE CASCADE``，所以必须先把
    images 指到保留行、再删旧表；反过来（先删重复 source）会连图片行一起删掉。
    外键检查在重建期间关闭，重建完再打开。
    """
    conn.execute("PRAGMA foreign_keys=OFF")
    try:
        conn.execute(
            "CREATE TABLE sources_v4 ("
            " id INTEGER PRIMARY KEY AUTOINCREMENT,"
            " name TEXT NOT NULL,"
            " root TEXT NOT NULL UNIQUE,"
            " adapter TEXT NOT NULL,"
            " enabled INTEGER NOT NULL DEFAULT 1,"
            " last_scan REAL NOT NULL DEFAULT 0)"
        )
        kept: dict[str, int] = {}
        rows = conn.execute(
            "SELECT id, name, root, adapter, enabled, last_scan FROM sources ORDER BY id"
        ).fetchall()
        for row in rows:
            root = str(row["root"])
            if root in kept:
                conn.execute(
                    "UPDATE images SET source_id = ? WHERE source_id = ?",
                    (kept[root], int(row["id"])),
                )
                continue
            kept[root] = int(row["id"])
            conn.execute(
                "INSERT INTO sources_v4 (id, name, root, adapter, enabled, last_scan) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    int(row["id"]),
                    row["name"],
                    root,
                    row["adapter"],
                    int(row["enabled"] or 1),
                    float(row["last_scan"] or 0),
                ),
            )
        conn.execute("DROP TABLE sources")
        conn.execute("ALTER TABLE sources_v4 RENAME TO sources")
    finally:
        conn.execute("PRAGMA foreign_keys=ON")


def set_meta(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, value),
    )


# ---------------------------------------------------------------- sources


def upsert_source(conn: sqlite3.Connection, name: str, root: str, adapter: str) -> int:
    """按 root 登记数据源，返回 id。

    ``root`` 是唯一键（v4 起）：同名的不同目录不再互相覆盖；``name`` 只作展示。
    已存在的源会被重新置为启用（配置里还在 = 该扫）。
    """
    row = conn.execute("SELECT id FROM sources WHERE root = ?", (root,)).fetchone()
    if row:
        conn.execute(
            "UPDATE sources SET name = ?, adapter = ?, enabled = 1 WHERE id = ?",
            (name, adapter, int(row["id"])),
        )
        return int(row["id"])
    cur = conn.execute(
        "INSERT INTO sources (name, root, adapter) VALUES (?, ?, ?)",
        (name, root, adapter),
    )
    return int(cur.lastrowid)


def list_sources(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT s.id, s.name, s.root, s.adapter, s.enabled, s.last_scan, "
        "  (SELECT COUNT(*) FROM images i "
        "     WHERE i.source_id = s.id AND i.deleted_at IS NULL) AS count "
        "FROM sources s ORDER BY s.id"
    ).fetchall()
    return [dict(r) for r in rows]


def list_enabled_sources(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """扫描只认启用的源；被停用的行保留索引，重新启用后无需重扫。"""
    rows = conn.execute(
        "SELECT s.id, s.name, s.root, s.adapter, s.enabled, s.last_scan, "
        "  (SELECT COUNT(*) FROM images i "
        "     WHERE i.source_id = s.id AND i.deleted_at IS NULL) AS count "
        "FROM sources s WHERE s.enabled = 1 ORDER BY s.id"
    ).fetchall()
    return [dict(r) for r in rows]


def sync_sources(
    conn: sqlite3.Connection, desired: list[tuple[str, str, str]]
) -> dict[str, int]:
    """按当前配置对齐数据源：配置里的置 enabled=1，其余置 enabled=0。

    原来的 ``_register_sources`` 只 upsert、从不清理：用户关掉「启用 NAI 源」或
    改掉 extra_dirs 后，旧源仍留在表里被每次扫描遍历（对着不存在的目录报错）。
    这里做一次对齐，停用的行不删——历史索引保留，重新打开即恢复。
    """
    kept: set[str] = set()
    added = updated = 0
    for name, root, adapter in desired:
        row = conn.execute("SELECT id FROM sources WHERE root = ?", (root,)).fetchone()
        if row:
            conn.execute(
                "UPDATE sources SET name = ?, adapter = ?, enabled = 1 WHERE id = ?",
                (name, adapter, int(row["id"])),
            )
            updated += 1
        else:
            conn.execute(
                "INSERT INTO sources (name, root, adapter) VALUES (?, ?, ?)",
                (name, root, adapter),
            )
            added += 1
        kept.add(root)
    disabled = 0
    for row in conn.execute(
        "SELECT id, root FROM sources WHERE enabled = 1"
    ).fetchall():
        if str(row["root"]) in kept:
            continue
        conn.execute("UPDATE sources SET enabled = 0 WHERE id = ?", (int(row["id"]),))
        disabled += 1
    return {"added": added, "updated": updated, "disabled": disabled}


def mark_source_scanned(conn: sqlite3.Connection, source_id: int) -> None:
    conn.execute(
        "UPDATE sources SET last_scan = ? WHERE id = ?", (time.time(), source_id)
    )


# ---------------------------------------------------------------- images


def upsert_image(conn: sqlite3.Connection, row: dict[str, Any]) -> None:
    """写入或更新一条图片记录。

    人工标记过的 NSFW 值不被扫描结果覆盖。原来的做法是「先 SELECT manual 再
    UPSERT 回去」，两条语句之间若另一条连接调了 set_nsfw，人工值会被静默回退成
    规则判定（跨连接竞态）。现在把判断放进同一条 UPSERT 的 CASE 里，原子完成。
    """
    values = [row.get(col) for col in _IMAGE_COLUMNS]
    placeholders = ", ".join("?" for _ in _IMAGE_COLUMNS)
    columns = ", ".join(_IMAGE_COLUMNS)
    keep_manual = (
        "CASE WHEN images.nsfw_src = 'manual' "
        "THEN images.{col} ELSE excluded.{col} END"
    )
    updates = ", ".join(
        f"{col} = " + keep_manual.format(col=col)
        if col in ("nsfw", "nsfw_src")
        else f"{col} = excluded.{col}"
        for col in _IMAGE_COLUMNS
        if col not in ("source_id", "rel_path")
    )
    conn.execute(
        f"INSERT INTO images ({columns}, created_at) VALUES ({placeholders}, ?) "
        f"ON CONFLICT(source_id, rel_path) DO UPDATE SET {updates}",
        (*values, row.get("created_at") or time.time()),
    )


def existing_index(
    conn: sqlite3.Connection, source_id: int
) -> dict[str, tuple[int, int, bool, int]]:
    """返回 {rel_path: (mtime_ns, size, 是否已有 sha256, id)}。

    后两项是给 v3 补算用的：文件没变时增量扫描会跳过解析，老行的 sha256
    永远是 NULL，必须靠「未变但无哈希」这个分支单独补一次。
    """
    rows = conn.execute(
        "SELECT id, rel_path, mtime_ns, size, sha256 FROM images "
        "WHERE source_id = ?",
        (source_id,),
    ).fetchall()
    return {
        r["rel_path"]: (
            int(r["mtime_ns"]),
            int(r["size"]),
            bool(r["sha256"]),
            int(r["id"]),
        )
        for r in rows
    }


def set_sha256(conn: sqlite3.Connection, image_id: int, digest: str) -> None:
    """只补写内容哈希（用于文件未变、但历史行还没算过的场景）。"""
    conn.execute("UPDATE images SET sha256 = ? WHERE id = ?", (digest, image_id))


def duplicate_groups(
    conn: sqlite3.Connection, limit: int = 50
) -> list[dict[str, Any]]:
    """按内容哈希分组，返回「同内容且不止一个文件」的组。

    只报告不删除：跨来源的重复文件该留哪一份是用户的选择。
    """
    rows = conn.execute(
        "SELECT sha256, COUNT(*) AS n, SUM(size) AS bytes FROM images "
        "WHERE sha256 IS NOT NULL AND deleted_at IS NULL "
        "GROUP BY sha256 HAVING n > 1 ORDER BY n DESC, bytes DESC LIMIT ?",
        (max(1, int(limit)),),
    ).fetchall()
    groups: list[dict[str, Any]] = []
    for row in rows:
        items = conn.execute(
            "SELECT id, source_id, rel_path, size, mtime_ns FROM images "
            "WHERE sha256 = ? AND deleted_at IS NULL ORDER BY id",
            (row["sha256"],),
        ).fetchall()
        total = int(row["bytes"] or 0)
        first = int(items[0]["size"] or 0) if items else 0
        groups.append(
            {
                "sha256": row["sha256"],
                "count": int(row["n"]),
                "bytes": total,
                "wasted": max(0, total - first),
                "items": [dict(item) for item in items],
            }
        )
    return groups


def encode_cursor(mtime_ns: int, image_id: int) -> str:
    raw = f"{mtime_ns}:{image_id}".encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_cursor(cursor: str) -> tuple[int, int]:
    padded = cursor + "=" * (-len(cursor) % 4)
    raw = base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")
    mtime_ns, image_id = raw.split(":", 1)
    return int(mtime_ns), int(image_id)


def _build_filters(
    q: str | None,
    nsfw: str,
    source_id: int | None,
    include_deleted: bool,
    since_ts: float | None = None,
    orient: str | None = None,
    model: str | None = None,
    favorite_only: bool = False,
) -> tuple[str, list[Any]]:
    clauses: list[str] = []
    params: list[Any] = []

    # deleted=True 的语义是「看回收站内容」，即只返回已软删除的记录；
    # 之前实现成「包含已删除」，会让回收站页拿到全部图片。
    clauses.append(
        "i.deleted_at IS NOT NULL" if include_deleted else "i.deleted_at IS NULL"
    )

    if q and q.strip():
        like = f"%{q.strip()}%"
        clauses.append("(i.prompt LIKE ? OR i.rel_path LIKE ?)")
        params.extend([like, like])

    mode = (nsfw or "hide").lower()
    if mode == "hide":
        clauses.append("i.nsfw = 0")
    elif mode == "only":
        clauses.append("i.nsfw = 1")

    if source_id is not None:
        clauses.append("i.source_id = ?")
        params.append(source_id)

    if since_ts is not None:
        clauses.append("i.created_at >= ?")
        params.append(float(since_ts))

    orient_key = (orient or "").lower()
    if orient_key == "portrait":
        clauses.append("i.width IS NOT NULL AND i.height IS NOT NULL AND i.height > i.width")
    elif orient_key == "landscape":
        clauses.append("i.width IS NOT NULL AND i.height IS NOT NULL AND i.width > i.height")
    elif orient_key == "square":
        clauses.append("i.width IS NOT NULL AND i.height IS NOT NULL AND i.width = i.height")

    if model and model.strip():
        clauses.append("i.model LIKE ?")
        params.append(f"%{model.strip()}%")

    if favorite_only:
        clauses.append("i.favorite = 1")

    return " AND ".join(clauses), params


def _row_to_item(row: sqlite3.Row) -> dict[str, Any]:
    extra: dict[str, Any] = {}
    if row["extra_json"]:
        try:
            parsed = json.loads(row["extra_json"])
            if isinstance(parsed, dict):
                extra = parsed
        except (json.JSONDecodeError, TypeError):
            extra = {}
    keys = row.keys()
    return {
        "id": row["id"],
        "source_id": row["source_id"],
        "source": row["source_name"] if "source_name" in keys else None,
        "name": row["rel_path"],
        "mtime_ns": row["mtime_ns"],
        "created_at": row["created_at"],
        "size": row["size"],
        "width": row["width"],
        "height": row["height"],
        "ext": row["ext"],
        "prompt": row["prompt"],
        "model": row["model"],
        "steps": row["steps"],
        "scale": row["scale"],
        "seed": row["seed"],
        "sampler": row["sampler"],
        "transport": row["transport"],
        "nsfw": bool(row["nsfw"]),
        "nsfw_src": row["nsfw_src"],
        "favorite": bool(row["favorite"]) if "favorite" in keys else False,
        "deleted": row["deleted_at"] is not None,
        "extra": extra,
    }


def list_images(
    conn: sqlite3.Connection,
    *,
    cursor: str | None = None,
    limit: int = 24,
    q: str | None = None,
    nsfw: str = "hide",
    source_id: int | None = None,
    include_deleted: bool = False,
    sort: str = "newest",
    since_ts: float | None = None,
    orient: str | None = None,
    model: str | None = None,
    favorite_only: bool = False,
) -> dict[str, Any]:
    """游标分页，返回 {items, next_cursor, filtered, all_total}。

    用 (mtime_ns, id) 复合游标而不是 offset：相册在持续新增图片时，
    offset 分页会出现翻页重复或漏图。

    ``sort`` 只支持 newest / oldest：两者共用同一套游标编码，
    比较方向相反，不需要为排序另建游标格式。
    """
    limit = max(1, min(100, int(limit)))
    where, params = _build_filters(
        q,
        nsfw,
        source_id,
        include_deleted,
        since_ts=since_ts,
        orient=orient,
        model=model,
        favorite_only=favorite_only,
    )

    newest_first = (sort or "newest").lower() != "oldest"
    compare = "<" if newest_first else ">"
    order = "DESC" if newest_first else "ASC"

    clause = where
    tail: list[Any] = []
    if cursor:
        try:
            cm, cid = decode_cursor(cursor)
        except (ValueError, TypeError):
            cm, cid = None, None
        if cm is not None:
            clause += f" AND (i.mtime_ns, i.id) {compare} (?, ?)"
            tail.extend([cm, cid])

    sql = (
        "SELECT i.*, s.name AS source_name FROM images i "
        "JOIN sources s ON s.id = i.source_id "
        f"WHERE {clause} "
        f"ORDER BY i.mtime_ns {order}, i.id {order} LIMIT ?"
    )
    rows = conn.execute(sql, (*params, *tail, limit + 1)).fetchall()

    has_more = len(rows) > limit
    rows = rows[:limit]

    filtered = conn.execute(
        f"SELECT COUNT(*) AS c FROM images i WHERE {where}", params
    ).fetchone()["c"]
    all_total = conn.execute(
        "SELECT COUNT(*) AS c FROM images WHERE deleted_at IS NULL"
    ).fetchone()["c"]

    next_cursor = None
    if has_more and rows:
        last = rows[-1]
        next_cursor = encode_cursor(int(last["mtime_ns"]), int(last["id"]))

    return {
        "items": [_row_to_item(r) for r in rows],
        "next_cursor": next_cursor,
        "filtered": filtered,
        "all_total": all_total,
        "limit": limit,
        "sort": "newest" if newest_first else "oldest",
    }


def get_image(
    conn: sqlite3.Connection,
    image_id: int,
    *,
    allow_nsfw: bool = True,
    allow_deleted: bool = True,
) -> dict[str, Any] | None:
    """按 id 取一行。

    可见性谓词与 ``list_images`` 共用同一套语义：不需要显示敏感/回收站内容的调用方
    （缩略图、原图、批量缩略图）必须显式关掉，否则「前端遮罩」会变成唯一防线。
    """
    sql = (
        "SELECT i.*, s.name AS source_name, s.root AS source_root "
        "FROM images i JOIN sources s ON s.id = i.source_id WHERE i.id = ?"
    )
    params: list[Any] = [image_id]
    if not allow_nsfw:
        sql += " AND i.nsfw = 0"
    if not allow_deleted:
        sql += " AND i.deleted_at IS NULL"
    row = conn.execute(sql, tuple(params)).fetchone()
    if not row:
        return None
    item = _row_to_item(row)
    item["source_root"] = row["source_root"]
    return item


def prune_missing(conn: sqlite3.Connection, source_id: int, root: Path) -> int:
    """删除索引里「文件已不在磁盘上」的行（只删索引，不动磁盘文件）。

    扫描只做 UPSERT 时，外部删除（硬删、历史轮转、手动清理）会留下脏记录：
    列表出现坏卡、stats 虚高、缩略图 500。这里做一次对账，文件还在的行一律保留。
    """
    # 只对账「当前可见」的行：回收站里的行即使文件已不在磁盘，也要保留记录，
    # 否则用户在回收站里找不到它、也无从判断当时删的是什么。
    rows = conn.execute(
        "SELECT id, rel_path FROM images "
        "WHERE source_id = ? AND deleted_at IS NULL",
        (source_id,),
    ).fetchall()
    gone = [row["id"] for row in rows if not (root / str(row["rel_path"])).is_file()]
    if not gone:
        return 0
    for start in range(0, len(gone), 400):
        chunk = gone[start : start + 400]
        marks = ", ".join("?" for _ in chunk)
        conn.execute(f"DELETE FROM images WHERE id IN ({marks})", tuple(chunk))
    return len(gone)


def set_nsfw(conn: sqlite3.Connection, image_id: int, value: bool) -> bool:
    cur = conn.execute(
        "UPDATE images SET nsfw = ?, nsfw_src = 'manual' WHERE id = ?",
        (1 if value else 0, image_id),
    )
    return cur.rowcount > 0


def set_favorite(conn: sqlite3.Connection, image_id: int, value: bool) -> bool:
    cur = conn.execute(
        "UPDATE images SET favorite = ? WHERE id = ?",
        (1 if value else 0, image_id),
    )
    return cur.rowcount > 0


def soft_delete(conn: sqlite3.Connection, image_ids: Iterable[int]) -> int:
    ids = [int(i) for i in image_ids]
    if not ids:
        return 0
    marks = ", ".join("?" for _ in ids)
    cur = conn.execute(
        f"UPDATE images SET deleted_at = ? WHERE id IN ({marks}) AND deleted_at IS NULL",
        (time.time(), *ids),
    )
    return cur.rowcount


def restore(conn: sqlite3.Connection, image_ids: Iterable[int]) -> int:
    ids = [int(i) for i in image_ids]
    if not ids:
        return 0
    marks = ", ".join("?" for _ in ids)
    cur = conn.execute(
        f"UPDATE images SET deleted_at = NULL "
        f"WHERE id IN ({marks}) AND deleted_at IS NOT NULL",
        (*ids,),
    )
    return cur.rowcount


def stats(conn: sqlite3.Connection) -> dict[str, Any]:
    total = conn.execute(
        "SELECT COUNT(*) c, COALESCE(SUM(size), 0) b FROM images "
        "WHERE deleted_at IS NULL"
    ).fetchone()
    nsfw = conn.execute(
        "SELECT COUNT(*) c FROM images WHERE deleted_at IS NULL AND nsfw = 1"
    ).fetchone()["c"]
    deleted = conn.execute(
        "SELECT COUNT(*) c FROM images WHERE deleted_at IS NOT NULL"
    ).fetchone()["c"]
    favorite = conn.execute(
        "SELECT COUNT(*) c FROM images WHERE deleted_at IS NULL AND favorite = 1"
    ).fetchone()["c"]
    return {
        "total": total["c"],
        "nsfw": nsfw,
        "sfw": total["c"] - nsfw,
        "deleted": deleted,
        "favorite": favorite,
        "bytes": total["b"],
    }
