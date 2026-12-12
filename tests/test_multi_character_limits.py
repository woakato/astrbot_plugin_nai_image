"""Tests for model-aware multi-character limits and LLM tool `characters` support."""

from __future__ import annotations

import asyncio
import base64
import io
import json
from unittest.mock import AsyncMock

import pytest
from PIL import Image

from astrbot.api.message_components import Image as Img
from command_args import (
    MAX_CHARACTERS_V4,
    MAX_CHARACTERS_V5,
    ImageCommandArgumentError,
    max_characters_for_model,
    parse_image_command,
)
from main import NAIGenerateImagePlugin


class _FakeEvent:
    def __init__(self, message_str: str = ""):
        self.message_str = message_str
        self.extras: dict = {}
        self.sent_messages: list = []

    def get_extra(self, key, default=None):
        return self.extras.get(key, default)

    def set_extra(self, key, value):
        self.extras[key] = value

    async def send(self, message):
        self.sent_messages.append(message)

    def plain_result(self, text):
        return ("plain", text)

    def chain_result(self, chain):
        return ("chain", chain)

    def get_sender_id(self):
        return "tester"


class _FakeWebRequest:
    def __init__(self, body):
        self.body = body

    async def json(self, default=None):
        return self.body


async def _collect(gen):
    return [item async for item in gen]


def _tiny_png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), (20, 208, 208)).save(buf, format="PNG")
    return buf.getvalue()


def _make_tool_plugin(*, call_mode: str = "openai", model: str = "nai-diffusion-5-full"):
    plugin = object.__new__(NAIGenerateImagePlugin)
    plugin.call_mode = call_mode
    plugin.enable_llm_tool = True
    plugin.enable_tool_style = True
    plugin.enable_character_blocks = True
    plugin.enable_artist_slots = False
    plugin.enable_grimoire = False
    plugin.image_gen_key = "test-token"
    plugin.image_style = "vertical"
    plugin.image_size = "竖图"
    plugin.model = model
    plugin.openai_api_base_url = "https://openai.example"
    plugin.openai_api_key = "sk-test"
    plugin.openai_api_model = model
    plugin.custom_artists = ""
    plugin.translate_mode = "关闭"
    plugin.enable_translate = False
    plugin.enable_template = False
    plugin.character_preset = ""
    plugin.default_outfit = ""
    plugin._generate_one = AsyncMock(return_value=(b"img", "ok"))
    plugin._openai_generate = AsyncMock(return_value=([b"img"], "ok"))
    return plugin


@pytest.mark.parametrize(
    ("model", "expected"),
    [
        (None, MAX_CHARACTERS_V4),
        ("", MAX_CHARACTERS_V4),
        ("nai-diffusion-4-full", MAX_CHARACTERS_V4),
        ("nai-diffusion-4-5-full", MAX_CHARACTERS_V4),
        ("nai-diffusion-4-5-curated", MAX_CHARACTERS_V4),
        ("nai45", MAX_CHARACTERS_V4),
        ("nai-diffusion-50-full", MAX_CHARACTERS_V4),
        ("nai-diffusion-5-full", MAX_CHARACTERS_V5),
        ("nai-diffusion-5-curated", MAX_CHARACTERS_V5),
        ("NAI-DIFFUSION-5-FULL", MAX_CHARACTERS_V5),
        ("nai5", MAX_CHARACTERS_V5),
        ("nai5-curated", MAX_CHARACTERS_V5),
        ("v5", MAX_CHARACTERS_V5),
        ("5", MAX_CHARACTERS_V5),
    ],
)
def test_max_characters_for_model_distinguishes_v4_and_v5(model, expected):
    assert max_characters_for_model(model) == expected


def test_command_parser_allows_up_to_22_characters_on_v5_and_6_on_v4():
    seven_chars = " ".join(f"--char=c{i}|0.5|0.5" for i in range(7))
    parsed_v5_flag = parse_image_command(
        f"group {seven_chars} --model=nai-diffusion-5-full",
        default_style="vertical",
    )
    assert len(parsed_v5_flag.characters) == 7

    twenty_two_chars = " ".join(f"--char=c{i}|0.5|0.5" for i in range(22))
    parsed_v5_default = parse_image_command(
        f"crowd {twenty_two_chars}",
        default_style="vertical",
        default_model="nai-diffusion-5-full",
    )
    assert len(parsed_v5_default.characters) == 22

    twenty_three_chars = " ".join(f"--char=c{i}|0.5|0.5" for i in range(23))
    with pytest.raises(ImageCommandArgumentError, match="最多指定 22 个"):
        parse_image_command(
            f"crowd {twenty_three_chars}",
            default_style="vertical",
            default_model="nai-diffusion-5-curated",
        )

    with pytest.raises(ImageCommandArgumentError, match="最多指定 6 个"):
        parse_image_command(
            f"group {seven_chars} --model=nai-diffusion-4-5-full",
            default_style="vertical",
            default_model="nai-diffusion-5-full",
        )


