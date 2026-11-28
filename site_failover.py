"""站点优先级的故障转移：站点表解析、排序与可切换性判定。

本模块只做纯函数计算，不发起网络请求、不依赖 AstrBot 运行时，便于离线测试。
接入方式由每个站点自己声明（``direct`` / ``openai``），其中：
- ``direct``：nai.sta1n.cn 直连（任务接口与 GET 直链）
- ``openai``：官方 /ai/ 协议中转或官方端点

故障转移有一条硬约束：只有「明确没有出图、也没有计费」的失败才允许换站。
请求超时、以及请求已被上游接受（2xx）之后的解析失败，都可能已经扣费，
一律不换站，避免一次需求被多次计费。
"""

from __future__ import annotations

import re
from typing import Any

# 匹配既有的 HTTP 失败原因写法：``http_4xx (HTTP 401)``、``http_500``。
_HTTP_REASON_RE = re.compile(r"^http_(4xx|5xx|\d{3})\b")

# v3.0 仅保留两种接入协议；旧配置里的 ``novelai`` 自动归一化为 ``openai``。
SITE_MODES = ("direct", "openai")
SITE_MODE_LABELS = {
    "direct": "nai.sta1n.cn",
    "openai": "NovelAI 官方协议",
}

SITE_NAME_MAX = 40


def normalize_mode(value: Any) -> str:
    """把站点接入方式归一到受支持的取值（兼容旧 ``novelai`` 写法）。"""

    mode = str(value or "").strip().casefold()
    if mode == "novelai":
        return "openai"
    return mode if mode in SITE_MODES else ""


def normalize_site_name(value: Any, *, fallback: str = "") -> str:
    """清理站点显示名，避免空名与超长名进入日志和回复。"""

    name = str(value or "").strip()
    if not name:
        name = str(fallback or "").strip()
    return name[:SITE_NAME_MAX]


def normalize_base_url(value: Any) -> str:
    """清理站点地址：只接受 http(s)，去掉尾部斜杠。"""

    url = str(value or "").strip().rstrip("/")
    if not url:
        return ""
    lowered = url.casefold()
    if not (lowered.startswith("http://") or lowered.startswith("https://")):
        return ""
    return url


def normalize_site(item: Any, index: int) -> dict[str, Any] | None:
    """把一条站点记录规整成固定结构，无地址或无效协议的记录返回 None。"""

    if not isinstance(item, dict):
        return None
    mode = normalize_mode(item.get("mode"))
    url = normalize_base_url(item.get("base_url"))
    if not mode or not url:
        return None
    enabled_value = item.get("enabled", True)
    if isinstance(enabled_value, str):
        enabled = enabled_value.strip().casefold() not in ("false", "0", "")
    else:
        enabled = bool(enabled_value)
    try:
        priority = int(item.get("priority"))
    except (TypeError, ValueError):
        priority = index + 1
    return {
        "name": normalize_site_name(item.get("name"), fallback=f"站点 {index + 1}"),
        "mode": mode,
        "base_url": url,
        "api_key": str(item.get("api_key") or "").strip(),
        "enabled": enabled,
        "priority": priority,
        "order": index,
    }


def normalize_sites(raw: Any) -> list[dict[str, Any]]:
    """规整整张站点表，并按优先级升序排序（同优先级保持配置顺序）。"""

    if not isinstance(raw, list):
        return []
    sites: list[dict[str, Any]] = []
    for index, item in enumerate(raw):
        site = normalize_site(item, index)
        if site is not None:
            sites.append(site)
    sites.sort(key=lambda site: (site["priority"], site["order"]))
    for position, site in enumerate(sites, start=1):
        site["effective_order"] = position
    return sites


def enabled_sites(raw: Any, *, mode: str | None = None) -> list[dict[str, Any]]:
    """取出已启用且字段完整的站点，按优先级排列；可选按接入模式过滤。"""

    sites = [site for site in normalize_sites(raw) if site["enabled"]]
    if mode is not None:
        normalized_mode = normalize_mode(mode)
        if normalized_mode:
            sites = [site for site in sites if site["mode"] == normalized_mode]
        else:
            return []
    return sites


def describe_site(site: dict[str, Any]) -> str:
    """生成用于日志和状态的站点描述，不包含密钥。"""

    mode = SITE_MODE_LABELS.get(site.get("mode", ""), site.get("mode", ""))
    return f"{site.get('name', '')}({mode}) {site.get('base_url', '')}"


# 明确不允许换站的原因：可能已经出图或已计费，或与站点无关。
_UNSWITCHABLE_REASONS = frozenset(
    {
        "timeout",
        "empty_response",
        "invalid_response",
        "no_session",
        "no_reference_image",
        "exception",
    }
)

# 明确可以换站的原因：请求确定没有被上游受理，或上游声明失败并退点。
_SWITCHABLE_REASONS = frozenset(
    {
        "connect_failed",
        "web_jobs_unavailable",
        "web_job_failed",
        "no_token",
        "openai_not_configured",
        "reference_model_unsupported",
        "director_ref_rejected",
    }
)


def _reason_code(reason: str) -> str:
    """从原因字符串里提取用于判定的稳定错误码。"""

    text = str(reason or "").strip()
    if not text:
        return ""
    http_match = _HTTP_REASON_RE.match(text)
    if http_match:
        status = http_match.group(1)
        if status in ("4xx", "5xx"):
            return "http_" + status
        return "http_" + str(int(status))
    return text.split(":", 1)[0].strip()


def _http_status(code: str) -> int | None:
    """从归一后的原因码里解析 HTTP 状态码。"""

    if not code.startswith("http_"):
        return None
    tail = code[len("http_") :].strip()
    if tail in ("4xx", "5xx"):
        return int(tail[0]) * 100
    if tail.isdigit():
        return int(tail)
    return None


def is_switchable(reason: str) -> bool:
    """判断某个失败原因是否允许换到下一个站点重试（黑名单优先）。"""

    code = _reason_code(reason)
    if not code:
        return False
    if code in _UNSWITCHABLE_REASONS:
        return False
    if code.startswith(("starbridge |", "novelai |")):
        return "API Key" in code or "站点地址" in code
    if code.startswith("reference_model_unsupported"):
        return True
    status = _http_status(code)
    if status is not None:
        return 400 <= status < 600
    return code in _SWITCHABLE_REASONS


def switch_decision(reason: str, remaining: int) -> tuple[bool, str]:
    """给出「是否换站」的结论及日志说明。"""

    if remaining <= 0:
        return False, "没有更多候选站点"
    if is_switchable(reason):
        return True, f"失败原因 {_reason_code(reason)} 可安全换站"
    return False, f"失败原因 {_reason_code(reason)} 可能已出图或已计费，不换站"


def build_site(
    name: str,
    mode: str,
    base_url: str,
    *,
    api_key: str = "",
    priority: int = 1,
    enabled: bool = True,
) -> dict[str, Any]:
    """构造一条站点记录，供单站点兼容路径与测试使用。"""

    return (
        normalize_site(
            {
                "name": name,
                "mode": mode,
                "base_url": base_url,
                "api_key": api_key,
                "priority": priority,
                "enabled": enabled,
            },
            0,
        )
        or {}
    )
