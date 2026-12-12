"""Unit tests for opt-in thinking_mode ('inherit' default) and interrogate_max_tokens thinking guard."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

_REPO_ROOT = Path(__file__).resolve().parents[1]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from main import (
    DEFAULT_THINKING_MODE,
    NAIGenerateImagePlugin,
    _call_with_low_reasoning_effort,
    _resolve_interrogate_max_tokens,
    normalize_thinking_mode,
)


class _FakeInterrogateEvent:
    def __init__(self, image_url: str = "https://cdn.example.com/pic.png") -> None:
        self.message_str = f"反推 {image_url}"
        self.unified_msg_origin = "aiocqhttp:FriendMessage:10001"
        self.message_obj = SimpleNamespace(message=[], raw_message=None)
        self.bot = None

    def plain_result(self, text: str) -> str:
        return text


async def _collect(gen) -> list[str]:
    return [item async for item in gen]


def test_schema_registers_thinking_mode_inherit_and_removes_interrogate_4096_cap() -> None:
    schema = json.loads((_REPO_ROOT / "_conf_schema.json").read_text(encoding="utf-8"))
    tm = schema["thinking_mode"]
    assert tm["default"] == "inherit"
    assert tm["options"] == ["inherit", "low", "off"]

    imt = schema["interrogate_max_tokens"]
    assert imt["default"] == 700
    assert imt["min"] == 128
    assert "max" not in imt

    assert normalize_thinking_mode(None) == DEFAULT_THINKING_MODE == "inherit"
    assert normalize_thinking_mode("low") == "low"
    assert normalize_thinking_mode("off") == "off"
    assert normalize_thinking_mode("unknown") == "inherit"


def test_call_with_low_reasoning_effort_is_noop_by_default_and_opt_in_for_low_and_off() -> None:
    seen: list[dict] = []

    async def _fn(*, prompt: str, reasoning_effort: str | None = None) -> str:
        seen.append({"prompt": prompt, "reasoning_effort": reasoning_effort})
        return "ok"

    # Default inherit: pure passthrough (no reasoning_effort injected)
    asyncio.run(_call_with_low_reasoning_effort(_fn, prompt="p1"))
    assert seen[-1]["reasoning_effort"] is None

    # Opt-in low: passes reasoning_effort="low"
    asyncio.run(_call_with_low_reasoning_effort(_fn, thinking_mode="low", prompt="p2"))
    assert seen[-1]["reasoning_effort"] == "low"

    # Opt-in off: passes reasoning_effort="none"
    asyncio.run(_call_with_low_reasoning_effort(_fn, thinking_mode="off", prompt="p3"))
    assert seen[-1]["reasoning_effort"] == "none"

    # Legacy **kwargs wrapper rejecting reasoning_effort retries cleanly without it
    calls: list[dict] = []

    async def _legacy_wrapper(**kwargs) -> str:
        calls.append(dict(kwargs))
        if "reasoning_effort" in kwargs:
            raise TypeError("unexpected keyword argument 'reasoning_effort'")
        return "legacy_ok"

    out = asyncio.run(
        _call_with_low_reasoning_effort(_legacy_wrapper, thinking_mode="low", prompt="p4")
    )
    assert out == "legacy_ok"
    assert len(calls) == 2
    assert calls[0]["reasoning_effort"] == "low"
    assert "reasoning_effort" not in calls[1]


def test_resolve_interrogate_max_tokens_protects_thinking_models_and_honors_overrides() -> None:
    # 1. Thinking-capable models with default 700 -> omit max_tokens (return None)
    for model, cfg in (
        ("gemini-2.5-flash", {}),
        ("gemini-4-neon", {}),
        ("gpt-5", {}),
        ("qwen3-vl-32b", {}),
        ("glm-4.6v", {}),
        ("deepseek-v4", {}),
        ("mimo-v2-vl", {}),
        ("claude-sonnet-4-6", {"anth_thinking_config": {"type": "adaptive"}}),
        ("custom-vl", {"reasoning_effort": "high"}),
    ):
        prov = SimpleNamespace(model=model, provider_config=cfg)
        assert (
            _resolve_interrogate_max_tokens(prov, 700, thinking_mode="inherit") is None
        ), f"thinking model={model} must omit tiny 700 cap"

    # 2. Explicit user override > 4096 is honored (no 4096 hard clamp!)
    gem4 = SimpleNamespace(model="gemini-4-neon", maximum_output_tokens=65536, provider_config={})
    assert _resolve_interrogate_max_tokens(gem4, 8192, thinking_mode="inherit") == 8192

    # 3. Non-thinking model OR disable-able thinking model with thinking_mode='off' keeps 700
    gpt4o = SimpleNamespace(model="gpt-4o-mini", provider_config={})
    assert _resolve_interrogate_max_tokens(gpt4o, 700, thinking_mode="inherit") == 700

    qwen_vl = SimpleNamespace(model="qwen3-vl-32b", provider_config={})
    assert _resolve_interrogate_max_tokens(qwen_vl, 700, thinking_mode="off") == 700

    # 4. Non-disableable thinking model (gemini-4-neon) still omits tiny 700 even if thinking_mode='off'
    assert _resolve_interrogate_max_tokens(gem4, 700, thinking_mode="off") is None


def test_interrogate_command_end_to_end_omits_700_on_thinking_and_respects_thinking_mode() -> None:
    thinking_prov = SimpleNamespace(
        model="gemini-2.5-pro",
        provider_config={"model": "gemini-2.5-pro"},
        text_chat=AsyncMock(
            return_value=SimpleNamespace(completion_text="1girl, black hair, classroom")
        ),
    )
    plugin = object.__new__(NAIGenerateImagePlugin)
    plugin.interrogate_provider = "vision-prov"
    plugin.translate_provider = ""
    plugin.translate_mode = "关闭"
    plugin.thinking_mode = "inherit"
    plugin.interrogate_max_tokens = 700
    plugin.context = SimpleNamespace(
        get_provider_by_id=lambda _pid: thinking_prov,
        get_using_provider=lambda _umo: thinking_prov,
    )

    out = asyncio.run(_collect(plugin.interrogate(_FakeInterrogateEvent())))
    assert out == ["反推结果：\n1girl, black hair, classroom"]
    kwargs = thinking_prov.text_chat.await_args.kwargs
    assert "max_tokens" not in kwargs
    assert "reasoning_effort" not in kwargs

    # Non-thinking provider with explicit thinking_mode='low' receives both max_tokens=700 and reasoning_effort='low'
    fast_prov = SimpleNamespace(
        model="gpt-4o-mini",
        provider_config={"model": "gpt-4o-mini"},
        text_chat=AsyncMock(
            return_value=SimpleNamespace(completion_text="1girl, smile")
        ),
    )
    plugin.thinking_mode = "low"
    plugin.context = SimpleNamespace(
        get_provider_by_id=lambda _pid: fast_prov,
        get_using_provider=lambda _umo: fast_prov,
    )
    out2 = asyncio.run(_collect(plugin.interrogate(_FakeInterrogateEvent())))
    assert out2 == ["反推结果：\n1girl, smile"]
    kwargs2 = fast_prov.text_chat.await_args.kwargs
    assert kwargs2["max_tokens"] == 700
    assert kwargs2["reasoning_effort"] == "low"


def test_translate_prompt_inherits_thinking_by_default_and_passes_low_when_opted_in() -> None:
    recorded: list[dict] = []

    async def _llm_generate(**kwargs):
        recorded.append(dict(kwargs))
        return SimpleNamespace(completion_text="1girl, sunset, beach")

    plugin = object.__new__(NAIGenerateImagePlugin)
    plugin.translate_mode = "开启"
    plugin.enable_translate = True
    plugin.translate_provider = "tr-prov"
    plugin.thinking_mode = "inherit"
    plugin.enable_grimoire = False
    plugin.enable_outfit_cache = False
    plugin.default_outfit = ""
    plugin.outfit_cache_text = None
    plugin.outfit_cache_expires_at = None
    plugin.config = {"enable_grimoire": False}
    plugin.context = SimpleNamespace(
        llm_generate=_llm_generate,
        get_provider_by_id=lambda pid: SimpleNamespace(id=pid) if pid == "tr-prov" else None,
        get_using_provider=lambda _umo=None: SimpleNamespace(id="tr-prov"),
    )
    plugin._grimoire_enabled = lambda: False

    asyncio.run(plugin._translate_prompt("海边夕阳下的少女"))
    assert len(recorded) == 1
    assert "reasoning_effort" not in recorded[0]

    plugin.thinking_mode = "low"
    asyncio.run(plugin._translate_prompt("海边夕阳下的少女"))
    assert len(recorded) == 2
    assert recorded[1]["reasoning_effort"] == "low"
