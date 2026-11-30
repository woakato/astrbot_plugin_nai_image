"""缩略图生成与磁盘缓存。

缓存键 = sha256(来源 id + 相对路径 + mtime_ns + 大小 + 目标尺寸)，
源文件一变更键就变，天然失效，不需要额外维护一致性。

来源 id 必须在键里：不同数据源可以有同名相对路径，若只按路径+时间+大小算键，
两个源的相同文件会互相命中对方的缩略图（串图）。
"""

from __future__ import annotations

import hashlib
import os
import uuid
from pathlib import Path

from PIL import Image, ImageOps


def thumb_key(
    source_id: int, rel_path: str, mtime_ns: int, size: int, max_size: int
) -> str:
    raw = f"{int(source_id)}|{rel_path}|{int(mtime_ns)}|{int(size)}|{max_size}".encode(
        "utf-8"
    )
    return hashlib.sha256(raw).hexdigest()[:32]


# 允许下发的图片魔数；准入判定只读文件头，不解码像素。
_MAGIC = (
    b"\x89PNG\r\n\x1a\n",
    b"\xff\xd8\xff",
    b"GIF87a",
    b"GIF89a",
    b"BM",
)


def looks_like_image(path: Path) -> bool:
    """按文件头判断是不是真图片。

    准入原来只看扩展名：上游生图失败时写的占位卡是 SVG 内容 + ``.img`` 后缀，
    扩展名通过、内容不是图片，于是进了索引、列表里显示成坏卡、缩略图阶段才爆。
    这里在入库前用 16 字节挡掉非图片与空文件。
    """
    try:
        with open(path, "rb") as fh:
            head = fh.read(16)
    except OSError:
        return False
    if not head:
        return False
    if head.startswith(b"RIFF") and head[8:12] == b"WEBP":
        return True
    return any(head.startswith(magic) for magic in _MAGIC)


def sha256_of(path: Path) -> str | None:
    """算文件内容的 sha256（1 MiB 分块流式读，不整文件进内存）。

    用于「跨来源同内容识别」：不同目录下的同一张图应当能被认出来。
    读不到时返回 None（不抛），调用方按「未知」处理。
    """
    digest = hashlib.sha256()
    try:
        with open(path, "rb") as fh:
            for chunk in iter(lambda: fh.read(1 << 20), b""):
                digest.update(chunk)
    except OSError:
        return None
    return digest.hexdigest()


def probe_size(path: Path) -> tuple[int | None, int | None]:
    """只读文件头拿宽高，不解码像素。坏图返回 (None, None)。"""
    try:
        with Image.open(path) as im:
            return int(im.width), int(im.height)
    except Exception:  # noqa: BLE001 - 损坏/非图片都当作无尺寸
        return None, None


def _flatten_to_rgb(im: Image.Image) -> Image.Image:
    """把带透明或调色板的图合成到深灰底上，避免透明区域变白边。"""
    if im.mode in ("RGBA", "LA", "P"):
        converted = im.convert("RGBA")
        base = Image.new("RGB", converted.size, (16, 16, 16))
        base.paste(converted, mask=converted.split()[-1])
        return base
    if im.mode != "RGB":
        return im.convert("RGB")
    return im


def ensure_thumb(
    src: Path,
    cache_dir: Path,
    key: str,
    max_size: int = 320,
    quality: int = 82,
) -> Path:
    """返回缩略图路径，不存在则生成。生成过程用临时文件 + 原子替换。"""
    out = cache_dir / f"{key}.jpg"
    if out.is_file() and out.stat().st_size > 0:
        return out

    cache_dir.mkdir(parents=True, exist_ok=True)
    # 临时名必须带随机串：同进程并发请求同一个未缓存 key 时，只用 pid 会撞名，
    # 先完成的一方 replace 走文件后，后一方再 replace 就抛 FileNotFoundError（前端 404）。
    tmp = cache_dir / f".{key}.{os.getpid()}.{uuid.uuid4().hex}.tmp"
    try:
        with Image.open(src) as im:
            # draft 让 JPEG 解码器直接按 1/2、1/4、1/8 出图，省掉一次大图解码。
            im.draft("RGB", (max_size, max_size))
            im = ImageOps.exif_transpose(im)
            im = _flatten_to_rgb(im)
            im.thumbnail((max_size, max_size), Image.LANCZOS)
            im.save(tmp, "JPEG", quality=quality, optimize=True)
        tmp.replace(out)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass
    return out


def etag_for(key: str) -> str:
    return f'"{key}"'


def cache_bytes(cache_dir: Path) -> int:
    """缩略图目录当前占用的字节数（只统计 .jpg）。

    实现用 os.scandir：目录枚举本身已带回文件属性，Windows 上
    ``DirEntry.is_file()`` / ``DirEntry.stat()`` 都命中枚举缓存，不再为每个文件
    额外发起两次系统调用。原实现对 576 个缩略图实测 ~70 ms，改为枚举后降到个位数。
    返回语义与逐文件 stat 完全一致（同一批 .jpg 的 st_size 之和）。
    """
    try:
        entries = os.scandir(cache_dir)
    except OSError:
        return 0
    total = 0
    with entries:
        for entry in entries:
            if not entry.name.endswith(".jpg"):
                continue
            try:
                if not entry.is_file():
                    continue
                total += entry.stat().st_size
            except OSError:
                continue
    return total


def prune_cache(cache_dir: Path, keep_bytes: int) -> int:
    """按修改时间从旧到新删，直到缓存体积不超限。返回删除个数。"""
    if keep_bytes <= 0 or not cache_dir.is_dir():
        return 0
    files: list[tuple[float, Path, int]] = []
    total = 0
    for entry in cache_dir.iterdir():
        if entry.is_file() and entry.suffix == ".jpg":
            try:
                st = entry.stat()
            except OSError:
                continue
            files.append((st.st_mtime, entry, st.st_size))
            total += st.st_size
    if total <= keep_bytes:
        return 0
    files.sort(key=lambda item: item[0])
    removed = 0
    for _mtime, path, size in files:
        if total <= keep_bytes:
            break
        try:
            path.unlink()
            total -= size
            removed += 1
        except OSError:
            continue
    return removed
