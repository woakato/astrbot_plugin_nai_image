"""相册索引库（gallery_app/core）的迁移与准入回归测试。

锁定的行为（都是实际踩过的坑）：
1. 老库即使已被标成最新版本、却缺 ``idx_images_favorite``，重开也要补建；
2. v3 给老库补 ``sha256`` 列，且**文件未变**的历史行也会被补算哈希；
3. 缩略图缓存键必须区分来源，两个源的同名同大小文件不能互相命中；
4. 扩展名像图片、内容不是图片的文件（失败占位卡 / 空文件 / 错误页）不得入库；
5. 同内容分组按 sha256 报告，不做任何删除。
"""

import io

import pytest
from PIL import Image

from gallery_app.core import db as dbmod
from gallery_app.core import scanner, thumbs


def _png_bytes(size=(32, 24)) -> bytes:
    image = Image.new("RGB", size, (240, 220, 60))
    with io.BytesIO() as buffer:
        image.save(buffer, format="PNG")
        return buffer.getvalue()


def _fresh(tmp_path, name="index.db"):
    return dbmod.open_db(tmp_path / name)


def test_migrate_recreates_missing_favorite_index(tmp_path):
    """DB 已标 v2 但缺 idx_images_favorite → 重开必须补建（历史迁移缺口）。"""
    db_path = tmp_path / "legacy.db"
    conn = dbmod.open_db(db_path)
    conn.execute("DROP INDEX IF EXISTS idx_images_favorite")
    conn.execute("UPDATE meta SET value = '2' WHERE key = 'schema_version'")
    conn.close()

    conn = dbmod.open_db(db_path)
    names = {row["name"] for row in conn.execute("PRAGMA index_list(images)")}
    conn.close()
    assert "idx_images_favorite" in names


def test_migrate_adds_sha256_column_and_backfills_unchanged_rows(tmp_path):
    """v3 补列后，文件没变的历史行也要补算 sha256。"""
    root = tmp_path / "history"
    root.mkdir()
    image = root / "nai_1790000000000000000.png"
    image.write_bytes(_png_bytes())

    conn = _fresh(tmp_path)
    source = dbmod.upsert_source(conn, "NAI", str(root), "nai")
    source_row = dbmod.list_sources(conn)[0]
    scanner.scan_source(conn, source_row)
    first = conn.execute("SELECT sha256 FROM images").fetchone()["sha256"]
    assert first, "首次入库就该算好哈希"

    # 模拟老库：哈希被清空、文件时间与大小都不变
    conn.execute("UPDATE images SET sha256 = NULL")
    result = scanner.scan_source(conn, source_row)
    assert result["skipped"] == 1
    assert result["hashed"] == 1
    assert conn.execute("SELECT sha256 FROM images").fetchone()["sha256"] == first
    conn.close()
    assert source  # 仅为可读性保留


def test_thumb_key_is_scoped_by_source():
    """不同来源的同名同大小文件不能共用同一个缩略图键。"""
    a = thumbs.thumb_key(1, "nai_1.png", 111, 222, 320)
    b = thumbs.thumb_key(2, "nai_1.png", 111, 222, 320)
    assert a != b


def test_scan_rejects_placeholder_and_broken_files(tmp_path):
    """扩展名匹配但内容不是图片的文件一律不入库，并单独计数。"""
    root = tmp_path / "history"
    root.mkdir()
    # 上游失败时写的占位卡：SVG 内容 + .img 后缀
    placeholder = root / "nai_1.img"
    placeholder.write_text("<svg xmlns='http://www.w3.org/2000/svg'></svg>", encoding="utf-8")
    (root / "nai_2.png").write_bytes(b"")  # 0 字节
    (root / "nai_3.png").write_text("<html>502 Bad Gateway</html>", encoding="utf-8")
    good = root / "nai_4.png"
    good.write_bytes(_png_bytes())

    conn = _fresh(tmp_path)
    dbmod.upsert_source(conn, "NAI", str(root), "nai")
    source_row = dbmod.list_sources(conn)[0]
    result = scanner.scan_source(conn, source_row)

    assert result["seen"] == 4
    assert result["added"] == 1
    assert result["not_image"] == 3
    names = [row["rel_path"] for row in conn.execute("SELECT rel_path FROM images")]
    assert names == ["nai_4.png"]

    # 单文件入库路径同样要挡
    single = scanner.index_path(conn, source_row, placeholder)
    assert single["indexed"] is False
    assert single["reason"] == "not_an_image"
    conn.close()


def test_duplicate_groups_reports_same_content(tmp_path):
    """两个来源里的同一张图应被分成一组，且分组只报告不删除。"""
    payload = _png_bytes((40, 30))
    root_a = tmp_path / "a"
    root_b = tmp_path / "b"
    root_a.mkdir()
    root_b.mkdir()
    (root_a / "same.png").write_bytes(payload)
    (root_b / "same.png").write_bytes(payload)

    conn = _fresh(tmp_path)
    dbmod.upsert_source(conn, "A", str(root_a), "directory")
    dbmod.upsert_source(conn, "B", str(root_b), "directory")
    for row in dbmod.list_sources(conn):
        scanner.scan_source(conn, row)

    groups = dbmod.duplicate_groups(conn)
    assert len(groups) == 1
    assert groups[0]["count"] == 2
    assert {item["source_id"] for item in groups[0]["items"]} == {1, 2}
    # 只报告：两行都还在
    assert conn.execute("SELECT COUNT(*) c FROM images").fetchone()["c"] == 2
    conn.close()


