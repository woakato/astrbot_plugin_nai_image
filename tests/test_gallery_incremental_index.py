"""生图台产物即时入库（scanner.index_path）与保存后自动索引的回归测试。

背景：相册只会在插件加载时自动扫一次，之后生成/外部新增的图要手动「重新扫描」
才进索引，用户会以为生图台的图「没被扫到」。这里锁定两条行为：
1. ``scanner.index_path`` 对单个文件的结果与 ``scan_source`` 完全一致，且幂等；
2. ``NAIGenerateImagePlugin._archive_generated_image`` 保存成功后确实调用了相册的增量索引。
"""

import asyncio
import io
from pathlib import Path
from PIL import Image

from gallery_app.core import db as dbmod
from gallery_app.core import scanner

from main import NAIGenerateImagePlugin


def _png(path: Path, size=(64, 48)) -> bytes:
    image = Image.new("RGB", size, (20, 208, 208))
    with io.BytesIO() as buffer:
        image.save(buffer, format="PNG")
        content = buffer.getvalue()
    path.write_bytes(content)
    return content


def _source_with_image(tmp_path, name="nai_1790000000000000000.png", prompt="nsfw, 1girl"):
    root = tmp_path / "history"
    root.mkdir()
    image_path = root / name
    _png(image_path)
    # NaiAdapter 优先读 .prompt.txt，其次读 .yaml 的 tag
    image_path.with_suffix(".prompt.txt").write_text(prompt, encoding="utf-8")
    conn = dbmod.open_db(tmp_path / "index.db")
    dbmod.upsert_source(conn, "NAI", str(root), "nai")
    source = dbmod.list_sources(conn)[0]
    return conn, source, image_path


def test_index_path_matches_scan_and_is_idempotent(tmp_path):
    conn, source, image_path = _source_with_image(tmp_path)

    first = scanner.index_path(conn, source, image_path)
    assert first["indexed"] is True
    assert first["added"] is True
    assert first["nsfw"] == 1  # 提示词里有 nsfw

    second = scanner.index_path(conn, source, image_path)
    assert second["indexed"] is True
    assert second["unchanged"] is True
    assert second["id"] == first["id"]

    rows = conn.execute("SELECT * FROM images").fetchall()
    assert len(rows) == 1
    indexed = dict(rows[0])
    assert indexed["width"] == 64 and indexed["height"] == 48
    assert indexed["prompt"] == "nsfw, 1girl"

    # 再走一遍全量扫描：已入库的文件应被跳过，记录不变
    scan = scanner.scan_source(conn, source)
    assert scan["added"] == 0 and scan["updated"] == 0
    assert len(conn.execute("SELECT id FROM images").fetchall()) == 1
    assert dict(conn.execute("SELECT * FROM images").fetchone()) == indexed


def test_index_path_rejects_file_outside_source(tmp_path):
    conn, source, _ = _source_with_image(tmp_path)
    outside = tmp_path / "elsewhere.png"
    _png(outside)

    result = scanner.index_path(conn, source, outside)

    assert result["indexed"] is False
    assert result["reason"] == "not_in_source"
    assert conn.execute("SELECT COUNT(*) c FROM images").fetchone()["c"] == 0


def test_index_path_reports_unreadable_file(tmp_path):
    conn, source, image_path = _source_with_image(tmp_path)
    image_path.unlink()

    result = scanner.index_path(conn, source, image_path)

    assert result["indexed"] is False
    assert result["reason"] == "stat_failed"


class _FakeGallery:
    def __init__(self):
        self.indexed = []

    async def index_file(self, path):
        self.indexed.append(Path(path))
        return {"indexed": True, "added": True, "rel_path": Path(path).name}


def _plugin_shell(tmp_path):
    """构造一个只填了归档所需字段的插件实例（不跑 __init__，避免拉起 AstrBot）。"""
    plugin = object.__new__(NAIGenerateImagePlugin)
    plugin.save_image_history = True
    plugin.save_generation_parameters = True
    plugin.image_history_limit = 0
    plugin._image_history_dir = tmp_path / "history"
    plugin._image_history_lock = asyncio.Lock()
    plugin._gallery = _FakeGallery()
    return plugin


def test_archive_generated_image_indexes_into_gallery(tmp_path):
    plugin = _plugin_shell(tmp_path)

    async def run():
        await plugin._archive_generated_image(
            _png(tmp_path / "src.png"),
            {"tag": "1girl, solo"},
        )

    asyncio.run(run())

    saved = list((tmp_path / "history").glob("nai_*.png"))
    assert len(saved) == 1
    assert plugin._gallery.indexed == saved


def test_archive_generated_image_survives_gallery_failure(tmp_path):
    plugin = _plugin_shell(tmp_path)

    class _Broken:
        async def index_file(self, path):
            raise RuntimeError("db locked")

    plugin._gallery = _Broken()

    async def run():
        await plugin._archive_generated_image(
            _png(tmp_path / "src.png"),
            {"tag": "1girl, solo"},
        )

    asyncio.run(run())  # 不抛异常

    assert len(list((tmp_path / "history").glob("nai_*.png"))) == 1

