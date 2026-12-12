"""相册组件包（原 astrbot_plugin_gallery 独立插件）。

并入 `astrbot_plugin_nai_image` 后不再作为独立插件注册 Star，
由宿主的 `NAIGenerateImagePlugin` 在 initialize/terminate 里托管生命周期。

目录约定：
- `component.py`  组件主体（Web API + 扫描调度）
- `core/`         索引、适配器、缩略图、NSFW 判定
"""

from .component import GalleryComponent

__all__ = ["GalleryComponent"]