@pytest.mark.parametrize("digest", [None, "abc"])
def test_thumb_key_stable_for_same_inputs(tmp_path, digest):
    """同样的输入必须得到同样的键（缓存要能命中）。"""
    key = thumbs.thumb_key(7, "x.png", 1, 2, 320)
    assert key == thumbs.thumb_key(7, "x.png", 1, 2, 320)
    assert len(key) == 32
    assert digest is None or digest


# ---------------------------------------------------------------- 数据源唯一键 / 启用

def _legacy_sources_db(db_path):
    """造一个 v3 时代的库：sources.name 唯一，且存在两行同 root。"""
    conn = dbmod.open_db(db_path)
    conn.execute("PRAGMA foreign_keys=OFF")
    conn.execute("DROP TABLE sources")
    conn.execute(
        "CREATE TABLE sources ("
        " id INTEGER PRIMARY KEY AUTOINCREMENT,"
        " name TEXT NOT NULL UNIQUE,"
        " root TEXT NOT NULL,"
        " adapter TEXT NOT NULL,"
        " enabled INTEGER NOT NULL DEFAULT 1,"
        " last_scan REAL NOT NULL DEFAULT 0)"
    )
    conn.execute(
        "INSERT INTO sources (name, root, adapter) VALUES "
        "('A', '/x', 'directory'), ('B', '/x', 'directory')"
    )
    conn.execute(
        "INSERT INTO images (source_id, rel_path, mtime_ns, size, created_at) "
        "VALUES (1, 'a.png', 1, 1, 1), (2, 'b.png', 1, 1, 1)"
    )
    conn.execute("UPDATE meta SET value = '3' WHERE key = 'schema_version'")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.close()


def test_sources_unique_key_is_root(tmp_path):
    """root 是唯一键：同 root 不同 name 收敛成一行，同名不同 root 保留两行。"""
    conn = dbmod.open_db(tmp_path / "index.db")
    first = dbmod.upsert_source(conn, "photos", "/a/photos", "directory")
    again = dbmod.upsert_source(conn, "photos-renamed", "/a/photos", "directory")
    assert again == first
    other = dbmod.upsert_source(conn, "photos", "/b/photos", "directory")
    assert other != first

    rows = dbmod.list_sources(conn)
    assert len(rows) == 2
    assert {row["root"] for row in rows} == {"/a/photos", "/b/photos"}
    assert [row["name"] for row in rows if row["root"] == "/a/photos"] == [
        "photos-renamed"
    ]
    conn.close()


def test_migrates_legacy_sources_to_unique_root(tmp_path):
    """v3 老库迁移：合并同 root 行、images 行不丢且 source_id 重映射。"""
    db_path = tmp_path / "legacy.db"
    _legacy_sources_db(db_path)

    conn = dbmod.open_db(db_path)
    sources = dbmod.list_sources(conn)
    assert len(sources) == 1
    assert sources[0]["root"] == "/x"
    assert dbmod.get_meta(conn, "schema_version") == "4"

    rows = conn.execute(
        "SELECT id, source_id, rel_path FROM images ORDER BY id"
    ).fetchall()
    assert [row["rel_path"] for row in rows] == ["a.png", "b.png"]
    assert {row["source_id"] for row in rows} == {sources[0]["id"]}
    conn.close()


def test_sync_sources_disables_sources_outside_config(tmp_path):
    """配置里删掉的源置 enabled=0 且保留索引；加回来则恢复，不新增行。"""
    conn = dbmod.open_db(tmp_path / "index.db")
    dbmod.sync_sources(
        conn, [("A", "/a", "directory"), ("B", "/b", "directory")]
    )
    assert {row["root"] for row in dbmod.list_enabled_sources(conn)} == {"/a", "/b"}

    result = dbmod.sync_sources(conn, [("A", "/a", "directory")])
    assert result["disabled"] == 1
    assert {row["root"] for row in dbmod.list_enabled_sources(conn)} == {"/a"}
    # 停用不等于删除：全量列表里仍在
    assert {row["root"] for row in dbmod.list_sources(conn)} == {"/a", "/b"}

    dbmod.sync_sources(
        conn, [("A", "/a", "directory"), ("B", "/b", "directory")]
    )
    assert {row["root"] for row in dbmod.list_enabled_sources(conn)} == {"/a", "/b"}
    assert len(dbmod.list_sources(conn)) == 2
    conn.close()


def test_desired_sources_follows_config(tmp_path):
    """_desired_sources 必须按开关与 extra_dirs 现算，而不是只增不减。"""
    from gallery_app.component import GalleryComponent

    comp = object.__new__(GalleryComponent)
    comp.config = {"enable_nai_source": False, "extra_dirs": str(tmp_path / "one")}
    desired = comp._desired_sources()
    assert desired == [("one", str(tmp_path / "one"), "directory")]

    comp.config = {
        "enable_nai_source": True,
        "nai_history_dir": str(tmp_path / "nai"),
        "extra_dirs": "",
    }
    assert comp._desired_sources() == [("NAI 生图", str(tmp_path / "nai"), "nai")]
