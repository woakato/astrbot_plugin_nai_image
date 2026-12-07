"""相册插件入口。

设计要点：
- 只读挂载来源目录，不改动任何别的插件的文件
- 索引与缩略图都放在自己的 plugin_data 下
- 所有数据库访问走单连接 + 线程锁，并通过 to_thread 执行，避免阻塞事件循环
"""

from __future__ import annotations

import asyncio
import base64
import threading
import time
from pathlib import Path
from typing import Any, Callable

from astrbot.api import logger
from astrbot.api.star import Context, StarTools
from astrbot.api.web import error_response, file_response, json_response
from astrbot.api.web import request as web_request

if __package__:
    from .core import db as dbmod
    from .core import scanner, sources, thumbs
else:  # pragma: no cover - 兼容 AstrBot 以 sys.path 方式加载
    from core import db as dbmod
    from core import scanner, sources, thumbs

# 并入 astrbot_plugin_nai_image 后，插件名与路由前缀都跟随宿主。
# Bridge 只转发带宿主插件名前缀的请求，所以这里不能再用自己的名字。
PLUGIN_NAME = "astrbot_plugin_nai_image"
API_PREFIX = f"/{PLUGIN_NAME}/api"
DATA_SUBDIR = "gallery"
LOG_TAG = "[gallery]"