def test_refresh_llm_tool_schema_exposes_model_aware_characters_array():
    plugin = _make_tool_plugin(call_mode="openai", model="nai-diffusion-5-full")
    registered = {
        "prompt": {"type": "string", "description": "提示词"},
        "style": {"type": "string", "description": "画风"},
        "size_cn": {"type": "string", "description": "尺寸"},
        "characters": {"type": "array", "items": {"type": "object"}, "description": "多角色"},
        "char1_prompt": {"type": "string", "description": "旧角色1"},
        "char2_prompt": {"type": "string", "description": "旧角色2"},
    }

    class _FakeTool:
        def __init__(self):
            self.parameters = {"type": "object", "properties": dict(registered)}

    class _FakeManager:
        def __init__(self):
            self.tool = _FakeTool()

        def get_func(self, name):
            return self.tool if name == "NAI_Generate_Image" else None

    class _FakeContext:
        def __init__(self):
            self.manager = _FakeManager()

        def get_llm_tool_manager(self):
            return self.manager

    plugin.context = _FakeContext()
    tool = plugin.context.get_llm_tool_manager().tool

    # 关闭多角色块：隐藏新旧所有角色参数
    plugin.enable_character_blocks = False
    plugin._refresh_llm_tool_schema()
    props = tool.parameters["properties"]
    assert "characters" not in props
    assert "char1_prompt" not in props
    assert "char2_prompt" not in props

    # 开启 + V5 官方协议：暴露带 x/y 的 characters 数组，隐藏旧 char1/char2
    plugin.enable_character_blocks = True
    plugin.openai_api_model = "nai-diffusion-5-full"
    plugin._refresh_llm_tool_schema()
    props = tool.parameters["properties"]
    assert "characters" in props
    assert "char1_prompt" not in props
    assert "char2_prompt" not in props
    assert props["characters"]["type"] == "array"
    assert "22" in props["characters"]["description"]
    assert set(props["characters"]["items"]["properties"]) == {"prompt", "x", "y"}

    # 切到 V4.5：提示上限收敛为 6
    plugin.openai_api_model = "nai-diffusion-4-5-full"
    plugin._refresh_llm_tool_schema()
    assert "最多支持 6 个角色" in tool.parameters["properties"]["characters"]["description"]

    # 切到直连模式：仅保留 prompt 字段
    plugin.call_mode = "direct"
    plugin._refresh_llm_tool_schema()
    assert set(tool.parameters["properties"]["characters"]["items"]["properties"]) == {"prompt"}


def test_llm_tool_characters_supports_three_plus_and_auto_centers_and_explicit_coords():
    plugin = _make_tool_plugin(call_mode="openai", model="nai-diffusion-5-full")
    event = _FakeEvent()

    results = asyncio.run(
        _collect(
            plugin.NAI_Generate_Image(
                event,
                "3girls, classroom",
                "",
                "1216x832",
                characters=[
                    {"prompt": "1girl, red hair", "x": 0.2, "y": 0.4},
                    {"char_caption": "1girl, blue hair", "center": {"x": 1.5, "y": -0.2}},
                    {"prompt": "1girl, green hair", "x": True, "y": float("nan")},
                ],
            )
        )
    )

    assert results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    chars = plugin._openai_generate.await_args.kwargs["characters"]
    assert chars == [
        ("1girl, red hair", 0.2, 0.4),
        ("1girl, blue hair", 1.0, 0.0),
        ("1girl, green hair", 0.83, 0.5),
    ]


def test_llm_tool_characters_accepts_json_string_and_plain_strings_and_expands_grimoire():
    plugin = _make_tool_plugin(call_mode="openai", model="nai-diffusion-5-full")
    plugin._expand_grimoire = lambda text: f"{text} => ok" if "法典" in text else text
    event = _FakeEvent()

    payload = json.dumps(
        ["【法典:女仆装】", {"prompt": "1boy, glasses", "center_x": 0.7, "center_y": 0.6}]
    )
    results = asyncio.run(
        _collect(plugin.NAI_Generate_Image(event, "2people", "", "1024x1024", characters=payload))
    )

    assert results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    assert plugin._openai_generate.await_args.kwargs["characters"] == [
        ("【法典:女仆装】 => ok", 0.25, 0.5),
        ("1boy, glasses", 0.7, 0.6),
    ]


