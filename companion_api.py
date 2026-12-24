"""陪伴系列插件直连扩展 API（对齐 astrbot_plugin_image_companion 的接口契约）。

陪伴插件通过 ``sys.modules`` 里的 ``get_nai_image_api()`` 或
``context.get_registered_star("astrbot_plugin_nai_image").star_cls.extension_api``
发现本接口，调用方式与 image_companion 完全一致，因此无需经过本地
OpenAI 兼容代理即可完成生图。

本模块只依赖插件实例暴露的既有方法（``_generate_one`` 等），不修改任何
核心生图逻辑，也不做上游可达性预检。
"""

from __future__ import annotations

import asyncio
import math
import re
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any

from astrbot.api import logger
from astrbot.api.star import StarTools

if __package__:
    from .command_args import (
        MAX_CHARACTERS_V4,
        max_characters_for_model,
        normalize_image_size,
        normalize_image_style,
    )
    from .prompt_processing import normalize_prompt
    from .starbridge import MODEL_ALIASES, validate_infill_mask_bytes
else:
    from command_args import (
        MAX_CHARACTERS_V4,
        max_characters_for_model,
        normalize_image_size,
        normalize_image_style,
    )
    from prompt_processing import normalize_prompt
    from starbridge import MODEL_ALIASES, validate_infill_mask_bytes

if TYPE_CHECKING:
    from .main import NAIGenerateImagePlugin

_LOG_TAG = "[NAI-Image][companion]"

# 陪伴请求中的提示词模式归一化结果
_PROMPT_FORMAT_NATURAL = "natural_language"
_PROMPT_FORMAT_NAI = "nai"

# 陪伴插件常见比例写法 → NAI 尺寸键（传统 GET 直连分档）。
_COMPANION_RATIO_SIZES = {
    "1:1": "方图",
    "2:3": "竖图",
    "3:4": "竖图",
    "9:16": "竖图",
    "3:2": "横图",
    "4:3": "横图",
    "16:9": "横图",
}

# 陪伴插件常见比例写法 → OpenAI/官方 /ai/ 协议下的 NAI 1MP 标准 64 倍数分辨率
# （所有档位均 <= 1,048,576 像素，与默认 832x1216 / 1216x832 / 1024x1024 同计费档）。
_COMPANION_OPENAI_RATIO_SIZES = {
    "1:1": "1024x1024",
    "2:3": "832x1216",
    "3:2": "1216x832",
    "3:4": "896x1152",
    "4:3": "1152x896",
    "9:16": "768x1344",
    "16:9": "1344x768",
}

# OpenAI 风格的 "1024x1024" 尺寸写法。
_WH_SIZE_RE = re.compile(r"^\s*(\d{1,5})\s*[x×*]\s*(\d{1,5})\s*$", re.IGNORECASE)

# 自然语言模式下的空白折叠（保留句子结构，不注入逗号）。
_WHITESPACE_RE = re.compile(r"\s+")

# 从底层 reason 提取 HTTP 状态码（兼容 http_502 与 HTTP 502 两种格式）。
_HTTP_STATUS_REASON_RE = re.compile(
    r"\bhttp_(\d{3})\b|\bHTTP\s+(\d{3})\b", re.IGNORECASE
)
_RETRYABLE_HTTP_STATUSES = frozenset({429, 502, 503, 504})
_RETRYABLE_REASONS = frozenset({"web_job_failed", "empty_response"})
_MAYBE_BILLED_MARKERS = ("可能计费", "可能已计费", "可能已扣费")

# 陪伴请求中的主体/参考模式契约常量。
_NON_CHARACTER_SUBJECT_MODES = frozenset({"scene_only", "edit_preserve"})
_VALID_REFERENCE_MODES = frozenset({"img2img", "vibe", "director"})
_VALID_NEGATIVE_MODES = frozenset({"merge", "replace", "default"})
_NEGATIVE_SPLIT_RE = re.compile(r"[,，\r\n]+")

# 检测正向提示词中显式 NSFW / Explicit 标签（配合 Curated 变体模型给出诚实提示）。
# 先剔除明确否定语境（如 "no nsfw" / "not explicit"）与 NAI 负权重抑制块（如 "-1::nsfw::"），
# 避免误报正常安全提示词或仅出现在负向提示词中的过滤词。
_NSFW_NEGATIVE_WEIGHT_RE = re.compile(
    r"(?:^|[\s,，;；])-\d+(?:\.\d+)?::.*?::", re.IGNORECASE
)
_NSFW_NEGATED_PHRASE_RE = re.compile(
    r"\b(?:no|not|non|without|avoid|never)[\s_-]+"
    r"(?:nsfw|explicit|nude|naked|erotic|hentai|sex|uncensored|r-?18)\b",
    re.IGNORECASE,
)
_NSFW_EXPLICIT_TAG_RE = re.compile(
    r"(?<![a-z0-9_])(?:"
    r"nsfw"
    r"|rating\s*[:_]\s*(?:explicit|nsfw)"
    r"|explicit"
    r"|uncensored"
    r"|r[-_]?18"
    r"|hentai"
    r"|erotic"
    r"|naked"
    r"|topless"
    r"|bottomless"
    r"|nipples?"
    r"|pussy"
    r"|penis"
    r"|vaginal"
    r"|fellatio"
    r"|intercourse"
    r"|sex"
    r"|nude(?!\s+(?:lipstick|makeup|nails?|polish|beige|tone|palette|colou?r|shoes?|heels?))"
    r")(?![a-z0-9_])",
    re.IGNORECASE,
)

# 支持 NAI V4 / V4.5 / V5 多角色坐标（v4_prompt.caption.char_captions）的模型标识。
_MULTI_CHAR_MODEL_RE = re.compile(
    r"^(?:nai[-_]diffusion[-_][45](?:\b|[-_])|nai[-_]?(?:4|45|5)(?:\b|[-_])|v(?:4(?:\.5)?|5)$)",
    re.IGNORECASE,
)

# 纯改图自动匹配原图比例的像素约束（保持在 NovelAI 标准计费面积上限内）。
_EDIT_STANDARD_MAX_AREA = 1_048_576
_EDIT_MAX_VALID_PIXELS = 3_145_728
_EDIT_MAX_SIDE = 1920
_EDIT_MIN_SIDE = 64
_EDIT_EXACT_MIN_SIDE = 512
_EXIF_ORIENTATION_TAG = 274
_EXIF_TRANSPOSE_ORIENTATIONS = frozenset({5, 6, 7, 8})


def _format_error(reason: str) -> str:
    """延迟导入 main._format_generate_error，同时兼容包内导入与顶层脚本导入。"""
    if __package__:
        from .main import _format_generate_error
    else:
        from main import _format_generate_error
    return _format_generate_error(reason)


def _first_text(*values: Any) -> str:
    """返回第一个非空字符串，全部为空时返回空串。"""
    for value in values:
        text = str(value or "").strip()
        if text:
            return text
    return ""


def merge_negative_prompts(*parts: Any) -> str:
    """按逗号/换行拆分并去重合并多段负向提示词，保持首次出现顺序与原大小写。

    对空白与大小写做归一化判重（保留 NovelAI 权重标记如 ``1.2::lowres::``），
    避免陪伴侧追加负面词与 NAI 插件自身高质量负向模板重复堆叠。
    """
    seen: set[str] = set()
    merged: list[str] = []
    for part in parts:
        if not isinstance(part, str):
            continue
        for token in _NEGATIVE_SPLIT_RE.split(part):
            cleaned = token.strip()
            if not cleaned:
                continue
            key = _WHITESPACE_RE.sub(" ", cleaned).casefold()
            if key in seen:
                continue
            seen.add(key)
            merged.append(cleaned)
    return ", ".join(merged)


def _normalize_model_name(model: Any) -> str:
    """展开常见模型别名并规范化首尾空白，未知模型名原样保留。"""
    raw = str(model or "").strip()
    if not raw:
        return ""
    return MODEL_ALIASES.get(raw.casefold(), raw)


def is_curated_model(model: Any) -> bool:
    """判断生效模型名是否属于 NAI Curated（``*-curated``）安全变体。"""
    normalized = _normalize_model_name(model)
    return normalized.casefold().endswith("-curated")


def has_nsfw_explicit_tags(*texts: Any) -> bool:
    """检测正向提示词中是否包含显式 NSFW / Explicit 标签。

    仅应传入正向提示词（及多角色正向 caption），不检查负向提示词；
    明确否定语境（如 ``no nsfw`` / ``not explicit``）与 NAI 负权重抑制块
    （如 ``-1::nsfw::``）不会被误判。
    """
    for value in texts:
        if not isinstance(value, str):
            continue
        cleaned = value.strip()
        if not cleaned:
            continue
        sanitized = _NSFW_NEGATIVE_WEIGHT_RE.sub(" ", cleaned)
        sanitized = _NSFW_NEGATED_PHRASE_RE.sub(" ", sanitized)
        if _NSFW_EXPLICIT_TAG_RE.search(sanitized):
            return True
    return False


