"""Unit tests for low reasoning_effort passthrough & legacy fallback on internal LLM calls."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from astrbot.api.message_components import Image as Img
from astrbot.api.message_components import Plain

from main import (
    NAIGenerateImagePlugin,
    _call_with_low_reasoning_effort,
)


class _FakeInterrogateEvent:
    def __init__(self, image_url: str = "https://cdn.example.com/sample.png") -> None:
        self.message_str = "反推"
        self.unified_msg_origin = "aiocqhttp:FriendMessage:10001"
        self.message_obj = SimpleNamespace(
            message=[Plain("反推"), Img(file=image_url, url=image_url)],
            raw_message=None,
        )
        self.bot = None

    def plain_result(self, text: str) -> str:
        return text


def _make_interrogate_plugin(provider) -> NAIGenerateImagePlugin:
    plugin = object.__new__(NAIGenerateImagePlugin)
    plugin.interrogate_provider = "vision-prov"
    plugin.translate_provider = ""
    plugin.translate_mode = "关闭"
    plugin.interrogate_max_tokens = 256
    plugin.context = SimpleNamespace(
        get_provider_by_id=lambda _pid: provider,
        get_using_provider=lambda _umo=None: provider,
    )
    return plugin


def _make_translate_plugin(context) -> NAIGenerateImagePlugin:
    plugin = object.__new__(NAIGenerateImagePlugin)
    plugin.translate_mode = "开启"
    plugin.translate_provider = "trans-prov"
    plugin.interrogate_provider = ""
    plugin.enable_grimoire = False
    plugin.context = context
    plugin._grimoire_enabled = lambda: False  # type: ignore[method-assign]
    plugin._resolve_translate_provider_id = lambda: "trans-prov"  # type: ignore[method-assign]
    return plugin


async def _collect(gen) -> list[str]:
    return [item async for item in gen]


def test_interrogate_passes_low_reasoning_effort_when_supported():
    seen: list[dict] = []

    class _ModernProvider:
        async def text_chat(
            self,
            prompt=None,
            system_prompt=None,
            image_urls=None,
            max_tokens=None,
            reasoning_effort=None,
        ):
            seen.append(
                {
                    "prompt": prompt,
                    "system_prompt": system_prompt,
                    "image_urls": image_urls,
                    "max_tokens": max_tokens,
                    "reasoning_effort": reasoning_effort,
                }
            )
            return SimpleNamespace(completion_text="1girl, red ribbon")

    plugin = _make_interrogate_plugin(_ModernProvider())
    outputs = asyncio.run(_collect(plugin.interrogate(_FakeInterrogateEvent())))
    assert outputs == ["反推结果：\n1girl, red ribbon"]
    assert len(seen) == 1
    assert seen[0]["reasoning_effort"] == "low"
    assert seen[0]["image_urls"] == ["https://cdn.example.com/sample.png"]


def test_interrogate_passes_low_reasoning_effort_to_kwargs_provider():
    provider = SimpleNamespace(
        text_chat=AsyncMock(
            return_value=SimpleNamespace(completion_text="1girl, starry sky")
        )
    )
    plugin = _make_interrogate_plugin(provider)
    outputs = asyncio.run(_collect(plugin.interrogate(_FakeInterrogateEvent())))
    assert outputs == ["反推结果：\n1girl, starry sky"]
    provider.text_chat.assert_awaited_once()
    assert provider.text_chat.await_args.kwargs["reasoning_effort"] == "low"


def test_interrogate_falls_back_when_provider_signature_lacks_reasoning_effort():
    seen: list[dict] = []

    class _LegacyProvider:
        async def text_chat(
            self,
            prompt=None,
            system_prompt=None,
            image_urls=None,
            max_tokens=None,
        ):
            seen.append(
                {
                    "prompt": prompt,
                    "system_prompt": system_prompt,
                    "image_urls": image_urls,
                    "max_tokens": max_tokens,
                }
            )
            return SimpleNamespace(completion_text="1girl, legacy ok")

    plugin = _make_interrogate_plugin(_LegacyProvider())
    outputs = asyncio.run(_collect(plugin.interrogate(_FakeInterrogateEvent())))
    assert outputs == ["反推结果：\n1girl, legacy ok"]
    assert len(seen) == 1
    assert seen[0]["max_tokens"] == 256


def test_interrogate_retries_without_reasoning_effort_on_wrapper_type_error():
    calls: list[dict] = []

    class _StrictInnerProvider:
        async def _inner(
            self, *, prompt, system_prompt, image_urls, max_tokens
        ):
            return SimpleNamespace(completion_text="1girl, retried ok")

        async def text_chat(self, **kwargs):
            calls.append(dict(kwargs))
            return await self._inner(**kwargs)

    plugin = _make_interrogate_plugin(_StrictInnerProvider())
    outputs = asyncio.run(_collect(plugin.interrogate(_FakeInterrogateEvent())))
    assert outputs == ["反推结果：\n1girl, retried ok"]
    assert len(calls) == 2
    assert calls[0]["reasoning_effort"] == "low"
    assert "reasoning_effort" not in calls[1]


def test_translate_prompt_via_llm_generate_passes_low_reasoning_effort_and_falls_back():
    # 1. llm_generate supports **kwargs -> receives reasoning_effort="low"
    llm_generate = AsyncMock(
        return_value=SimpleNamespace(completion_text="1girl, white dress")
    )
    ctx = SimpleNamespace(llm_generate=llm_generate)
    plugin = _make_translate_plugin(ctx)

    result = asyncio.run(plugin._translate_prompt("穿白色连衣裙的女孩"))
    assert result == "1girl, white dress"
    llm_generate.assert_awaited_once()
    assert llm_generate.await_args.kwargs["reasoning_effort"] == "low"
    assert llm_generate.await_args.kwargs["temperature"] == 0.4

    # 2. llm_generate wraps strict callee raising TypeError for reasoning_effort -> retries once
    calls: list[dict] = []

    async def _strict_llm_generate(**kwargs):
        calls.append(dict(kwargs))
        if "reasoning_effort" in kwargs:
            raise TypeError(
                "text_chat() got an unexpected keyword argument 'reasoning_effort'"
            )
        return SimpleNamespace(completion_text="1girl, autumn leaves")

    ctx_strict = SimpleNamespace(llm_generate=_strict_llm_generate)
    plugin_strict = _make_translate_plugin(ctx_strict)
    result2 = asyncio.run(plugin_strict._translate_prompt("秋叶下的少女"))
    assert result2 == "1girl, autumn leaves"
    assert len(calls) == 2
    assert calls[0]["reasoning_effort"] == "low"
    assert "reasoning_effort" not in calls[1]
    assert calls[1]["temperature"] == 0.4


def test_translate_prompt_fallback_text_chat_supports_low_effort_and_legacy_providers():
    # 1. Provider supporting reasoning_effort via **kwargs
    modern_prov = SimpleNamespace(
        text_chat=AsyncMock(
            return_value=SimpleNamespace(completion_text="1boy, night city")
        )
    )
    plugin_modern = _make_translate_plugin(
        SimpleNamespace(get_provider_by_id=lambda _pid: modern_prov)
    )
    assert asyncio.run(plugin_modern._translate_prompt("夜晚城市的男孩")) == "1boy, night city"
    modern_prov.text_chat.assert_awaited_once()
    assert modern_prov.text_chat.await_args.kwargs["reasoning_effort"] == "low"

    # 2. Legacy provider without reasoning_effort still keeps system_prompt & temperature
    legacy_seen: list[dict] = []

    class _LegacyTranslateProv:
        async def text_chat(self, prompt=None, system_prompt=None, temperature=None):
            legacy_seen.append(
                {
                    "prompt": prompt,
                    "system_prompt": system_prompt,
                    "temperature": temperature,
                }
            )
            return SimpleNamespace(completion_text="1girl, sakura")

    plugin_legacy = _make_translate_plugin(
        SimpleNamespace(get_provider_by_id=lambda _pid: _LegacyTranslateProv())
    )
    assert asyncio.run(plugin_legacy._translate_prompt("樱花下的少女")) == "1girl, sakura"
    assert len(legacy_seen) == 1
    assert legacy_seen[0]["system_prompt"]
    assert legacy_seen[0]["temperature"] == 0.4

    # 3. Ultra-legacy provider accepting only prompt still works
    ultra_seen: list[str] = []

    class _UltraLegacyProv:
        async def text_chat(self, prompt=None):
            ultra_seen.append(prompt)
            return SimpleNamespace(completion_text="1girl, minimal")

    plugin_ultra = _make_translate_plugin(
        SimpleNamespace(get_provider_by_id=lambda _pid: _UltraLegacyProv())
    )
    assert asyncio.run(plugin_ultra._translate_prompt("极简少女")) == "1girl, minimal"
    assert len(ultra_seen) == 1


def test_helper_reraises_unrelated_type_error():
    async def _broken(**kwargs):
        raise TypeError("unrelated internal bug")

    with pytest.raises(TypeError, match="unrelated internal bug"):
        asyncio.run(_call_with_low_reasoning_effort(_broken, prompt="hello"))