def test_llm_tool_characters_enforces_v4_and_v5_limits_and_slot_override():
    # V4.5 默认模型截断至 6 个
    plugin_v4 = _make_tool_plugin(call_mode="openai", model="nai-diffusion-4-5-full")
    chars_8 = [{"prompt": f"char {i}"} for i in range(8)]
    asyncio.run(
        _collect(
            plugin_v4.NAI_Generate_Image(_FakeEvent(), "group", "", "1216x832", characters=chars_8)
        )
    )
    sent_v4 = plugin_v4._openai_generate.await_args.kwargs["characters"]
    assert len(sent_v4) == 6

    # 默认 V4.5 但命中 V5 画风槽位时，上限自动放开到 22
    plugin_slot = _make_tool_plugin(call_mode="openai", model="nai-diffusion-4-5-full")
    plugin_slot.enable_artist_slots = True
    plugin_slot._match_style_slot = lambda _name: {
        "id": 1,
        "name": "V5群像",
        "model": "nai-diffusion-5-full",
        "artists": "",
    }
    chars_25 = [{"prompt": f"char {i}"} for i in range(25)]
    asyncio.run(
        _collect(
            plugin_slot.NAI_Generate_Image(
                _FakeEvent(), "crowd", "V5群像", "1216x832", characters=chars_25
            )
        )
    )
    sent_v5 = plugin_slot._openai_generate.await_args.kwargs["characters"]
    assert len(sent_v5) == 22
    # >6 人时自动启用多行网格排布，不应全挤在 y=0.5 同一行
    assert len({y for _, _, y in sent_v5}) > 1
    assert all(0.0 <= x <= 1.0 and 0.0 <= y <= 1.0 for _, x, y in sent_v5)


def test_llm_tool_direct_mode_wraps_more_than_two_characters_and_keeps_legacy_fallback():
    plugin = _make_tool_plugin(call_mode="direct", model="nai-diffusion-4-5-full")
    asyncio.run(
        _collect(
            plugin.NAI_Generate_Image(
                _FakeEvent(),
                "3girls, park",
                "",
                "横图",
                characters=[
                    {"prompt": "girl A"},
                    {"prompt": "girl B"},
                    {"prompt": "girl C"},
                ],
            )
        )
    )
    prompt_arg = plugin._generate_one.await_args.args[0]
    assert "{人物 [girl A] 人物}" in prompt_arg
    assert "{人物 [girl B] 人物}" in prompt_arg
    assert "{人物 [girl C] 人物}" in prompt_arg

    # 禁用多角色块时忽略 characters
    plugin_disabled = _make_tool_plugin(call_mode="openai", model="nai-diffusion-5-full")
    plugin_disabled.enable_character_blocks = False
    asyncio.run(
        _collect(
            plugin_disabled.NAI_Generate_Image(
                _FakeEvent(),
                "solo",
                "",
                "832x1216",
                characters=[{"prompt": "ignored"}],
            )
        )
    )
    assert plugin_disabled._openai_generate.await_args.kwargs["characters"] is None


def test_openai_generate_caps_characters_by_model_and_skips_invalid_coords():
    class _FakeResp:
        status = 200
        headers = {"Content-Type": "application/json"}

        def __init__(self, body_bytes: bytes):
            self._body = body_bytes

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def read(self):
            return self._body

    class _FakeSession:
        def __init__(self, response_bytes: bytes):
            self.calls: list[dict] = []
            self._resp = response_bytes

        def post(self, url, **kwargs):
            self.calls.append({"url": url, "json": kwargs["json"]})
            return _FakeResp(self._resp)

    response_payload = json.dumps(
        {"images": [{"image": base64.b64encode(_tiny_png()).decode()}]}
    ).encode()

    def _make_openai_sender(model: str):
        p = object.__new__(NAIGenerateImagePlugin)
        p.call_mode = "openai"
        p.openai_active_channel = "primary"
        p.openai_enable_fallback = False
        p.openai_api_name = ""
        p.openai_primary_base_url = "https://api.almoons.xyz"
        p.openai_primary_key = "sk-test"
        p.openai_backup_name = ""
        p.openai_backup_base_url = ""
        p.openai_backup_key = ""
        p.openai_api_base_url = "https://api.almoons.xyz"
        p.openai_api_key = "sk-test"
        p.openai_api_model = model
        p.openai_reference_mode = "director"
        p.openai_director_caption = "character&style"
        p.openai_vibe_strength = 0.6
        p.openai_director_strength = 1.0
        p.openai_director_secondary_strength = 0.5
        p.openai_director_fallback_images = []
        p.openai_seed = -1
        p.request_timeout = 30
        p.steps = 24
        p.scale = 6.0
        p.sampler = "k_euler_ancestral"
        p.noise_schedule = "karras"
        p.negative = ""
        p.enable_artist_slots = False
        p._session = _FakeSession(response_payload)
        p._archive_generated_image = AsyncMock()
        p._record_usage_stat = AsyncMock()
        return p

    # V5 允许 22 个（输入 25 个合法 + 2 个非法坐标 -> 仅发送 22 个）
    chars_input = [
        ("bad_bool", True, 0.5),
        ("bad_nan", float("nan"), 0.5),
        *[(f"char_{i}", 0.5, 0.5) for i in range(25)],
    ]
    p_v5 = _make_openai_sender("nai-diffusion-5-full")
    imgs_v5, reason_v5 = asyncio.run(
        p_v5._openai_generate("crowd", "1024x1024", characters=chars_input)
    )
    assert imgs_v5 and reason_v5 == "ok"
    sent_v5_captions = p_v5._session.calls[0]["json"]["parameters"]["v4_prompt"]["caption"][
        "char_captions"
    ]
    assert len(sent_v5_captions) == 22
    assert sent_v5_captions[0]["char_caption"] == "char_0"

    # V4.5 截断到 6 个
    p_v4 = _make_openai_sender("nai-diffusion-4-5-full")
    imgs_v4, reason_v4 = asyncio.run(
        p_v4._openai_generate("group", "1024x1024", characters=chars_input)
    )
    assert imgs_v4 and reason_v4 == "ok"
    sent_v4_captions = p_v4._session.calls[0]["json"]["parameters"]["v4_prompt"]["caption"][
        "char_captions"
    ]
    assert len(sent_v4_captions) == 6


