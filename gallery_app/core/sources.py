"""来源适配器。

每个适配器负责：从某个目录里找出「图片 + 侧写元数据」，映射成统一字典。
新增来源 = 新增一个适配器类并注册，扫描器与索引层不用改。
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Iterable, Iterator

import yaml

# NAI 生图插件的命名：nai_<纳秒时间戳>.<ext>
NAI_IMAGE_RE = re.compile(r"^nai_\d+\.(?:png|jpe?g|webp|img)$", re.IGNORECASE)

# 通用目录适配器接受的图片后缀
GENERIC_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}


class Adapter:
    """适配器基类。"""

    name = "base"

    def iter_images(self, root: Path) -> Iterator[Path]:
        raise NotImplementedError

    def parse(self, path: Path, root: Path) -> dict[str, Any]:
        raise NotImplementedError

    @staticmethod
    def _stat_fields(path: Path, root: Path) -> dict[str, Any]:
        st = path.stat()
        return {
            "rel_path": path.relative_to(root).as_posix(),
            "mtime_ns": int(st.st_mtime_ns),
            "size": int(st.st_size),
            "created_at": float(st.st_ctime),
        }


def _as_int(value: Any) -> int | None:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return None


def _as_float(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


class NaiAdapter(Adapter):
    """读 astrbot_plugin_nai_image 的 image_history 目录。

    图片本体不动；提示词优先 .prompt.txt，缺失时回退 .yaml 的 tag 字段。
    """

    name = "nai"

    def iter_images(self, root: Path) -> Iterator[Path]:
        if not root.is_dir():
            return
        for entry in root.iterdir():
            if entry.is_file() and NAI_IMAGE_RE.match(entry.name):
                yield entry

    def parse(self, path: Path, root: Path) -> dict[str, Any]:
        record = self._stat_fields(path, root)
        record.update(
            {
                "prompt": "",
                "model": None,
                "steps": None,
                "scale": None,
                "seed": None,
                "sampler": None,
                "transport": None,
                "extra": {},
            }
        )

        yaml_path = path.with_suffix(".yaml")
        data: dict[str, Any] = {}
        if yaml_path.is_file():
            try:
                loaded = yaml.safe_load(yaml_path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    data = loaded
            except (OSError, yaml.YAMLError) as exc:  # noqa: BLE001
                # 读不到 / 解析不了时 data 是空的，prompt 也就空 —— 若照常走
                # 「无提示词 = 不敏感」，等于把「无法判定」写成「干净」。
                # 这里打上标记，由 scanner 按 fail-closed 处理。
                record["meta_unreadable"] = True
                logger.warning(f"[gallery] 侧写读取失败，按未知处理: {yaml_path.name} ({exc!r})")
                data = {}

        prompt = str(data.get("tag") or "").strip()
        if not prompt:
            prompt_path = path.with_suffix(".prompt.txt")
            if prompt_path.is_file():
                try:
                    prompt = prompt_path.read_text(encoding="utf-8").strip()
                except OSError:
                    prompt = ""

        record["prompt"] = prompt
        record["model"] = (str(data.get("model")) if data.get("model") else None)
        record["steps"] = _as_int(data.get("steps"))
        record["scale"] = _as_float(data.get("scale"))
        record["seed"] = str(data.get("seed")) if data.get("seed") is not None else None
        record["sampler"] = (
            str(data.get("sampler")) if data.get("sampler") else None
        )
        record["transport"] = (
            str(data.get("transport")) if data.get("transport") else None
        )

        # 其余字段原样收进 extra，前端按需展示；token 之类不在这里出现。
        skip = {
            "tag",
            "model",
            "steps",
            "scale",
            "seed",
            "sampler",
            "transport",
        }
        record["extra"] = {
            k: v for k, v in data.items() if k not in skip and _jsonable(v)
        }
        return record


class DirectoryAdapter(Adapter):
    """任意目录：不解析侧写，提示词为空，靠后续人工补。"""

    name = "directory"

    def iter_images(self, root: Path) -> Iterator[Path]:
        if not root.is_dir():
            return
        for entry in root.rglob("*"):
            if entry.is_file() and entry.suffix.lower() in GENERIC_SUFFIXES:
                yield entry

    def parse(self, path: Path, root: Path) -> dict[str, Any]:
        record = self._stat_fields(path, root)
        record.update(
            {
                "prompt": "",
                "model": None,
                "steps": None,
                "scale": None,
                "seed": None,
                "sampler": None,
                "transport": None,
                "extra": {},
            }
        )
        return record


def _jsonable(value: Any) -> bool:
    return isinstance(value, (str, int, float, bool, list, dict, type(None)))


_ADAPTERS: dict[str, Adapter] = {
    NaiAdapter.name: NaiAdapter(),
    DirectoryAdapter.name: DirectoryAdapter(),
}


def get_adapter(name: str) -> Adapter:
    return _ADAPTERS.get(name) or _ADAPTERS[DirectoryAdapter.name]


def adapter_names() -> Iterable[str]:
    return _ADAPTERS.keys()