def _extract_request_negative(req: dict[str, Any]) -> tuple[bool, str]:
    """从请求字典提取负向提示词（兼容 ``negative`` / ``uc`` / ``negative_prompt``）。

    返回 ``(has_explicit_str, text)``：
    - 存在非空字符串时按 ``negative`` > ``uc`` > ``negative_prompt`` 返回首个非空值；
    - 仅存在显式空串（如 ``negative=""`` 或 ``uc=""``）时返回 ``(True, "")``，
      便于 ``negative_mode="replace"`` 显式清空插件默认负向词；
    - 均未提供字符串时返回 ``(False, "")``。
    """
    saw_str = False
    for key in ("negative", "uc", "negative_prompt"):
        value = req.get(key)
        if isinstance(value, str):
            saw_str = True
            cleaned = value.strip()
            if cleaned:
                return True, cleaned
    return saw_str, ""


def resolve_companion_negative(
    req: dict[str, Any],
    *,
    section_negative: str = "",
    plugin_negative: str = "",
) -> tuple[str | None, str, str]:
    """按双端 ``negative_mode`` 契约解析传给底层生图的负向提示词。

    同时支持请求字典中的 ``negative``、别名 ``uc``（NovelAI Undesired Content）
    与 ``negative_prompt``。

    契约规则：
    - 未传 ``negative_mode`` 时默认 ``"replace"``（兼容旧版调用方）：有非空负面词时
      覆盖插件默认值；均为空时传 ``None`` 沿用插件自身 ``self.negative``。
    - ``negative_mode == "default"``：显式沿用插件自身 ``self.negative``，忽略请求/分节
      中的负向覆盖，返回 ``(None, plugin_negative, "default")``。
    - ``negative_mode == "merge"``：将插件自身 ``self.negative`` 与请求/分节负向词
      去重合并；若请求与分节均为空则传 ``None`` 原样沿用插件自身 ``self.negative``。
    - 显式 ``negative_mode == "replace"``：使用请求/分节负向词替代插件默认值；
      若显式传入空串 ``negative=""`` / ``uc=""`` 且无分节负面词，传 ``""`` 清空插件默认负面词。

    Returns:
        ``(generator_negative_arg, effective_negative, effective_negative_mode)``。
    """
    raw_mode = req.get("negative_mode")
    normalized_mode = str(raw_mode or "").strip().casefold()
    mode_explicit = (
        isinstance(raw_mode, str) and normalized_mode in _VALID_NEGATIVE_MODES
    )
    if not mode_explicit:
        normalized_mode = "replace"

    has_str_negative, req_neg = _extract_request_negative(req)
    sec_neg = str(section_negative or "").strip()
    plug_neg = str(plugin_negative or "").strip()

    if normalized_mode == "default":
        return None, plug_neg, "default"

    if normalized_mode == "merge":
        extra = merge_negative_prompts(req_neg, sec_neg)
        if extra:
            combined = merge_negative_prompts(plug_neg, extra)
            return combined, combined, "merge"
        return None, plug_neg, "merge"

    if mode_explicit:
        if has_str_negative or sec_neg:
            combined = merge_negative_prompts(req_neg, sec_neg)
            return combined, combined, "replace"
        return None, plug_neg, "replace"

    # 旧调用方未传 negative_mode：保持原有覆盖语义与空串回退行为。
    legacy = req_neg or sec_neg
    if legacy:
        return legacy, legacy, "replace"
    return None, plug_neg, "replace"