def test_panel_generate_openai_respects_v5_and_v4_character_limits(monkeypatch):
    plugin = _make_tool_plugin(call_mode="openai", model="nai-diffusion-5-full")
    plugin.openai_reference_mode = "director"
    plugin._openai_generate = AsyncMock(return_value=([_tiny_png()], "ok"))
    plugin._slot_by_id = lambda _sid: None
    plugin._slot_model = lambda: ""

    chars_8 = [{"prompt": f"char {i}", "x": 0.5, "y": 0.5} for i in range(8)]

    # V5 面板提交 8 个角色应全部透传
    monkeypatch.setattr(
        "main.web_request",
        _FakeWebRequest(
            {
                "nai_prompt": "group",
                "model": "nai-diffusion-5-full",
                "size": "1024x1024",
                "characters": chars_8,
            }
        ),
    )
    resp_v5 = asyncio.run(plugin._test_panel_generate_openai())
    assert resp_v5.status_code == 200
    assert len(plugin._openai_generate.await_args.kwargs["characters"]) == 8

    # V4.5 面板提交 8 个角色应截断为 6 个
    monkeypatch.setattr(
        "main.web_request",
        _FakeWebRequest(
            {
                "nai_prompt": "group",
                "model": "nai-diffusion-4-5-full",
                "size": "1024x1024",
                "characters": chars_8,
            }
        ),
    )
    resp_v4 = asyncio.run(plugin._test_panel_generate_openai())
    assert resp_v4.status_code == 200
    assert len(plugin._openai_generate.await_args.kwargs["characters"]) == 6

    # 非法 bool 坐标返回 400
    monkeypatch.setattr(
        "main.web_request",
        _FakeWebRequest(
            {
                "nai_prompt": "group",
                "model": "nai-diffusion-5-full",
                "size": "1024x1024",
                "characters": [{"prompt": "1girl", "x": True, "y": 0.5}],
            }
        ),
    )
    resp_bad = asyncio.run(plugin._test_panel_generate_openai())
    assert resp_bad.status_code == 400


def test_image_command_uses_active_openai_v5_model_for_char_limit():
    plugin = _make_tool_plugin(call_mode="openai", model="nai-diffusion-5-full")
    plugin.bot_reply_mode = "仅图片"
    plugin.image_count = 1
    plugin.steps = 24
    plugin.scale = 6
    plugin.cfg_value = 1.0
    plugin.sampler = "k_euler_ancestral"
    plugin.noise_schedule = "karras"
    plugin.negative = ""
    # 模拟直连 model 仍停留在 V4.5，而官方协议模型已设为 V5
    plugin.model = "nai-diffusion-4-5-full"
    plugin.openai_api_model = "nai-diffusion-5-full"

    eight_chars = " ".join(f'--char="char {i}|0.5|0.5"' for i in range(8))
    event = _FakeEvent(f"/image crowd {eight_chars}")
    results = asyncio.run(_collect(plugin.image(event)))

    assert len(results) == 1
    assert results[0][0] == "chain"
    assert isinstance(results[0][1][0], Img)
    kwargs = plugin._openai_generate.await_args.kwargs
    assert kwargs["model"] == "nai-diffusion-5-full"
    assert len(kwargs["characters"]) == 8
