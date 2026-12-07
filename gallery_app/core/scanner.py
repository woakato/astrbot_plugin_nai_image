"""扫描与增量索引。

扫描只读不写：读文件头拿尺寸、读侧写文件拿提示词，不改动来源目录里的任何东西。
同一个文件的 mtime_ns 与大小都没变时直接跳过解析，630 张图的首扫在几秒内完成。
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Callable

from astrbot.api import logger

from . import db
from . import nsfw as nsfw_mod
from . import sources, thumbs

ProgressFn = Callable[[dict[str, Any]], None]


def _build_row(
    adapter,
    path: Path,
    root: Path,
    source_id: int,
) -> tuple[str, dict[str, Any]]:
    """解析单个文件并组装成 images 表的一行。

    ``scan_source`` 与 ``index_path`` 共用这一段，保证「扫描入库」和「生成后即时入库」
    对同一个文件给出完全一致的记录（尺寸、提示词、NSFW 判定都一样）。
    """
    rel_path = path.relative_to(root).as_posix()
    record = adapter.parse(path, root)
    width, height = thumbs.probe_size(path)
    prompt = str(record.get("prompt") or "")
    if record.get("meta_unreadable"):
        # 侧写缺失/损坏 → 无提示词可判 → 不能当成 SFW，按未知处理并默认遮蔽，
        # 用户可在相册里手动改成 SFW（nsfw_src 会被写成 manual）。
        nsfw_flag, nsfw_src = 1, "unknown"
    else:
        nsfw_flag = 1 if nsfw_mod.judge(prompt) else 0
        nsfw_src = "rule" if nsfw_flag else "none"
    row = {
        "source_id": source_id,
        "rel_path": rel_path,
        "mtime_ns": int(record["mtime_ns"]),
        "size": int(record["size"]),
        "sha256": thumbs.sha256_of(path),
        "width": width,
        "height": height,
        "ext": path.suffix.lower().lstrip("."),
        "prompt": prompt,
        "model": record.get("model"),
        "steps": record.get("steps"),
        "scale": record.get("scale"),
        "seed": record.get("seed"),
        "sampler": record.get("sampler"),
        "transport": record.get("transport"),
        "extra_json": json.dumps(
            record.get("extra") or {}, ensure_ascii=False, default=str
        ),
        "nsfw": nsfw_flag,
        "nsfw_src": nsfw_src,
        "created_at": record.get("created_at") or time.time(),
    }
    return rel_path, row


def scan_source(
    conn,
    source: dict[str, Any],
    *,
    thumb_max_size: int = 320,
    progress: ProgressFn | None = None,
) -> dict[str, Any]:
    """扫描单个数据源，返回统计结果。"""
    source_id = int(source["id"])
    root = Path(source["root"])
    adapter = sources.get_adapter(str(source["adapter"]))
    known = db.existing_index(conn, source_id)

    result: dict[str, Any] = {
        "source": source["name"],
        "root": str(root),
        "seen": 0,
        "added": 0,
        "updated": 0,
        "skipped": 0,
        "hashed": 0,
        "not_image": 0,
        "errors": 0,
        "elapsed": 0.0,
    }
    started = time.time()

    if not root.is_dir():
        result["error"] = "目录不存在"
        result["elapsed"] = round(time.time() - started, 2)
        return result

    for path in adapter.iter_images(root):
        result["seen"] += 1
        try:
            st = path.stat()
        except OSError:
            result["errors"] += 1
            continue

        if not thumbs.looks_like_image(path):
            # 扩展名像图片、内容不是（占位 SVG、错误页、0 字节）——不入库。
            result["not_image"] += 1
            logger.warning(f"[gallery] 跳过非图片文件（扩展名匹配但内容不是图片）: {path}")
            continue

        rel_path = path.relative_to(root).as_posix()
        prev = known.get(rel_path)
        if prev and prev[0] == int(st.st_mtime_ns) and prev[1] == int(st.st_size):
            if not prev[2]:
                # 文件没变、但历史行还没有内容哈希（v3 新列）：只补哈希，不重解析。
                digest = thumbs.sha256_of(path)
                if digest:
                    db.set_sha256(conn, prev[3], digest)
                    result["hashed"] += 1
            result["skipped"] += 1
            continue

        try:
            rel_path, row = _build_row(adapter, path, root, source_id)
        except Exception:  # noqa: BLE001 - 单个坏文件不该中断整次扫描
            result["errors"] += 1
            continue

        try:
            db.upsert_image(conn, row)
        except Exception:  # noqa: BLE001
            result["errors"] += 1
            continue

        if prev:
            result["updated"] += 1
        else:
            result["added"] += 1

        if progress and result["seen"] % 50 == 0:
            progress(result)

    db.mark_source_scanned(conn, source_id)
    # 对账：磁盘上已消失的文件不该继续占着索引（否则列表出坏卡、stats 虚高）。
    try:
        result["pruned"] = db.prune_missing(conn, source_id, Path(source["root"]))
    except OSError:
        result["pruned"] = 0
    result["elapsed"] = round(time.time() - started, 2)
    return result


def index_path(
    conn,
    source: dict[str, Any],
    path: str | Path,
    *,
    thumb_max_size: int = 320,
) -> dict[str, Any]:
    """把单个文件写进索引（生图保存后即时入库用，O(1)）。

    与 :func:`scan_source` 走同一套解析与 NSFW 判定，只是范围缩到一个文件；
    因此不需要重扫整个目录，也不会改动 ``last_scan``（它表示「整目录扫过一遍」）。
    文件不在该来源目录下、读不到、或解析失败时返回 ``{"indexed": False, ...}``，
    调用方按「跳过」处理，不影响生图。
    """
    source_id = int(source["id"])
    root = Path(source["root"])
    target = Path(path)

    try:
        rel_path = target.relative_to(root).as_posix()
    except ValueError:
        return {"indexed": False, "reason": "not_in_source", "path": str(target)}

    try:
        st = target.stat()
    except OSError:
        return {"indexed": False, "reason": "stat_failed", "path": str(target)}

    if not thumbs.looks_like_image(target):
        return {"indexed": False, "reason": "not_an_image", "path": str(target)}

    row_prev = conn.execute(
        "SELECT id, mtime_ns, size, sha256 FROM images "
        "WHERE source_id = ? AND rel_path = ?",
        (source_id, rel_path),
    ).fetchone()
    if (
        row_prev is not None
        and int(row_prev["mtime_ns"]) == int(st.st_mtime_ns)
        and int(row_prev["size"]) == int(st.st_size)
    ):
        if not row_prev["sha256"]:
            digest = thumbs.sha256_of(target)
            if digest:
                db.set_sha256(conn, int(row_prev["id"]), digest)
        return {
            "indexed": True,
            "added": False,
            "updated": False,
            "unchanged": True,
            "rel_path": rel_path,
            "id": int(row_prev["id"]),
        }

    adapter = sources.get_adapter(str(source["adapter"]))
    try:
        _, row = _build_row(adapter, target, root, source_id)
    except Exception:  # noqa: BLE001 - 解析失败不抛出，交给调用方记录
        return {"indexed": False, "reason": "parse_failed", "path": str(target)}

    db.upsert_image(conn, row)
    saved = conn.execute(
        "SELECT id FROM images WHERE source_id = ? AND rel_path = ?",
        (source_id, rel_path),
    ).fetchone()
    return {
        "indexed": True,
        "added": row_prev is None,
        "updated": row_prev is not None,
        "unchanged": False,
        "rel_path": rel_path,
        "id": int(saved["id"]) if saved is not None else None,
        "nsfw": row["nsfw"],
    }


def collect_thumb_keys(
    conn, source_id: int, *, thumb_max_size: int = 320, limit: int | None = None
) -> list[tuple[int, str]]:
    """返回 [(image_id, thumb_key)]，供预热缓存用。"""
    sql = (
        "SELECT id, rel_path, mtime_ns, size FROM images "
        "WHERE source_id = ? AND deleted_at IS NULL"
    )
    params: list[Any] = [source_id]
    if limit:
        sql += " LIMIT ?"
        params.append(int(limit))
    rows = conn.execute(sql, params).fetchall()
    return [
        (
            int(r["id"]),
            thumbs.thumb_key(
                source_id, r["rel_path"], r["mtime_ns"], r["size"], thumb_max_size
            ),
        )
        for r in rows
    ]
