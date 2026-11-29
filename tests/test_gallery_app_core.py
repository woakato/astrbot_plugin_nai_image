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