class NAIImageCompanionExtensionAPI:
    """供陪伴系列插件调用的直连生图接口。

    方法签名与 ``astrbot_plugin_image_companion`` 的 extension API 保持一致，
    仅 ``local_load_state`` 按约定不提供（NAI 为远端生图服务，无本地负载）。
    """

    def __init__(self, plugin: NAIGenerateImagePlugin) -> None:
        self._plugin = plugin
        self.generation_count = 0
        self.last_generation: dict[str, Any] = {}

    # ==== 状态查询 ====

    def _credential_status(self) -> tuple[bool, str]:
        """检查当前调用模式的地址与密钥就绪状态，不泄露凭据明文。"""
        plugin = self._plugin
        call_mode = str(getattr(plugin, "call_mode", "direct") or "direct")
        if call_mode == "openai":
            resolver = getattr(plugin, "_resolve_openai_channel_candidates", None)
            if callable(resolver):
                candidates, resolve_err = resolver()
                if not candidates:
                    return False, resolve_err or "openai_not_configured"
                if not any(
                    bool(str(ch.get("api_key") or "").strip())
                    or bool(ch.get("has_key"))
                    for ch in candidates
                ):
                    return False, "openai_key_missing"
                return True, "ready"
            base_url = str(getattr(plugin, "openai_api_base_url", "") or "").strip()
            api_key = str(getattr(plugin, "openai_api_key", "") or "").strip()
            if not base_url:
                return False, "openai_not_configured"
            if not api_key:
                return False, "openai_key_missing"
            return True, "ready"
        if str(getattr(plugin, "image_gen_key", "") or "").strip():
            return True, "ready"
        return False, "no_token"

    def _active_model_name(self, override_model: str = "") -> str:
        """返回当前模式生效的模型名（已展开常见别名，不含任何敏感信息）。"""
        plugin = self._plugin
        call_mode = str(getattr(plugin, "call_mode", "direct") or "direct")
        raw = str(override_model or "").strip()
        if not raw:
            slot_model_fn = getattr(plugin, "_slot_model", None)
            slot_model = slot_model_fn() if callable(slot_model_fn) else ""
            raw = str(
                slot_model
                or (
                    getattr(plugin, "openai_api_model", "")
                    if call_mode == "openai"
                    else getattr(plugin, "model", "")
                )
                or ""
            ).strip()
        return _normalize_model_name(raw)

    @staticmethod
    def _is_v5_model(model: str) -> bool:
        """判断模型是否属于 NovelAI V5 系列。"""
        normalized = _normalize_model_name(model)
        return normalized.casefold().startswith("nai-diffusion-5-")

    @staticmethod
    def _model_supports_multi_char(model: Any) -> bool:
        """判断指定模型是否支持 NAI V4/V4.5/V5 多角色坐标（排除 V3 等旧模型）。"""
        text = _normalize_model_name(model)
        if not text:
            return False
        return bool(_MULTI_CHAR_MODEL_RE.match(text))

    @classmethod
    def _max_multi_characters(cls, model: Any) -> int:
        """按模型版本返回多角色坐标数量上限（V4/V4.5 最多 6 个，V5 最多 22 个）。"""
        text = _normalize_model_name(model)
        if not text:
            return MAX_CHARACTERS_V4
        return max_characters_for_model(text)

    def _supported_reference_modes(self, model: str | None = None) -> list[str]:
        """返回当前调用模式与生效模型支持的参考图模式列表。"""
        plugin = self._plugin
        call_mode = str(getattr(plugin, "call_mode", "direct") or "direct")
        if call_mode != "openai":
            return []
        effective_model = self._active_model_name(model or "")
        if self._is_v5_model(effective_model):
            return ["director", "img2img"]
        return ["vibe", "director", "img2img"]

    def _configuration_warnings(self, model: str | None = None) -> list[str]:
        """预检模型与参数组合的已知不兼容项，输出通俗中文修正建议。"""
        plugin = self._plugin
        call_mode = str(getattr(plugin, "call_mode", "direct") or "direct")
        if call_mode != "openai":
            return []
        effective_model = self._active_model_name(model or "")
        if not self._is_v5_model(effective_model):
            return []
        warnings: list[str] = []
        ref_mode = str(
            getattr(plugin, "openai_reference_mode", "vibe") or "vibe"
        ).strip().casefold()
        if ref_mode == "vibe":
            warnings.append(
                f"当前官方协议模型（{effective_model}）属于 NAI V5，暂不支持 Vibe 参考模式；"
                "请在 NAI 生图设置中将「参考图使用模式」切换为「精准参考（director）」或「img2img」，"
                "或改用 NAI V4.5 模型。"
            )
        noise_schedule = str(
            getattr(plugin, "noise_schedule", "") or ""
        ).strip().casefold()
        if noise_schedule and noise_schedule != "karras":
            warnings.append(
                f"当前官方协议模型（{effective_model}）属于 NAI V5，仅支持 karras 噪声调度"
                f"（当前为 {noise_schedule}），请在设置中调整为 karras。"
            )
        return warnings

    def status(self) -> dict[str, Any]:
        """返回插件直连状态快照，供陪伴插件面板与状态查询使用。"""
        plugin = self._plugin
        call_mode = str(getattr(plugin, "call_mode", "direct") or "direct")
        credential_configured, credential_reason = self._credential_status()
        slot_model = getattr(plugin, "_slot_model", lambda: "")()
        slot = (
            getattr(plugin, "_active_artist_slot", lambda: None)()
            if getattr(plugin, "_artist_slots_enabled", lambda: False)()
            else None
        )
        default_model = slot_model or (
            getattr(plugin, "openai_api_model", "")
            if call_mode == "openai"
            else getattr(plugin, "model", "")
        )
        cap = self.capability_status(None)
        return {
            "enabled": bool(getattr(plugin, "enable_companion_link", True)),
            "plugin": "astrbot_plugin_nai_image",
            "call_mode": call_mode,
            "api_profile": "starbridge" if call_mode == "openai" else "direct",
            "default_model": default_model,
            # token_configured 保持原有语义（直连 token）；OpenAI 兼容模式
            # 是否就绪看 credential_configured。
            "token_configured": bool(plugin.image_gen_key),
            "credential_configured": credential_configured,
            "credential_reason": credential_reason,
            "operations": cap["operations"],
            "supported_reference_modes": cap.get("supported_reference_modes", []),
            "v5_vibe_incompatible": bool(cap.get("v5_vibe_incompatible", False)),
            "supports_infill": bool(cap.get("supports_infill", False)),
            "supports_multi_char": bool(cap.get("supports_multi_char", False)),
            "max_characters": int(cap.get("max_characters", 0)),
            "warnings": list(cap.get("warnings", ())),
            "base_url": plugin.base_url,
            "default_style": plugin.image_style,
            "artist_slot_name": str(slot.get("name", ""))
            if isinstance(slot, dict)
            else "",
            "default_size": plugin.image_size,
            "prompt_format": getattr(plugin, "companion_prompt_format", "")
            or "自然语言模式（en）",
            "reference_supported": call_mode == "openai",
            "reference_mode": getattr(plugin, "openai_reference_mode", "vibe"),
            "proxy_enabled": bool(getattr(plugin, "enable_proxy", True)),
            "bypass_system_proxy": bool(getattr(plugin, "bypass_system_proxy", True)),
            "proxy_online": plugin.proxy_runner is not None,
            "proxy_port": plugin.proxy_port,
            "generation_count": self.generation_count,
            "last_generation": dict(self.last_generation),
        }

    def companion_v2_status(self) -> dict[str, Any]:
        """返回符合 ``companion.provider-status.v1`` 的只读脱敏健康快照。"""
        cap = self.capability_status(None)
        call_mode = str(getattr(self._plugin, "call_mode", "direct") or "direct")
        return {
            "schema": "companion.provider-status.v1",
            "plugin_id": "astrbot_plugin_nai_image",
            "enabled": bool(cap.get("enabled", False)),
            "runtime_ready": bool(cap.get("available", False)),
            "reason": str(cap.get("reason", "")),
            "call_mode": call_mode,
            "operations": list(cap.get("operations", ())),
            "supported_reference_modes": list(
                cap.get("supported_reference_modes", ())
            ),
            "v5_vibe_incompatible": bool(cap.get("v5_vibe_incompatible", False)),
            "supports_infill": bool(cap.get("supports_infill", False)),
            "supports_multi_char": bool(cap.get("supports_multi_char", False)),
            "max_characters": int(cap.get("max_characters", 0)),
            "warnings": list(cap.get("warnings", ())),
        }

    def capability_status(self, owner: Any) -> dict[str, Any]:
        """返回与 image_companion 同构的能力状态。

        陪伴插件据此判断 ``available`` 与各后端是否就绪；这里把 NAI 直连同时
        映射为 ``nai`` 与 ``external`` 两个后端名，保证陪伴插件里针对
        ``external`` 的可用性检查在 NAI 直连模式下同样成立。
        """
        plugin = self._plugin
        if not bool(getattr(plugin, "enable_companion_link", True)):
            return {
                "installed": True,
                "enabled": False,
                "available": False,
                "reason": "disabled",
                "selected_backend": "nai",
                "backup_external_note": "disabled",
                "backends": {},
                "operations": [],
                "supported_reference_modes": [],
                "v5_vibe_incompatible": False,
                "supports_infill": False,
                "supports_multi_char": False,
                "max_characters": 0,
                "warnings": [],
            }
        # 只做本地就绪检查，不探测上游：上游可达性探测每次约 1 秒以上，
        # 而陪伴插件会高频轮询本接口，预检会拖慢主动链路；真实失败会由
        # 生图结果以明确的错误信息返回。
        call_mode = str(getattr(plugin, "call_mode", "direct") or "direct")
        credential_ok, credential_reason = self._credential_status()
        session_ok = plugin._session is not None and not plugin._session.closed
        nai_ready = credential_ok and session_ok
        effective_model = self._active_model_name()
        supports_multi_char = bool(
            nai_ready
            and call_mode == "openai"
            and self._model_supports_multi_char(effective_model)
        )
        max_characters = (
            self._max_multi_characters(effective_model)
            if supports_multi_char
            else 0
        )
        if not credential_ok:
            reason = credential_reason
        elif not session_ok:
            reason = "no_session"
        else:
            reason = "ready"
        ref_mode = str(
            getattr(plugin, "openai_reference_mode", "vibe") or "vibe"
        ).strip().casefold()
        v5_vibe_incompatible = (
            call_mode == "openai"
            and self._is_v5_model(effective_model)
            and ref_mode == "vibe"
        )
        supported_ref_modes = (
            self._supported_reference_modes(effective_model) if nai_ready else []
        )
        warnings = self._configuration_warnings(effective_model)
        return {
            "installed": True,
            "enabled": True,
            "available": nai_ready,
            "reason": reason,
            "selected_backend": "nai",
            "backup_external_note": "" if nai_ready else reason,
            "backends": {
                "nai": nai_ready,
                "external": nai_ready,
                "proxy": plugin.proxy_runner is not None,
            },
            "operations": (
                (["generate", "edit"] if call_mode == "openai" else ["generate"])
                if nai_ready
                else []
            ),
            "supported_reference_modes": supported_ref_modes,
            "v5_vibe_incompatible": v5_vibe_incompatible,
            "supports_infill": bool(nai_ready and call_mode == "openai"),
            "supports_multi_char": supports_multi_char,
            "max_characters": max_characters,
            "warnings": warnings,
        }

    async def maintenance(self, owner: Any) -> dict[str, Any]:
        """清理超过保留天数的直连生图文件，返回清理数量。"""
        plugin = self._plugin
        raw_retention = getattr(plugin, "companion_image_retention_days", 30)
        try:
            retention = 30 if raw_retention in (None, "") else int(raw_retention)
        except (TypeError, ValueError):
            retention = 30
        if retention <= 0:
            return {"removed_files": 0, "note": "未启用按天清理"}
        image_dir = self._companion_image_dir()
        cutoff = time.time() - retention * 86400
        try:
            removed = await asyncio.to_thread(
                self._cleanup_expired_images, image_dir, cutoff
            )
        except Exception as exc:
            logger.warning(f"{_LOG_TAG} 直连生图清理失败: {type(exc).__name__}: {exc}")
            return {"removed_files": 0, "note": f"清理失败: {type(exc).__name__}"}
        return {
            "removed_files": removed,
            "note": f"已清理 {removed} 张超期直连生图" if removed else "无超期文件",
        }

    @staticmethod
    def _cleanup_expired_images(image_dir: Path, cutoff: float) -> int:
        """同步遍历目录并删除早于 cutoff 的直连生图文件与孤儿临时文件。"""
        if not image_dir.exists():
            return 0
        removed = 0
        stale_tmp_cutoff = min(cutoff, time.time() - 3600)
        for path in image_dir.iterdir():
            if not path.is_file() or path.is_symlink():
                continue
            name = path.name
            is_managed_image = name.startswith("nai_")
            is_stale_tmp = name.startswith(".nai_") and name.endswith(".tmp")
            if not is_managed_image and not is_stale_tmp:
                continue
            try:
                mtime = path.stat().st_mtime
                if is_managed_image and mtime < cutoff:
                    path.unlink(missing_ok=True)
                    removed += 1
                elif is_stale_tmp and mtime < stale_tmp_cutoff:
                    path.unlink(missing_ok=True)
            except FileNotFoundError:
                continue
        return removed

    # ==== 生图 ====

    async def generate_for_companion(
        self,
        owner: Any,
        request: dict[str, Any],
        *,
        negative: str | None = None,
        uc: str | None = None,
        negative_mode: str | None = None,
        prompt_format: str | None = None,
        model_override: str | None = None,
        preserve_source_style: bool | None = None,
    ) -> dict[str, Any]:
        """按陪伴请求契约生成一张图片并返回文件路径。

        对陪伴插件传过来的请求做本土化适配：``prompt_text`` 是需求正文，
        ``prompt_sections`` 是结构化背景信息（穿搭/场景/记忆/构图等，正负向
        分开），两者会被合并成最终提示词；``workflow_kind`` 用于元数据记录，
        ``size`` / ``ratio`` / ``style`` 按 NAI 参数体系归一化。

        可选单次覆盖参数（支持以关键字参数或 ``request`` 字典字段传入，均仅对
        本次请求生效，绝不修改全局插件配置）：
        - ``negative`` / 别名 ``uc``：负向提示词（UC），配合 ``negative_mode``
          （``"merge"`` / ``"replace"`` / ``"default"``）解析；
        - ``prompt_format``：单次覆盖提示词格式（``"nai"`` / ``"natural_language"``）；
        - ``model_override``：单次覆盖生图模型（如 ``"nai-diffusion-5-full"``、
          ``"nai-diffusion-4-5-full"``），不改动插件配置或画师槽位；
        - ``preserve_source_style``：仅在显式 ``True`` 时跳过全局画师/风格预设；
          为 ``False`` 或省略时保留用户配置的 NAI 画风预设（纯 ``edit_preserve``
          兼容路径除外）。

        后端路由由插件全局 ``call_mode`` 决定：``openai`` 时走 OpenAI 兼容
        格式，参考图（可多张，最多 8 张）按插件「参考图使用模式」（vibe /
        img2img / director）路由，未带参考图且为 director 模式时使用设置里的
        兜底参考图，否则 ``/v1/images/generations`` 文生图；``direct`` 时走
        传统 GET（nai.sta1n.cn 文生图，参考图降级为文生图）。``strength``
        为重绘/参考强度。

        Returns:
            与 image_companion 同构的 ``{handled, backend, image_path, note,
            actual_model, prompt_format_used, curated_nsfw_warning, metadata}``。
        """
        plugin = self._plugin
        if not bool(getattr(plugin, "enable_companion_link", True)):
            return {"handled": False, "reason": "disabled"}
        req = dict(request) if isinstance(request, dict) else {}
        # 显式关键字参数优先级高于 request 字典同名字段，且仅作用于本地副本。
        if negative is not None or uc is not None:
            if isinstance(negative, str) and negative.strip():
                req["negative"] = negative
            elif isinstance(uc, str) and uc.strip():
                req["negative"] = uc
            elif isinstance(negative, str):
                req["negative"] = negative
            elif isinstance(uc, str):
                req["negative"] = uc
            req.pop("uc", None)
            req.pop("negative_prompt", None)
        if negative_mode is not None:
            req["negative_mode"] = negative_mode
        if prompt_format is not None and str(prompt_format).strip():
            req["prompt_format"] = str(prompt_format).strip()
        if preserve_source_style is not None:
            req["preserve_source_style"] = bool(preserve_source_style)

        # prompt_text 是需求正文；prompt_sections 是陪伴插件整理的背景信息
        # （穿搭、场景、视觉记忆、构图要求等，正/负向分开）。
        raw_prompt = _first_text(req.get("prompt_text"), req.get("prompt"))
        workflow_kind = _first_text(req.get("workflow_kind"), "text2img")[:40]
        session_key = _first_text(req.get("session_key"), req.get("continuity_key"))[
            :340
        ]
        reference_paths = self._resolve_reference_paths(req)
        reference_roles = self._resolve_reference_roles(req)
        strength = self._coerce_strength(req.get("strength"))
        mask_path = _first_text(
            req.get("mask_image_path"),
            req.get("mask_path"),
            req.get("edit_mask_path"),
        )
        is_mask_edit = workflow_kind.casefold() == "mask_edit" or bool(mask_path)
        subject_mode = _first_text(req.get("subject_mode")).casefold()
        is_pure_edit = self._is_pure_edit_request(
            workflow_kind=workflow_kind,
            reference_paths=reference_paths,
            reference_roles=reference_roles,
            subject_mode=subject_mode,
        )
        reference_mode_override = (
            "img2img"
            if is_mask_edit
            else self._resolve_reference_mode_override(req, is_pure_edit=is_pure_edit)
        )
        allow_fallback_references = (
            False
            if is_mask_edit
            else self._resolve_allow_fallback_references(
                req,
                subject_mode=subject_mode,
                is_pure_edit=is_pure_edit,
            )
        )
        effective_preserve_style = self._resolve_preserve_source_style(
            req,
            subject_mode=subject_mode,
        )

        if reference_paths:
            logger.info(
                f"{_LOG_TAG} 本次直连请求携带参考图 | kind={workflow_kind} "
                f"roles={reference_roles} ref_override={reference_mode_override or 'default'} "
                f"refs={len(reference_paths)} first={reference_paths[0][:160]} "
                f"strength={strength}"
            )

        explicit_prompt_format_raw = _first_text(req.get("prompt_format"))
        resolved_prompt_format = self._resolve_prompt_format(req)
        skip_global_translate = bool(
            explicit_prompt_format_raw
            and resolved_prompt_format == _PROMPT_FORMAT_NAI
        )
        style = self._coerce_style(req.get("style"))
        explicit_size = _first_text(req.get("size"), req.get("ratio"))
        is_openai_mode = getattr(plugin, "call_mode", "direct") == "openai"

        requested_model = _normalize_model_name(
            _first_text(
                model_override,
                req.get("model_override"),
                req.get("nai_model_override"),
                req.get("model"),
            )
        )
        actual_model = self._active_model_name(requested_model)

        if is_mask_edit:
            if not is_openai_mode:
                note = "🚫 局部重绘（mask_edit/infill）仅支持官方协议接口模式，未发起生图。"
                self._note_generation(
                    workflow_kind,
                    resolved_prompt_format,
                    style,
                    explicit_size or "",
                    "",
                    False,
                    note,
                )
                return {
                    "handled": True,
                    "backend": "NAI 生图",
                    "image_path": "",
                    "note": note,
                    "reason": "unsupported_mask_edit_mode",
                    "http_status": 400,
                    "retryable": False,
                    "actual_model": actual_model,
                    "prompt_format_used": resolved_prompt_format,
                    "curated_nsfw_warning": False,
                    "metadata": {
                        "actual_model": actual_model,
                        "prompt_format_used": resolved_prompt_format,
                        "curated_nsfw_warning": False,
                    },
                }
            if not reference_paths or not self._is_readable_nonempty_file(
                reference_paths[0]
            ):
                note = (
                    "🚫 局部重绘（mask_edit/infill）需要有效的原图文件，"
                    "请确认原图路径存在且可读，未发起生图（不会扣费）。"
                )
                self._note_generation(
                    workflow_kind,
                    resolved_prompt_format,
                    style,
                    explicit_size or "",
                    "",
                    False,
                    note,
                )
                return {
                    "handled": True,
                    "backend": "NAI 生图",
                    "image_path": "",
                    "note": note,
                    "reason": "mask_without_source_image",
                    "http_status": 400,
                    "retryable": False,
                    "actual_model": actual_model,
                    "prompt_format_used": resolved_prompt_format,
                    "curated_nsfw_warning": False,
                    "metadata": {
                        "actual_model": actual_model,
                        "prompt_format_used": resolved_prompt_format,
                        "curated_nsfw_warning": False,
                    },
                }
            if not mask_path or not Path(mask_path).is_file():
                note = "🚫 局部重绘（mask_edit/infill）必须同时提供有效的原图与蒙版图，未发起生图。"
                self._note_generation(
                    workflow_kind,
                    resolved_prompt_format,
                    style,
                    explicit_size or "",
                    "",
                    False,
                    note,
                )
                return {
                    "handled": True,
                    "backend": "NAI 生图",
                    "image_path": "",
                    "note": note,
                    "reason": "missing_mask_image",
                    "http_status": 400,
                    "retryable": False,
                    "actual_model": actual_model,
                    "prompt_format_used": resolved_prompt_format,
                    "curated_nsfw_warning": False,
                    "metadata": {
                        "actual_model": actual_model,
                        "prompt_format_used": resolved_prompt_format,
                        "curated_nsfw_warning": False,
                    },
                }
            mask_ok, mask_detail = await asyncio.to_thread(
                self._validate_infill_mask_file,
                mask_path,
                invert_alpha=(req.get("invert_mask_alpha") is True),
            )
            if not mask_ok:
                note = (
                    f"🚫 局部重绘蒙版无效：{mask_detail}"
                    "未发起生图（不会扣费），请提供包含白色重绘区域的有效蒙版图。"
                )
                self._note_generation(
                    workflow_kind,
                    resolved_prompt_format,
                    style,
                    explicit_size or "",
                    "",
                    False,
                    note,
                )
                return {
                    "handled": True,
                    "backend": "NAI 生图",
                    "image_path": "",
                    "note": note,
                    "reason": "empty_infill_mask",
                    "http_status": 400,
                    "retryable": False,
                    "actual_model": actual_model,
                    "prompt_format_used": resolved_prompt_format,
                    "curated_nsfw_warning": False,
                    "metadata": {
                        "actual_model": actual_model,
                        "prompt_format_used": resolved_prompt_format,
                        "curated_nsfw_warning": False,
                    },
                }

        if (
            is_openai_mode
            and (reference_mode_override == "img2img" or is_mask_edit)
            and reference_paths
        ):
            wh_match = _WH_SIZE_RE.match(explicit_size) if explicit_size else None
            if wh_match:
                req_w, req_h = int(wh_match.group(1)), int(wh_match.group(2))
                size = self._coerce_edit_explicit_dimensions(
                    req_w, req_h
                ) or self._coerce_size("", openai_mode=is_openai_mode)
            elif explicit_size:
                size = self._coerce_size(explicit_size, openai_mode=True)
            else:
                matched_size = await asyncio.to_thread(
                    self._resolve_edit_source_size, reference_paths[0]
                )
                size = matched_size or self._coerce_size("", openai_mode=is_openai_mode)
        else:
            size = self._coerce_size(explicit_size, openai_mode=is_openai_mode)

        # 把背景信息与需求合并成最终提示词。nai tag 模式按标签规则归一化；
        # 自然语言模式保留英文句子原样（新版 NAI 已支持英文自然语言直接
        # 生图）。单次请求显式指定 NAI / Danbooru 标签格式时跳过全局 LLM
        # 转译以忠实保留原始标签；未指定或指定自然语言时仍沿用全局转译配置。
        background, section_negative = self._collect_prompt_sections(
            req.get("prompt_sections")
        )
        prepared_prompt = self._compose_companion_prompt(
            raw_prompt,
            background,
            prompt_format=resolved_prompt_format,
        )
        if not prepared_prompt:
            return {
                "handled": True,
                "backend": "NAI 生图",
                "image_path": "",
                "note": "提示词为空，未发起生图。",
                "reason": "empty_prompt",
                "http_status": 400,
                "retryable": False,
                "actual_model": actual_model,
                "prompt_format_used": resolved_prompt_format,
                "curated_nsfw_warning": False,
                "metadata": {
                    "actual_model": actual_model,
                    "prompt_format_used": resolved_prompt_format,
                    "curated_nsfw_warning": False,
                },
            }

        resolved_negative, effective_negative, effective_negative_mode = (
            resolve_companion_negative(
                req,
                section_negative=section_negative,
                plugin_negative=str(getattr(plugin, "negative", "") or ""),
            )
        )

        seed_override = self._coerce_seed(req.get("seed"))
        characters_override = self._coerce_characters(
            req.get("characters"), model=actual_model
        )

        curated_nsfw_warning = bool(
            is_curated_model(actual_model)
            and has_nsfw_explicit_tags(
                prepared_prompt,
                *(caption for caption, _, _ in characters_override),
            )
        )

        # V5 × Vibe 参考模式预检：在调用提示词预处理或上游计费接口前拦截并给出清晰中文指引。
        if is_openai_mode and reference_paths and not is_mask_edit:
            effective_ref_mode = (
                reference_mode_override
                or str(getattr(plugin, "openai_reference_mode", "vibe") or "vibe")
            ).strip().casefold()
            if effective_ref_mode == "vibe" and self._is_v5_model(actual_model):
                note = (
                    f"🚫 NAI V5 模型（{actual_model}）暂不支持 Vibe 参考模式，"
                    "未发起生图（不会扣费）。请在 NAI 生图设置中将「参考图使用模式」"
                    "切换为「精准参考（director）」或「img2img」，"
                    "或改用 NAI V4.5 模型。"
                )
                self._note_generation(
                    workflow_kind, resolved_prompt_format, style, size, "", False, note
                )
                return {
                    "handled": True,
                    "backend": "NAI 生图",
                    "image_path": "",
                    "note": note,
                    "reason": "reference_model_unsupported_v5_vibe",
                    "http_status": 400,
                    "retryable": False,
                    "actual_model": actual_model,
                    "prompt_format_used": resolved_prompt_format,
                    "curated_nsfw_warning": curated_nsfw_warning,
                    "metadata": {
                        "model": actual_model,
                        "actual_model": actual_model,
                        "prompt_format_used": resolved_prompt_format,
                        "curated_nsfw_warning": curated_nsfw_warning,
                        "reference_mode": "vibe",
                        "supported_reference_modes": ["director", "img2img"],
                    },
                }

        if curated_nsfw_warning:
            logger.info(
                f"{_LOG_TAG} 检测到 NSFW/Explicit 标签但当前生效模型为 Curated 变体 "
                f"({actual_model})，将在结果元数据返回 curated_nsfw_warning=True"
            )

        logger.info(
            f"{_LOG_TAG} 直连生图({resolved_prompt_format}) | kind={workflow_kind} "
            f"model={actual_model or 'default'} subject={subject_mode or 'default'} "
            f"preserve_style={effective_preserve_style} "
            f"allow_fallback={allow_fallback_references} neg_mode={effective_negative_mode} "
            f"curated_nsfw_warning={curated_nsfw_warning} "
            f"style={style} size={size} "
            f"background={len(background)} prompt='{prepared_prompt[:60]}...'"
        )

        # Companion owns its subject and clothing; render settings stay in NAI.
        subject_options: dict[str, Any] = (
            {"enable_template": False, "apply_outfit": False}
            if req.get("character_source") == "companion"
            else {}
        )
        if effective_preserve_style:
            # 跳过带作品/角色偏置的全局画风槽位或回退画师串。
            subject_options["custom_artists"] = ""
        if skip_global_translate:
            # 单次请求显式指定 NAI / Danbooru 标签格式时，跳过全局转译，
            # 忠实保留调用方提供的原始标签，确保 prompt_format_used="nai" 契约一致。
            subject_options["enable_translate"] = False

        try:
            if is_openai_mode:
                # OpenAI/官方 /ai/ 协议模式：纯 edit_source 改图自动走 img2img，
                # 带蒙版时走原生 infill，其余按插件「参考图使用模式」路由。
                if reference_paths:
                    logger.info(
                        f"{_LOG_TAG} 调用模式 OpenAI，携带 {len(reference_paths)} 张"
                        f"参考图 | kind={workflow_kind} "
                        f"ref_mode={'infill' if is_mask_edit else (reference_mode_override or getattr(plugin, 'openai_reference_mode', 'vibe'))} "
                        f"first={reference_paths[0][:160]} strength={strength}"
                    )
                openai_prompt, _, _ = await plugin._prepare_openai_prompt(
                    prepared_prompt, style, **subject_options
                )
                openai_kwargs: dict[str, Any] = {
                    "n": 1,
                    "reference_image_paths": reference_paths or None,
                    "strength": strength,
                    "negative": resolved_negative,
                    "source": "companion",
                    "workflow_kind": workflow_kind,
                }
                if reference_mode_override is not None:
                    openai_kwargs["reference_mode"] = reference_mode_override
                if not allow_fallback_references:
                    openai_kwargs["allow_fallback_references"] = False
                if requested_model:
                    openai_kwargs["model"] = requested_model
                    # 若插件全局配置了非 karras 调度器（例如 V4.5 默认 native），
                    # 但本次单次 model_override 切换到 V5，则仅对本次请求使用 karras，
                    # 避免 V5 协议校验报错，同时绝不修改插件全局配置。
                    if (
                        self._is_v5_model(requested_model)
                        and str(getattr(plugin, "noise_schedule", "") or "")
                        .strip()
                        .casefold()
                        != "karras"
                    ):
                        openai_kwargs["noise_schedule"] = "karras"
                if seed_override is not None:
                    openai_kwargs["seed"] = seed_override
                if characters_override:
                    if self._model_supports_multi_char(actual_model):
                        openai_kwargs["characters"] = characters_override
                    else:
                        logger.info(
                            f"{_LOG_TAG} 当前模型不支持多角色坐标，已忽略本次 characters 参数 | "
                            f"model={actual_model or 'unknown'}"
                        )
                if is_mask_edit:
                    openai_kwargs["mask_image_path"] = mask_path
                    if req.get("invert_mask_alpha") is True:
                        openai_kwargs["invert_mask_alpha"] = True
                images, reason = await plugin._openai_generate(
                    openai_prompt,
                    size,
                    **openai_kwargs,
                )
                img_bytes = images[0] if images else None
            else:
                # 传统 GET 模式：文生图（nai.sta1n.cn）
                direct_kwargs: dict[str, Any] = {
                    "negative": resolved_negative,
                    "source": "companion",
                    "workflow_kind": workflow_kind,
                    **subject_options,
                }
                if requested_model:
                    direct_kwargs["model"] = requested_model
                img_bytes, reason = await plugin._generate_one(
                    prepared_prompt,
                    style,
                    size,
                    **direct_kwargs,
                )
        except Exception as exc:
            logger.exception(
                f"{_LOG_TAG} 直连生图执行失败 | error_type={type(exc).__name__}"
            )
            return {
                "handled": True,
                "backend": "NAI 生图",
                "image_path": "",
                "note": "NAI 生图服务执行失败，请查看 AstrBot 日志。",
                "reason": "exception",
                "http_status": 0,
                "retryable": False,
                "actual_model": actual_model,
                "prompt_format_used": resolved_prompt_format,
                "curated_nsfw_warning": curated_nsfw_warning,
                "metadata": {
                    "actual_model": actual_model,
                    "prompt_format_used": resolved_prompt_format,
                    "curated_nsfw_warning": curated_nsfw_warning,
                },
            }

        if not img_bytes:
            err_reason, http_status, retryable = self._classify_generation_error(reason)
            note = _format_error(err_reason)
            self._note_generation(
                workflow_kind, resolved_prompt_format, style, size, "", False, note
            )
            return {
                "handled": True,
                "backend": "NAI 生图",
                "image_path": "",
                "note": note,
                "reason": err_reason,
                "http_status": http_status,
                "retryable": retryable,
                "actual_model": actual_model,
                "prompt_format_used": resolved_prompt_format,
                "curated_nsfw_warning": curated_nsfw_warning,
                "metadata": {
                    "actual_model": actual_model,
                    "prompt_format_used": resolved_prompt_format,
                    "curated_nsfw_warning": curated_nsfw_warning,
                },
            }

        try:
            image_path = await self._save_companion_image(img_bytes)
        except Exception as exc:
            logger.warning(f"{_LOG_TAG} 直连生图写盘失败: {type(exc).__name__}: {exc}")
            return {
                "handled": True,
                "backend": "NAI 生图",
                "image_path": "",
                "note": "图片已生成但保存失败，请检查插件数据目录权限。",
                "reason": "save_failed",
                "http_status": 0,
                "retryable": False,
                "actual_model": actual_model,
                "prompt_format_used": resolved_prompt_format,
                "curated_nsfw_warning": curated_nsfw_warning,
                "metadata": {
                    "actual_model": actual_model,
                    "prompt_format_used": resolved_prompt_format,
                    "curated_nsfw_warning": curated_nsfw_warning,
                },
            }

        metadata = self._build_result_metadata(
            workflow_kind=workflow_kind,
            session_key=session_key,
            prompt=prepared_prompt,
            prompt_format=resolved_prompt_format,
            style=style,
            size=size,
            image_path=str(image_path),
            reference_path=reference_paths[0] if reference_paths else "",
            effective_negative=effective_negative,
            negative_mode=effective_negative_mode,
            actual_model=actual_model,
            curated_nsfw_warning=curated_nsfw_warning,
        )
        note = "生成完成"
        self._note_generation(
            workflow_kind,
            resolved_prompt_format,
            style,
            size,
            str(image_path),
            True,
            note,
        )
        return {
            "handled": True,
            "backend": "NAI 生图",
            "image_path": str(image_path),
            "note": note,
            "actual_model": actual_model,
            "prompt_format_used": resolved_prompt_format,
            "curated_nsfw_warning": curated_nsfw_warning,
            "metadata": metadata,
        }

    async def test_endpoint(
        self, owner: Any, endpoint: dict[str, Any], prompt: str
    ) -> dict[str, Any]:
        """跑一次真实上游生图作为端点诊断，返回 ``{ok, image_path, message}``。

        NAI 上游地址固定，``endpoint`` 中的 ``style`` / ``size`` 会被用于本次
        测试，其余字段忽略。
        """
        plugin = self._plugin
        if not bool(getattr(plugin, "enable_companion_link", True)):
            return {"ok": False, "message": "NAI 直连未启用"}
        text = str(prompt or "").strip()
        if not text:
            return {"ok": False, "message": "测试提示词为空"}
        endpoint_dict = endpoint if isinstance(endpoint, dict) else {}
        style = self._coerce_style(endpoint_dict.get("style"))
        is_openai_mode = getattr(plugin, "call_mode", "direct") == "openai"
        size = self._coerce_size(
            _first_text(endpoint_dict.get("size"), endpoint_dict.get("ratio")),
            openai_mode=is_openai_mode,
        )
        try:
            if is_openai_mode:
                openai_prompt, _, _ = await plugin._prepare_openai_prompt(
                    normalize_prompt(text), style
                )
                images, reason = await plugin._openai_generate(
                    openai_prompt,
                    size,
                    n=1,
                    source="companion",
                    workflow_kind="endpoint_test",
                )
                img_bytes = images[0] if images else None
            else:
                img_bytes, reason = await plugin._generate_one(
                    normalize_prompt(text),
                    style,
                    size,
                    source="companion",
                    workflow_kind="endpoint_test",
                )
        except Exception as exc:
            logger.warning(f"{_LOG_TAG} 端点测试生图异常: {type(exc).__name__}: {exc}")
            return {"ok": False, "message": f"测试生图异常: {type(exc).__name__}"}
        if not img_bytes:
            return {"ok": False, "message": _format_error(reason)}
        image_path = await self._save_companion_image(img_bytes)
        return {"ok": True, "image_path": str(image_path), "message": "测试生图成功"}

    # ==== 内部工具 ====

    def _collect_prompt_sections(self, value: Any) -> tuple[list[str], str]:
        """把陪伴插件的背景信息拆成正向背景列表与负向要求串。

        兼容三种形态：结构化分节列表（每个元素带 positive/negative 字段的
        对象或字典）、``{名称: 文本}`` 平铺字典、以及纯字符串。``source``
        或 ``name`` 为 ``user_request`` 的分节是需求本身（已由 prompt_text
        承担），跳过以免重复。
        """
        positives: list[str] = []
        negatives: list[str] = []

        def take(section: Any) -> None:
            if isinstance(section, str):
                text = section.strip()
                if text:
                    positives.append(text)
                return
            source = ""
            positive = ""
            negative = ""
            if isinstance(section, dict):
                if "positive" in section:
                    source = str(section.get("source") or section.get("name") or "")
                    positive = str(section.get("positive") or "").strip()
                    negative = str(section.get("negative") or "").strip()
                else:
                    for key, text in section.items():
                        text = str(text or "").strip()
                        if not text:
                            continue
                        if key == "negative":
                            negatives.append(text)
                        else:
                            positives.append(text)
                    return
            elif section is not None:
                source = str(
                    getattr(section, "source", "") or getattr(section, "name", "") or ""
                )
                positive = str(getattr(section, "positive", "") or "").strip()
                negative = str(getattr(section, "negative", "") or "").strip()
            if positive and source != "user_request":
                positives.append(positive)
            if negative:
                negatives.append(negative)

        if isinstance(value, (list, tuple)):
            for section in value:
                take(section)
        else:
            take(value)
        return positives, ", ".join(negatives)

    def _compose_companion_prompt(
        self,
        requirement: str,
        background: list[str],
        *,
        prompt_format: str,
    ) -> str:
        """把背景信息与需求合并为直接提交 NAI 的提示词。

        nai tag 模式按标签规则归一化（换行折成逗号）；自然语言模式保留英文
        句子结构，仅折叠空白，不做 LLM 转译。有背景时用 Background /
        Requirements 分段，帮助模型区分上下文与要求；没有背景时需求原样提交。
        """
        if prompt_format == _PROMPT_FORMAT_NAI:
            return normalize_prompt(
                ", ".join(
                    dict.fromkeys(text for text in (*background, requirement) if text)
                )
            )
        if background:
            parts = [
                "Background: " + ". ".join(text.rstrip(".") for text in background)
            ]
            if requirement:
                parts.append("Requirements: " + requirement.rstrip("."))
            return _WHITESPACE_RE.sub(" ", ". ".join(parts) + ".").strip()
        if requirement:
            return _WHITESPACE_RE.sub(" ", requirement).strip()
        return ""

    def _resolve_prompt_format(self, request: dict[str, Any]) -> str:
        """决定本次直连请求的提示词模式。

        请求里的 ``prompt_format`` 优先：含 ``nai`` 或 ``danbooru`` 视为标签模式，
        其余非空值（natural_language / traditional 等）视为自然语言模式；未传时
        使用插件配置的 ``companion_prompt_format``。
        """
        raw = _first_text(request.get("prompt_format")).casefold()
        if raw:
            if "nai" in raw or "danbooru" in raw:
                return _PROMPT_FORMAT_NAI
            return _PROMPT_FORMAT_NATURAL
        configured = str(
            getattr(self._plugin, "companion_prompt_format", "") or ""
        ).casefold()
        if "nai" in configured:
            return _PROMPT_FORMAT_NAI
        return _PROMPT_FORMAT_NATURAL

    @staticmethod
    def _resolve_reference_roles(request: dict[str, Any]) -> list[str]:
        """归一化陪伴请求中的参考图角色列表。"""
        raw = request.get("reference_roles")
        if isinstance(raw, str):
            raw = [raw]
        if not isinstance(raw, (list, tuple)):
            return []
        return [
            str(item or "").strip().casefold()
            for item in raw
            if str(item or "").strip()
        ]

    @staticmethod
    def _is_pure_edit_request(
        *,
        workflow_kind: str,
        reference_paths: list[str],
        reference_roles: list[str],
        subject_mode: str,
    ) -> bool:
        """判断本次请求是否为不带角色参考的纯原图编辑。"""
        if workflow_kind.casefold() != "edit" or not reference_paths:
            return False
        if reference_roles:
            return all(role == "edit_source" for role in reference_roles)
        return subject_mode == "edit_preserve"

    @staticmethod
    def _resolve_reference_mode_override(
        request: dict[str, Any], *, is_pure_edit: bool
    ) -> str | None:
        """决定是否需要覆盖全局参考图模式。"""
        explicit = _first_text(request.get("reference_mode")).casefold()
        if explicit in _VALID_REFERENCE_MODES:
            return explicit
        if is_pure_edit:
            return "img2img"
        return None

    @staticmethod
    def _resolve_allow_fallback_references(
        request: dict[str, Any], *, subject_mode: str, is_pure_edit: bool
    ) -> bool:
        """决定是否允许在未带参考图时注入精准参考兜底人物图。"""
        raw_allow = request.get("allow_fallback_references")
        if raw_allow is False:
            return False
        if subject_mode in _NON_CHARACTER_SUBJECT_MODES or is_pure_edit:
            return False
        return True

    @staticmethod
    def _resolve_preserve_source_style(
        request: dict[str, Any], *, subject_mode: str
    ) -> bool:
        """决定是否跳过带作品/角色偏置的画风槽位与回退画师串。

        显式 ``preserve_source_style`` 优先级最高：仅当显式为 ``True`` 时跳过
        用户配置的 NAI 画风/画师预设；显式为 ``False`` 时保留用户预设（即使处于
        ``edit_preserve`` 或请求含 ``apply_style_prefix=False``）。
        """
        raw_preserve = request.get("preserve_source_style")
        if raw_preserve is True:
            return True
        if raw_preserve is False:
            return False
        raw_apply_prefix = request.get("apply_style_prefix")
        if raw_apply_prefix is False:
            return True
        if raw_apply_prefix is True:
            return False
        return subject_mode == "edit_preserve"

    @classmethod
    def _coerce_edit_explicit_dimensions(cls, width: int, height: int) -> str:
        """规范化纯改图请求显式传入的 WxH 像素尺寸。

        合法的 64 倍数且在 NovelAI 最大像素上限（3,145,728 px）内时原样保留；
        非 64 倍数或超限时按原比例映射到最接近的合法 64 倍数尺寸；非正值返回空串。
        """
        if width <= 0 or height <= 0:
            return ""
        if (
            width >= _EDIT_MIN_SIDE
            and height >= _EDIT_MIN_SIDE
            and max(width, height) <= _EDIT_MAX_SIDE
            and width % 64 == 0
            and height % 64 == 0
            and width * height <= _EDIT_MAX_VALID_PIXELS
        ):
            return f"{width}x{height}"
        return cls._match_edit_source_dimensions(width, height)

    @staticmethod
    def _match_edit_source_dimensions(width: int, height: int) -> str:
        """把原图宽高匹配为最接近且合法的 64 倍数 NAI 像素尺寸。

        优先保持原图比例并将总像素控制在标准计费上限（1024×1024）内；
        若原图本身已是合规的 64 倍数且不低于 512 边长，直接沿用原尺寸。
        """
        if width <= 0 or height <= 0:
            return ""
        if (
            width % 64 == 0
            and height % 64 == 0
            and min(width, height) >= _EDIT_EXACT_MIN_SIDE
            and max(width, height) <= _EDIT_MAX_SIDE
            and width * height <= _EDIT_STANDARD_MAX_AREA
        ):
            return f"{width}x{height}"
        ratio = width / height
        ideal_w = math.sqrt(_EDIT_STANDARD_MAX_AREA * ratio)
        ideal_h = math.sqrt(_EDIT_STANDARD_MAX_AREA / ratio)
        if max(ideal_w, ideal_h) > _EDIT_MAX_SIDE:
            shrink = _EDIT_MAX_SIDE / max(ideal_w, ideal_h)
            ideal_w *= shrink
            ideal_h *= shrink

        max_steps = _EDIT_MAX_SIDE // 64
        w_base = max(1, min(max_steps, int(ideal_w // 64)))
        h_base = max(1, min(max_steps, int(ideal_h // 64)))
        w_options = sorted(
            {max(1, min(max_steps, step)) * 64 for step in (w_base - 1, w_base, w_base + 1)}
        )
        h_options = sorted(
            {max(1, min(max_steps, step)) * 64 for step in (h_base - 1, h_base, h_base + 1)}
        )

        best: tuple[float, int, int, int] | None = None
        for cand_w in w_options:
            for cand_h in h_options:
                area = cand_w * cand_h
                if area > _EDIT_STANDARD_MAX_AREA:
                    continue
                err = abs((cand_w / cand_h) / ratio - 1.0)
                score = (err, -area, cand_w, cand_h)
                if best is None or score < best:
                    best = score
        if best is not None:
            return f"{best[2]}x{best[3]}"
        # 极端长宽比保底收缩到 64 倍数且不超过面积上限。
        fallback_w = max(_EDIT_MIN_SIDE, min(_EDIT_MAX_SIDE, w_base * 64))
        fallback_h = max(_EDIT_MIN_SIDE, min(_EDIT_MAX_SIDE, h_base * 64))
        while fallback_w * fallback_h > _EDIT_STANDARD_MAX_AREA and max(
            fallback_w, fallback_h
        ) > _EDIT_MIN_SIDE:
            if fallback_w >= fallback_h:
                fallback_w -= 64
            else:
                fallback_h -= 64
        return f"{fallback_w}x{fallback_h}"

    @classmethod
    def _resolve_edit_source_size(cls, image_path: str) -> str:
        """读取原图尺寸并计算最接近的 64 倍数改图分辨率；失败时返回空串。"""
        try:
            from PIL import Image

            path = Path(image_path)
            if not path.is_file():
                return ""
            with Image.open(path) as img:
                width, height = img.size
                try:
                    exif = img.getexif()
                    orientation = exif.get(_EXIF_ORIENTATION_TAG) if exif else None
                except Exception:
                    orientation = None
                if orientation in _EXIF_TRANSPOSE_ORIENTATIONS:
                    width, height = height, width
            return cls._match_edit_source_dimensions(width, height)
        except Exception:
            return ""

    @staticmethod
    def _is_readable_nonempty_file(path_str: str) -> bool:
        """检查路径是否为存在、可读且非空的普通文件。"""
        try:
            path = Path(path_str)
            if not path.is_file() or path.stat().st_size <= 0:
                return False
            with path.open("rb") as handle:
                return bool(handle.read(1))
        except OSError:
            return False

    @staticmethod
    def _validate_infill_mask_file(
        path_str: str, *, invert_alpha: bool = False
    ) -> tuple[bool, str]:
        """读取并校验局部重绘蒙版文件是否非空且包含可重绘区域。"""
        try:
            raw = Path(path_str).read_bytes()
        except OSError as exc:
            return False, f"无法读取蒙版图文件（{type(exc).__name__}）。"
        return validate_infill_mask_bytes(raw, invert_alpha=invert_alpha)

    @staticmethod
    def _classify_generation_error(reason: Any) -> tuple[str, int, bool]:
        """从生图失败 reason 提取结构化 (reason, http_status, retryable)。"""
        raw_reason = str(reason or "").strip() or "unknown"
        if raw_reason in {
            "mask_without_source_image",
            "empty_infill_mask",
            "missing_mask_image",
            "unsupported_mask_edit_mode",
        }:
            return raw_reason, 400, False
        match = _HTTP_STATUS_REASON_RE.search(raw_reason)
        http_status = int(match.group(1) or match.group(2)) if match else 0
        if any(marker in raw_reason for marker in _MAYBE_BILLED_MARKERS):
            retryable = False
        elif (
            raw_reason in _RETRYABLE_REASONS
            or raw_reason.startswith("http_5xx")
            or http_status in _RETRYABLE_HTTP_STATUSES
        ):
            retryable = True
        else:
            retryable = False
        return raw_reason, http_status, retryable

    def _resolve_reference_paths(self, request: dict[str, Any]) -> list[str]:
        """从陪伴请求中解析参考图路径列表。

        ``reference_image_paths`` 数组优先，兼容旧的单一 ``reference_image_path``
        字段；按请求顺序最多取 8 张（接口文档 §5.2 参考图上限）。
        """
        paths: list[str] = []
        raw_list = request.get("reference_image_paths")
        if isinstance(raw_list, (list, tuple)):
            paths.extend(
                str(item).strip() for item in raw_list if str(item or "").strip()
            )
        single = _first_text(request.get("reference_image_path"))
        if single:
            paths.insert(0, single)
        return paths[:8]

    @staticmethod
    def _coerce_strength(value: Any) -> float | None:
        """把陪伴请求里的重绘强度归一化到 (0,1]，无效返回 None。"""
        if value in (None, ""):
            return None
        try:
            strength = float(value)
        except (TypeError, ValueError):
            return None
        return strength if 0 < strength <= 1 else None

    @staticmethod
    def _coerce_seed(value: Any) -> int | None:
        """把陪伴请求里的随机种子归一化为非负整数；无效或负数返回 None。"""
        if value in (None, "") or isinstance(value, bool):
            return None
        try:
            seed = int(value)
        except (TypeError, ValueError):
            return None
        return seed if seed >= 0 else None

    @classmethod
    def _coerce_characters(
        cls,
        value: Any,
        *,
        model: Any = None,
        max_characters: int | None = None,
    ) -> list[tuple[str, float, float]]:
        """解析陪伴请求中的多角色坐标列表（V4/V4.5 最多 6 个、V5 最多 22 个，坐标钳位至 [0.0, 1.0]）。

        严格拒绝 ``bool`` 及 ``NaN`` / ``Inf`` 等非有限数值，防止脏坐标穿透到
        ``v4_prompt.caption.char_captions``。
        """
        if not isinstance(value, (list, tuple)):
            return []
        if max_characters is not None and not isinstance(max_characters, bool):
            try:
                parsed_limit = int(max_characters)
            except (TypeError, ValueError):
                parsed_limit = 0
            limit = (
                parsed_limit
                if parsed_limit > 0
                else cls._max_multi_characters(model)
            )
        else:
            limit = cls._max_multi_characters(model)
        entries: list[tuple[str, float, float]] = []
        for item in value:
            prompt_text = ""
            x_val: Any = 0.5
            y_val: Any = 0.5
            if isinstance(item, dict):
                raw_prompt = item.get("prompt")
                if not isinstance(raw_prompt, str) or not raw_prompt.strip():
                    raw_prompt = item.get("char_caption")
                if not isinstance(raw_prompt, str):
                    continue
                prompt_text = raw_prompt.strip()
                x_val = 0.5 if item.get("x") is None else item.get("x")
                y_val = 0.5 if item.get("y") is None else item.get("y")
            elif isinstance(item, (list, tuple)) and len(item) >= 3:
                if not isinstance(item[0], str):
                    continue
                prompt_text = item[0].strip()
                x_val = 0.5 if item[1] is None else item[1]
                y_val = 0.5 if item[2] is None else item[2]
            else:
                continue
            if not prompt_text:
                continue
            if isinstance(x_val, bool) or isinstance(y_val, bool):
                continue
            try:
                raw_x = float(x_val)
                raw_y = float(y_val)
            except (TypeError, ValueError):
                continue
            if not (math.isfinite(raw_x) and math.isfinite(raw_y)):
                continue
            fx = max(0.0, min(1.0, raw_x))
            fy = max(0.0, min(1.0, raw_y))
            entries.append((prompt_text, fx, fy))
            if len(entries) >= limit:
                break
        return entries

    def _coerce_style(self, value: Any) -> str:
        """把陪伴风格值归一化为 NAI 风格键，未命中回退插件默认风格。"""
        plugin = self._plugin
        text = str(value or "").strip()
        if not text:
            return plugin.image_style
        key = normalize_image_style(text)
        if key:
            return key
        return plugin.image_style

    def _coerce_size(self, value: str, *, openai_mode: bool = False) -> str:
        """把陪伴尺寸/比例值归一化为 NAI 尺寸键或 OpenAI 1MP 像素尺寸，未命中回退插件默认尺寸。"""
        plugin = self._plugin
        text = str(value or "").strip()
        if not text:
            return plugin.image_size
        key = normalize_image_size(text)
        if key:
            return key
        ratio_key = text.replace(" ", "").casefold()
        if openai_mode:
            openai_ratio = _COMPANION_OPENAI_RATIO_SIZES.get(ratio_key)
            if openai_ratio:
                return openai_ratio
        ratio = _COMPANION_RATIO_SIZES.get(ratio_key)
        if ratio:
            return ratio
        match = _WH_SIZE_RE.match(text)
        if match:
            width = int(match.group(1))
            height = int(match.group(2))
            if width > 0 and height > 0:
                if openai_mode:
                    exact = self._coerce_edit_explicit_dimensions(width, height)
                    if exact:
                        return exact
                base = (
                    "方图"
                    if abs(width - height) <= max(width, height) * 0.08
                    else ("竖图" if height > width else "横图")
                )
                # 数值尺寸只升到 2K，避免陪伴流程误触高成本档位。
                if min(width, height) >= 1920:
                    base = "2K" + base
                return base
        return plugin.image_size

    def _companion_image_dir(self) -> Path:
        """直连生图文件保存目录。"""
        return StarTools.get_data_dir("astrbot_plugin_nai_image") / "companion_images"

    async def _save_companion_image(self, img_bytes: bytes) -> Path:
        """把生成结果写入直连目录（临时文件 + 原子替换）。"""
        image_dir = self._companion_image_dir()
        await asyncio.to_thread(image_dir.mkdir, parents=True, exist_ok=True)
        extension = self._plugin._image_history_extension(img_bytes)
        image_path = image_dir / f"nai_{time.time_ns()}{extension}"
        temp_path = image_dir / f".{image_path.name}.tmp"
        try:
            await asyncio.to_thread(temp_path.write_bytes, img_bytes)
            await asyncio.to_thread(temp_path.replace, image_path)
        finally:
            try:
                temp_path.unlink(missing_ok=True)
            except OSError:
                pass
        logger.info(
            f"{_LOG_TAG} 直连生图已保存 | path={image_path} bytes={len(img_bytes)}"
        )
        return image_path

    def _build_result_metadata(
        self,
        *,
        workflow_kind: str,
        session_key: str,
        prompt: str,
        prompt_format: str,
        style: str,
        size: str,
        image_path: str,
        reference_path: str = "",
        effective_negative: str = "",
        negative_mode: str = "replace",
        actual_model: str = "",
        curated_nsfw_warning: bool = False,
    ) -> dict[str, Any]:
        """构造陪伴侧可读的结果元数据（与 image_companion 常用字段对齐）。"""
        return {
            "schema_version": 1,
            "source": "companion",
            "session": session_key,
            "kind": workflow_kind,
            "prompt": prompt[:900],
            "effective_negative": str(effective_negative or "")[:2000],
            "negative_mode": negative_mode,
            "prompt_format": prompt_format,
            "prompt_format_used": prompt_format,
            "model": actual_model,
            "actual_model": actual_model,
            "curated_nsfw_warning": bool(curated_nsfw_warning),
            "style": style,
            "size": size,
            "path": image_path,
            "ts": time.time(),
            "trace": f"nai-{time.time_ns():x}"[:40],
            "generation_completed": True,
            "reference_used": bool(reference_path),
            "reference_path": reference_path[:1000] if reference_path else "",
        }

    def _note_generation(
        self,
        workflow_kind: str,
        prompt_format: str,
        style: str,
        size: str,
        image_path: str,
        success: bool,
        note: str,
    ) -> None:
        """更新直连生图计数与最近一次生图快照。"""
        self.generation_count += 1
        self.last_generation = {
            "workflow_kind": workflow_kind,
            "prompt_format": prompt_format,
            "style": style,
            "size": size,
            "success": bool(success),
            "image_path": image_path,
            "note": note[:500],
            "ts": time.time(),
        }