class GalleryComponent:
    """相册组件：不单独注册 Star，由宿主插件托管生命周期。

    宿主在 initialize 里构造并调用 `initialize()`，在 terminate 里调用
    `terminate()`；路由与页面都挂在宿主插件名下。
    """

    def __init__(self, context: Context, config: dict):
        self.context = context
        # 宿主传进来的是 AstrBotConfig，转成普通 dict 后用 .get() 读默认值
        self.config = dict(config or {})
        self._conn = None
        self._db_lock = threading.RLock()
        self._scan_task: asyncio.Task | None = None
        self._scan_state: dict[str, Any] = {"running": False, "last": {}}
        self.data_dir = Path(".")
        self.db_path = Path("index.db")
        self.thumb_dir = Path("thumbs")

    # ------------------------------------------------------------ 生命周期

    async def initialize(self) -> None:
        self.data_dir = self._plugin_data_dir()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.data_dir / "index.db"
        self.thumb_dir = self.data_dir / "thumbs"
        self._conn = dbmod.open_db(self.db_path)
        self._register_sources()
        self._register_apis()
        logger.info(f"{LOG_TAG} 就绪 | db={self.db_path}")
        if bool(self.config.get("auto_scan_on_start", True)):
            self._scan_task = asyncio.create_task(self._scan_all_safe())

    async def terminate(self) -> None:
        if self._scan_task and not self._scan_task.done():
            self._scan_task.cancel()
        if self._conn is not None:
            try:
                self._conn.close()
            except Exception:  # noqa: BLE001
                pass
        logger.info(f"{LOG_TAG} 已卸载")

    def _plugin_data_dir(self) -> Path:
        try:
            base = Path(StarTools.get_data_dir(PLUGIN_NAME))
        except Exception:  # noqa: BLE001 - 兜底到标准位置
            from astrbot.core.utils.astrbot_path import get_astrbot_plugin_data_path

            base = Path(get_astrbot_plugin_data_path()) / PLUGIN_NAME
        # 与宿主的 usage_stats.json / image_history 分开，避免混在一起
        return base / DATA_SUBDIR

    # ------------------------------------------------------------ 数据源登记

    def _resolve_nai_dir(self) -> Path:
        custom = str(self.config.get("nai_history_dir") or "").strip()
        if custom:
            return Path(custom)
        try:
            from astrbot.core.utils.astrbot_path import get_astrbot_plugin_data_path

            base = Path(get_astrbot_plugin_data_path())
        except Exception:  # noqa: BLE001
            base = Path("data/plugin_data")
        return base / "astrbot_plugin_nai_image" / "image_history"

    def _desired_sources(self) -> list[tuple[str, str, str]]:
        """按当前配置算出「应当存在且启用」的数据源。"""
        desired: list[tuple[str, str, str]] = []
        if bool(self.config.get("enable_nai_source", True)):
            desired.append(("NAI 生图", str(self._resolve_nai_dir()), "nai"))
        raw = self.config.get("extra_dirs") or ""
        if isinstance(raw, str):
            lines = [line.strip() for line in raw.splitlines()]
        elif isinstance(raw, (list, tuple)):
            lines = [str(item).strip() for item in raw]
        else:
            lines = []
        for index, line in enumerate(lines):
            if not line or not Path(line).is_absolute():
                continue
            path = Path(line)
            name = path.name or f"目录 {index + 1}"
            desired.append((name, str(path), "directory"))
        return desired

    def _register_sources(self) -> None:
        with self._db_lock:
            result = dbmod.sync_sources(self._conn, self._desired_sources())
        if result["disabled"]:
            logger.info(
                f"{LOG_TAG} 已停用 {result['disabled']} 个不在配置里的数据源"
                "（索引保留，重新启用即恢复）"
            )

    # ------------------------------------------------------------ Web API

    def _register_apis(self) -> None:
        register_api = self.context.register_web_api
        routes = (
            ("list", self.api_list, ["POST"], "相册：分页列表"),
            ("thumb", self.api_thumb, ["GET"], "相册：缩略图"),
            ("thumbs", self.api_thumbs, ["POST"], "相册：批量缩略图（data URL）"),
            ("image", self.api_image, ["GET"], "相册：原图"),
            ("nsfw", self.api_nsfw, ["POST"], "相册：标记敏感"),
            ("favorite", self.api_favorite, ["POST"], "相册：收藏"),
            ("delete", self.api_delete, ["POST"], "相册：移入回收站"),
            ("restore", self.api_restore, ["POST"], "相册：从回收站恢复"),
            ("sources", self.api_sources, ["GET"], "相册：数据源状态"),
            ("stats", self.api_stats, ["GET"], "相册：统计"),
            ("reindex", self.api_reindex, ["POST"], "相册：重新扫描"),
            ("duplicates", self.api_duplicates, ["GET"], "相册：同内容分组"),
        )
        for name, handler, methods, desc in routes:
            register_api(f"{API_PREFIX}/{name}", handler, methods, desc)

    async def _db(self, fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
        """在线程池里拿着锁跑一次数据库操作，避免阻塞事件循环。"""

        def run() -> Any:
            with self._db_lock:
                return fn(*args, **kwargs)

        return await asyncio.to_thread(run)

    async def api_list(self) -> Any:
        body: dict[str, Any] = {}
        try:
            parsed = await web_request.json(default={})
            if isinstance(parsed, dict):
                body = parsed
        except Exception:  # noqa: BLE001
            body = {}

        try:
            limit = int(body.get("limit", 24))
        except (TypeError, ValueError):
            limit = 24
        source_raw = body.get("source")
        try:
            source_id = int(source_raw) if source_raw not in (None, "", 0) else None
        except (TypeError, ValueError):
            source_id = None

        mode = str(body.get("nsfw") or "hide").lower()
        if mode not in ("hide", "show", "only"):
            mode = "hide"

        sort = str(body.get("sort") or "newest").lower()
        if sort not in ("newest", "oldest"):
            sort = "newest"

        since_ts = None
        days_raw = body.get("days")
        if days_raw not in (None, "", 0):
            try:
                since_ts = time.time() - float(days_raw) * 86400.0
            except (TypeError, ValueError):
                since_ts = None

        orient = str(body.get("orient") or "").lower() or None
        if orient not in (None, "portrait", "landscape", "square"):
            orient = None

        data = await self._db(
            dbmod.list_images,
            self._conn,
            cursor=body.get("cursor") or None,
            limit=limit,
            q=(str(body.get("q")) if body.get("q") else None),
            nsfw=mode,
            source_id=source_id,
            include_deleted=bool(body.get("deleted")),
            sort=sort,
            since_ts=since_ts,
            orient=orient,
            model=(str(body.get("model")) if body.get("model") else None),
            favorite_only=bool(body.get("favorite")),
        )
        data["stats"] = await self._db(dbmod.stats, self._conn)
        # dbmod.stats 只统计索引库（bytes），不含缩略图目录；list 的 stats 也补上 cache_bytes，
        # 否则前端 `stats.cache_bytes ?? 0` 会一直显示 0 B（真实缓存可能已有几 MB）。
        data["stats"]["cache_bytes"] = await asyncio.to_thread(
            thumbs.cache_bytes, self.thumb_dir
        )
        data["sources"] = await self._db(dbmod.list_sources, self._conn)
        data["scan"] = self._scan_state
        return json_response({"status": "ok", "data": data})

    async def api_sources(self) -> Any:
        items = await self._db(dbmod.list_sources, self._conn)
        return json_response({"status": "ok", "data": {"items": items, "scan": self._scan_state}})

    async def api_duplicates(self) -> Any:
        """同内容分组：按 sha256 找重复文件（只报告，不删任何东西）。"""
        try:
            limit = int(web_request.query.get("limit") or 50)
        except (AttributeError, TypeError, ValueError):
            limit = 50
        groups = await self._db(dbmod.duplicate_groups, self._conn, limit)
        total_wasted = sum(int(group["wasted"]) for group in groups)
        return json_response(
            {
                "status": "ok",
                "data": {
                    "groups": groups,
                    "group_count": len(groups),
                    "wasted_bytes": total_wasted,
                },
            }
        )

    async def api_stats(self) -> Any:
        data = await self._db(dbmod.stats, self._conn)
        data["cache_bytes"] = await asyncio.to_thread(thumbs.cache_bytes, self.thumb_dir)
        data["scan"] = self._scan_state
        return json_response({"status": "ok", "data": data})

    async def api_nsfw(self) -> Any:
        body = await web_request.json(default={})
        if not isinstance(body, dict):
            return error_response("参数无效", status_code=400)
        try:
            image_id = int(body.get("id"))
        except (TypeError, ValueError):
            return error_response("id 无效", status_code=400)
        value = bool(body.get("value"))
        ok = await self._db(dbmod.set_nsfw, self._conn, image_id, value)
        if not ok:
            return error_response("图片不存在", status_code=404)
        return json_response({"status": "ok", "data": {"id": image_id, "nsfw": value}})

    async def api_favorite(self) -> Any:
        body = await web_request.json(default={})
        if not isinstance(body, dict):
            return error_response("参数无效", status_code=400)
        try:
            image_id = int(body.get("id"))
        except (TypeError, ValueError):
            return error_response("id 无效", status_code=400)
        value = bool(body.get("value"))
        ok = await self._db(dbmod.set_favorite, self._conn, image_id, value)
        if not ok:
            return error_response("图片不存在", status_code=404)
        return json_response(
            {"status": "ok", "data": {"id": image_id, "favorite": value}}
        )

    async def api_delete(self) -> Any:
        body = await web_request.json(default={})
        ids, truncated = self._parse_ids(body)
        if not ids:
            return error_response("ids 无效", status_code=400)
        removed = await self._db(dbmod.soft_delete, self._conn, ids)
        logger.info(f"{LOG_TAG} 移入回收站 requested={len(ids)} removed={removed}")
        return json_response(
            {
                "status": "ok",
                "data": {
                    "removed": removed,
                    "requested": len(ids),
                    "skipped": max(0, len(ids) - removed),
                    "truncated": truncated,
                },
            }
        )

    async def api_restore(self) -> Any:
        body = await web_request.json(default={})
        ids, truncated = self._parse_ids(body)
        if not ids:
            return error_response("ids 无效", status_code=400)
        restored = await self._db(dbmod.restore, self._conn, ids)
        logger.info(f"{LOG_TAG} 从回收站恢复 requested={len(ids)} restored={restored}")
        return json_response(
            {
                "status": "ok",
                "data": {
                    "restored": restored,
                    "requested": len(ids),
                    "skipped": max(0, len(ids) - restored),
                    "truncated": truncated,
                },
            }
        )

    @staticmethod
    def _parse_ids(body: Any) -> tuple[list[int], bool]:
        """解析 id 列表；返回 (ids, 是否因 500 上限被截断)。"""
        if not isinstance(body, dict):
            return [], False
        raw = body.get("ids")
        if raw is None and "id" in body:
            raw = [body.get("id")]
        if not isinstance(raw, (list, tuple)):
            return [], False
        result: list[int] = []
        for item in raw:
            try:
                result.append(int(item))
            except (TypeError, ValueError):
                continue
        trimmed = len(result) > 500
        return result[:500], trimmed

    @staticmethod
    def _wants_data_url() -> bool:
        """页面在 sandbox iframe 里拿不到 cookie，只能经 bridge 取 data URL。"""
        query = web_request.query
        fmt = str(query.get("format") or "").lower() if hasattr(query, "get") else ""
        return fmt in ("dataurl", "data_url", "b64", "base64")

    @staticmethod
    def _data_url(raw: bytes, mime: str) -> str:
        return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"

    async def api_thumb(self) -> Any:
        image = await self._resolve_image()
        if image is None:
            return error_response("图片不存在", status_code=404)
        path, item = image
        max_size = int(self.config.get("thumb_max_size", 320) or 320)
        key = thumbs.thumb_key(
            item["source_id"], item["name"], item["mtime_ns"], item["size"], max_size
        )
        try:
            thumb_path = await asyncio.to_thread(
                thumbs.ensure_thumb, path, self.thumb_dir, key, max_size
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"{LOG_TAG} 缩略图生成失败 {item['name']}: {exc!r}")
            # 缩略图做不出来（典型：上游把错误页当图片存成了 .img）属于「这张不可用」，
            # 不是服务端故障：返回 404 让前端按失败卡处理，别用 500 污染监控与日志。
            return error_response("缩略图不可用", status_code=404)
        if self._wants_data_url():
            raw = await asyncio.to_thread(thumb_path.read_bytes)
            return json_response(
                {
                    "status": "ok",
                    "data": {
                        "id": item["id"],
                        "data_url": self._data_url(raw, "image/jpeg"),
                    },
                }
            )
        headers = {
            "Cache-Control": "public, max-age=86400",
            "ETag": thumbs.etag_for(key),
        }
        return file_response(thumb_path, content_type="image/jpeg", headers=headers)

    async def api_thumbs(self) -> Any:
        """批量缩略图。页面在 sandbox iframe 里无法直接 <img> 拉图，一次性取回。"""
        body = await web_request.json(default={})
        ids, _truncated = self._parse_ids(body)
        if not ids:
            return error_response("ids 无效", status_code=400)
        ids = ids[:48]
        # 批量取图同样受可见性约束：只有调用方声明要显示敏感内容时才允许取敏感图。
        allow_nsfw = str(body.get("nsfw") or "").strip().lower() in (
            "1",
            "true",
            "yes",
            "on",
            "show",
            "only",
        )
        # 与 api_image 同口径：回收站里的图必须显式 deleted=1 才给缩略图，
        # 否则批量接口会绕过「软删内容不出现在相册」的约定。
        allow_deleted = str(body.get("deleted") or "").strip().lower() in (
            "1",
            "true",
            "yes",
            "on",
        )
        max_size = int(self.config.get("thumb_max_size", 320) or 320)
        results: list[dict[str, Any]] = []
        for image_id in ids:
            item = await self._db(
                dbmod.get_image,
                self._conn,
                image_id,
                allow_nsfw=allow_nsfw,
                allow_deleted=allow_deleted,
            )
            path = self._safe_media_path(item) if item else None
            if item is None or path is None:
                results.append({"id": image_id, "data_url": None, "error": "图片不存在"})
                continue
            key = thumbs.thumb_key(
                item["source_id"], item["name"], item["mtime_ns"], item["size"], max_size
            )
            try:
                thumb_path = await asyncio.to_thread(
                    thumbs.ensure_thumb, path, self.thumb_dir, key, max_size
                )
                raw = await asyncio.to_thread(thumb_path.read_bytes)
            except Exception as exc:  # noqa: BLE001
                logger.warning(f"{LOG_TAG} 缩略图生成失败 {item['name']}: {exc!r}")
                results.append({"id": image_id, "data_url": None, "error": "缩略图生成失败"})
                continue
            results.append({"id": image_id, "data_url": self._data_url(raw, "image/jpeg")})
        return json_response({"status": "ok", "data": {"items": results}})

    async def api_image(self) -> Any:
        image = await self._resolve_image()
        if image is None:
            return error_response("图片不存在", status_code=404)
        path, item = image
        mime = self._guess_mime(item)
        if mime == "application/octet-stream":
            # 未知扩展名（历史脏数据里的 .img 占位页）不当作可显示图片下发。
            logger.warning(f"{LOG_TAG} 非图片资源，拒绝下发 {item['name']}")
            return error_response("该记录不是可显示的图片", status_code=404)
        if self._wants_data_url():
            raw = await asyncio.to_thread(path.read_bytes)
            return json_response(
                {
                    "status": "ok",
                    "data": {
                        "id": item["id"],
                        "data_url": self._data_url(raw, mime),
                    },
                }
            )
        headers = {"Cache-Control": "public, max-age=3600"}
        return file_response(path, content_type=mime, headers=headers)

    async def _resolve_image(self) -> tuple[Path, dict[str, Any]] | None:
        query = web_request.query
        raw = query.get("id") if hasattr(query, "get") else None
        try:
            image_id = int(raw)
        except (TypeError, ValueError):
            return None
        # 敏感/回收站内容必须由请求方显式索取（nsfw=1 / deleted=1）。
        # 默认按 list 的默认口径：隐藏敏感、只要未删除。
        allow_nsfw = self._query_flag("nsfw")
        allow_deleted = self._query_flag("deleted")
        item = await self._db(
            dbmod.get_image,
            self._conn,
            image_id,
            allow_nsfw=allow_nsfw,
            allow_deleted=allow_deleted,
        )
        if not item:
            return None
        path = self._safe_media_path(item)
        if path is None:
            return None
        return path, item

    @staticmethod
    def _query_flag(name: str) -> bool:
        """查询参数里的开关：1/true/yes/show/only 都算开启。"""
        try:
            raw = web_request.query.get(name) if hasattr(web_request.query, "get") else None
        except Exception:  # noqa: BLE001 - 缺请求上下文时按默认（关闭）处理
            raw = None
        return str(raw or "").strip().lower() in ("1", "true", "yes", "on", "show", "only")

    def _safe_media_path(self, item: dict[str, Any]) -> Path | None:
        root = Path(str(item["source_root"])).resolve()
        candidate = (root / str(item["name"])).resolve()
        if root != candidate and root not in candidate.parents:
            logger.warning(f"{LOG_TAG} 拒绝越界路径 {candidate}")
            return None
        if not candidate.is_file():
            return None
        return candidate

    @staticmethod
    def _guess_mime(item: dict[str, Any]) -> str:
        ext = str(item.get("ext") or "").lower()
        return {
            "png": "image/png",
            "jpg": "image/jpeg",
            "jpeg": "image/jpeg",
            "webp": "image/webp",
            "gif": "image/gif",
            "bmp": "image/bmp",
        }.get(ext, "application/octet-stream")

    # ------------------------------------------------------------ 扫描

    async def api_reindex(self) -> Any:
        if self._scan_state.get("running"):
            return json_response(
                {"status": "ok", "data": {"running": True, "message": "扫描进行中"}}
            )
        self._scan_task = asyncio.create_task(self._scan_all_safe())
        return json_response({"status": "ok", "data": {"running": True}})

    async def _scan_all_safe(self) -> None:
        self._scan_state = {"running": True, "last": self._scan_state.get("last", {})}
        results: dict[str, Any] = {}
        try:
            items = await self._db(dbmod.list_enabled_sources, self._conn)
            for source in items:
                try:
                    result = await asyncio.to_thread(self._scan_one, source)
                    results[source["name"]] = result
                    logger.info(
                        f"{LOG_TAG} 扫描 {source['name']}: "
                        f"新增 {result['added']} 更新 {result['updated']} "
                        f"跳过 {result['skipped']} 错误 {result['errors']} "
                        f"用时 {result['elapsed']}s"
                    )
                except Exception as exc:  # noqa: BLE001
                    logger.warning(f"{LOG_TAG} 扫描失败 {source.get('name')}: {exc!r}")
                    results[str(source.get("name"))] = {"error": repr(exc)}
            self._prune_cache()
        finally:
            self._scan_state = {"running": False, "last": results}

    def _scan_one(self, source: dict[str, Any]) -> dict[str, Any]:
        max_size = int(self.config.get("thumb_max_size", 320) or 320)
        with self._db_lock:
            return scanner.scan_source(
                self._conn, source, thumb_max_size=max_size
            )

    def _source_containing(self, items: list[dict[str, Any]], target: Path) -> dict[str, Any] | None:
        """找出 ``target`` 所在的数据源；不在任何来源目录里时返回 None。"""
        for source in items:
            root = str(source.get("root") or "").strip()
            if not root:
                continue
            try:
                if target.is_relative_to(Path(root)):
                    return source
            except (OSError, ValueError):
                continue
        return None

    async def index_file(self, path: str | Path) -> dict[str, Any] | None:
        """把刚保存的单个图片增量入库（生图后立即可在相册看到）。

        只做一次 upsert，不重扫目录；任何异常都由调用方兜住，绝不能影响出图。
        """
        if self._conn is None:
            return None
        target = Path(path)
        # 只匹配启用的源：关掉某个数据源后，新图不该再进相册（与扫描口径一致）。
        items = await self._db(dbmod.list_enabled_sources, self._conn)
        source = self._source_containing(items, target)
        if source is None:
            return {"indexed": False, "reason": "not_in_source", "path": str(target)}
        result = await self._db(scanner.index_path, self._conn, source, target)
        if result.get("indexed") and not result.get("unchanged"):
            logger.info(
                f"{LOG_TAG} 增量索引 {result.get('rel_path')} | "
                f"added={result.get('added')} nsfw={result.get('nsfw')} "
                f"id={result.get('id')}"
            )
        return result

    def _prune_cache(self) -> None:
        try:
            limit_mb = int(self.config.get("cache_limit_mb", 512) or 512)
        except (TypeError, ValueError):
            limit_mb = 512
        if limit_mb <= 0:
            return
        removed = thumbs.prune_cache(self.thumb_dir, limit_mb * 1024 * 1024)
        if removed:
            logger.info(f"{LOG_TAG} 清理缩略图缓存 {removed} 个")

