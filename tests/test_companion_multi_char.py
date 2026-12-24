"""Unit tests for NAI companion multi-character capability & coordinate coercion."""

from __future__ import annotations

import asyncio
import base64
import copy
import io
import json
import math
import sys
import types
from pathlib import Path

import pytest
from PIL import Image

_REPO_ROOT = Path(__file__).resolve().parents[1]
_REPO_PARENT = _REPO_ROOT.parent
for _entry in (str(_REPO_ROOT), str(_REPO_PARENT)):
    if _entry not in sys.path:
        sys.path.insert(0, _entry)
if (
    "astrbot_plugin_nai_image" not in sys.modules
    and _REPO_ROOT.name != "astrbot_plugin_nai_image"
):
    _pkg = types.ModuleType("astrbot_plugin_nai_image")
    _pkg.__path__ = [str(_REPO_ROOT)]
    _pkg.__file__ = str(_REPO_ROOT / "__init__.py")
    sys.modules["astrbot_plugin_nai_image"] = _pkg

from astrbot_plugin_nai_image.command_args import MAX_CHARACTERS_V4, MAX_CHARACTERS_V5
from astrbot_plugin_nai_image.companion_api import NAIImageCompanionExtensionAPI
from main import NAIGenerateImagePlugin


def _make_png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), "blue").save(buf, format="PNG")
    return buf.getvalue()


class _FakeResponse:
    def __init__(self, body: dict, *, status: int = 201) -> None:
        self.status = status
        self._raw = json.dumps(body).encode("utf-8")

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def text(self) -> str:
        return self._raw.decode("utf-8")

    async def read(self) -> bytes:
        return self._raw


class _FakeSession:
    closed = False

    def __init__(self) -> None:
        self.calls: list[dict] = []

    def post(self, endpoint: str, *, json: dict, **kwargs):
        self.calls.append({"endpoint": endpoint, "body": copy.deepcopy(json)})
        return _FakeResponse(
            {"images": [{"image": base64.b64encode(_make_png()).decode("ascii")}]},
            status=201,
        )


def _make_plugin(
    *,
    call_mode: str = "openai",
    openai_api_model: str = "nai-diffusion-5-full",
    direct_model: str = "nai-diffusion-4-5-full",
    slot_model: str = "",
    enable_companion_link: bool = True,
    has_key: bool = True,
    session_open: bool = True,
) -> NAIGenerateImagePlugin:
    plugin = object.__new__(NAIGenerateImagePlugin)
    plugin.call_mode = call_mode
    plugin.enable_companion_link = enable_companion_link
    plugin.companion_prompt_format = "nai tag模式"
    plugin.companion_image_retention_days = 30
    plugin.enable_proxy = False
    plugin.bypass_system_proxy = True
    plugin.proxy_runner = None
    plugin.proxy_port = 8765
    plugin.base_url = "https://nai.sta1n.cn"
    plugin.image_gen_key = "direct-token" if has_key else ""
    plugin.model = direct_model
    plugin.openai_api_model = openai_api_model
    plugin.openai_api_base_url = "https://api.example.test"
    plugin.openai_api_key = "openai-key" if has_key else ""
    plugin.openai_channels = (
        [
            {
                "name": "primary",
                "base_url": "https://api.example.test",
                "api_key": "openai-key" if has_key else "",
                "enabled": True,
            }
        ]
        if has_key
        else []
    )
    plugin.openai_reference_mode = "director"
    plugin.openai_vibe_strength = 0.6
    plugin.openai_director_strength = 1.0
    plugin.openai_director_secondary_strength = 0.0
    plugin.openai_director_fallback_images = []
    plugin.openai_seed = -1
    plugin.steps = 28
    plugin.scale = 5.0
    plugin.sampler = "k_euler_ancestral"
    plugin.noise_schedule = "karras"
    plugin.negative = ""
    plugin.request_timeout = 30
    plugin.image_style = "none"
    plugin.image_size = "竖图"
    plugin.enable_artist_slots = False
    plugin.artist_slots = []
    plugin.custom_artists = ""
    plugin.translate_mode = "关闭"
    plugin.enable_translate = False
    plugin._session = _FakeSession() if session_open else None
    plugin._slot_model = lambda: slot_model
    plugin._artist_slots_enabled = lambda: False
    plugin._active_artist_slot = lambda: None
    plugin._resolve_openai_channel_candidates = (
        lambda channel=None: (
            (
                [
                    {
                        "name": "primary",
                        "base_url": "https://api.example.test",
                        "api_key": "openai-key",
                        "has_key": True,
                    }
                ],
                "",
            )
            if has_key
            else ([], "openai_key_missing")
        )
    )
    return plugin


@pytest.mark.parametrize(
    ("model", "expected"),
    [
        ("nai-diffusion-4-full", True),
        ("nai-diffusion-4-curated", True),
        ("nai-diffusion-4-5-full", True),
        ("nai-diffusion-4-5-curated", True),
        ("nai-diffusion-5-full", True),
        ("nai-diffusion-5-curated", True),
        ("NAI-DIFFUSION-5-FULL", True),
        ("nai45", True),
        ("nai5-curated", True),
        ("v4.5", True),
        ("v5", True),
        ("nai-diffusion-3", False),
        ("nai-diffusion-furry-3", False),
        ("nai-diffusion-2", False),
        ("director-tools", False),
        ("nai-diffusion-40", False),
        ("", False),
        (None, False),
    ],
)
def test_model_supports_multi_char_matrix(model, expected):
    assert NAIImageCompanionExtensionAPI._model_supports_multi_char(model) is expected


def test_supports_multi_char_and_max_characters_in_status_snapshots():
    # OpenAI + V5 ready -> True, max_characters=22
    api = NAIImageCompanionExtensionAPI(
        _make_plugin(call_mode="openai", openai_api_model="nai-diffusion-5-full")
    )
    assert api.capability_status(None)["supports_multi_char"] is True
    assert api.capability_status(None)["max_characters"] == MAX_CHARACTERS_V5 == 22
    assert api.status()["supports_multi_char"] is True
    assert api.status()["max_characters"] == 22
    assert api.companion_v2_status()["supports_multi_char"] is True
    assert api.companion_v2_status()["max_characters"] == 22

    # OpenAI + V4.5 ready -> True, max_characters=6
    api_v45 = NAIImageCompanionExtensionAPI(
        _make_plugin(call_mode="openai", openai_api_model="nai-diffusion-4-5-curated")
    )
    assert api_v45.capability_status(None)["supports_multi_char"] is True
    assert api_v45.capability_status(None)["max_characters"] == MAX_CHARACTERS_V4 == 6
    assert api_v45.status()["supports_multi_char"] is True
    assert api_v45.status()["max_characters"] == 6
    assert api_v45.companion_v2_status()["max_characters"] == 6

    # OpenAI + V3 -> False, max_characters=0
    api_v3 = NAIImageCompanionExtensionAPI(
        _make_plugin(call_mode="openai", openai_api_model="nai-diffusion-3")
    )
    assert api_v3.capability_status(None)["supports_multi_char"] is False
    assert api_v3.capability_status(None)["max_characters"] == 0
    assert api_v3.status()["supports_multi_char"] is False
    assert api_v3.status()["max_characters"] == 0

    # OpenAI + slot_model overrides V5 down to V3 -> False, max_characters=0
    api_slot_v3 = NAIImageCompanionExtensionAPI(
        _make_plugin(
            call_mode="openai",
            openai_api_model="nai-diffusion-5-full",
            slot_model="nai-diffusion-3",
        )
    )
    assert api_slot_v3.capability_status(None)["supports_multi_char"] is False
    assert api_slot_v3.capability_status(None)["max_characters"] == 0

    # OpenAI + slot_model overrides V5 down to V4.5 -> True, max_characters=6
    api_slot_v45 = NAIImageCompanionExtensionAPI(
        _make_plugin(
            call_mode="openai",
            openai_api_model="nai-diffusion-5-full",
            slot_model="nai-diffusion-4-5-full",
        )
    )
    assert api_slot_v45.capability_status(None)["supports_multi_char"] is True
    assert api_slot_v45.capability_status(None)["max_characters"] == 6

    # Direct mode even with V4.5 -> False, max_characters=0
    api_direct = NAIImageCompanionExtensionAPI(
        _make_plugin(call_mode="direct", direct_model="nai-diffusion-4-5-full")
    )
    assert api_direct.capability_status(None)["supports_multi_char"] is False
    assert api_direct.capability_status(None)["max_characters"] == 0
    assert api_direct.status()["supports_multi_char"] is False

    # Disabled companion link -> False, max_characters=0
    api_disabled = NAIImageCompanionExtensionAPI(
        _make_plugin(enable_companion_link=False)
    )
    assert api_disabled.capability_status(None)["supports_multi_char"] is False
    assert api_disabled.capability_status(None)["max_characters"] == 0

    # Missing session or credentials -> False, max_characters=0
    api_no_session = NAIImageCompanionExtensionAPI(_make_plugin(session_open=False))
    assert api_no_session.capability_status(None)["supports_multi_char"] is False
    assert api_no_session.capability_status(None)["max_characters"] == 0
    api_no_key = NAIImageCompanionExtensionAPI(_make_plugin(has_key=False))
    assert api_no_key.capability_status(None)["supports_multi_char"] is False
    assert api_no_key.capability_status(None)["max_characters"] == 0


def test_coerce_characters_clamps_limits_by_model_and_rejects_bad_values():
    coerce = NAIImageCompanionExtensionAPI._coerce_characters

    # Non-sequence inputs return empty list
    assert coerce(None) == []
    assert coerce("1girl") == []
    assert coerce({"prompt": "1girl"}) == []
    assert coerce(123) == []

    # Dict & tuple forms, default coordinates, out-of-range clamping, and char_caption alias
    result = coerce(
        [
            {"prompt": "  1girl, silver hair  ", "x": -0.35, "y": 1.42},
            {"char_caption": "1boy, dark suit", "x": None, "y": None},
            ("1girl, red ribbon", "0.25", 0.75),
            # Invalid entries that must be dropped safely
            {"prompt": "bool x", "x": True, "y": 0.5},
            {"prompt": "bool y", "x": 0.5, "y": False},
            {"prompt": "nan x", "x": float("nan"), "y": 0.5},
            {"prompt": "nan str", "x": "NaN", "y": 0.5},
            {"prompt": "inf x", "x": math.inf, "y": 0.5},
            {"prompt": "neg inf y", "x": 0.5, "y": -math.inf},
            {"prompt": "non-numeric", "x": "left", "y": 0.5},
            {"prompt": "   ", "x": 0.5, "y": 0.5},
            {"prompt": ["not-a-str"], "x": 0.5, "y": 0.5},
            ("tuple bool", True, 0.5),
            ("tuple nan", 0.5, float("nan")),
            ("short tuple", 0.5),
            "raw string",
        ]
    )
    assert result == [
        ("1girl, silver hair", 0.0, 1.0),
        ("1boy, dark suit", 0.5, 0.5),
        ("1girl, red ribbon", 0.25, 0.75),
    ]

    # Default / V4.5 caps at 6 valid characters; V5 allows up to 22 (aligned with #25)
    twenty_five = [
        {"prompt": f"char {i}", "x": (i % 10) / 10.0, "y": 0.5}
        for i in range(1, 26)
    ]
    capped_default = coerce(twenty_five)
    assert len(capped_default) == MAX_CHARACTERS_V4 == 6
    assert [c[0] for c in capped_default] == [f"char {i}" for i in range(1, 7)]

    capped_v45 = coerce(twenty_five, model="nai-diffusion-4-5-full")
    assert len(capped_v45) == 6

    capped_v5 = coerce(twenty_five, model="nai-diffusion-5-full")
    assert len(capped_v5) == MAX_CHARACTERS_V5 == 22
    assert [c[0] for c in capped_v5] == [f"char {i}" for i in range(1, 23)]

    # Alias forms also resolve to V5's 22-character limit
    assert len(coerce(twenty_five, model="nai5")) == 22
    assert len(coerce(twenty_five, model="v5")) == 22


def test_generate_for_companion_forwards_characters_with_model_gating_and_limits(tmp_path):
    plugin = _make_plugin(call_mode="openai", openai_api_model="nai-diffusion-5-full")
    captured: dict = {}

    async def _fake_prepare(prompt, style, **kwargs):
        return prompt, style, ""

    async def _fake_openai_generate(prompt, size, **kwargs):
        captured["prompt"] = prompt
        captured["size"] = size
        captured["kwargs"] = copy.deepcopy(kwargs)
        return [_make_png()], "ok"

    plugin._prepare_openai_prompt = _fake_prepare
    plugin._openai_generate = _fake_openai_generate

    api = NAIImageCompanionExtensionAPI(plugin)
    api._companion_image_dir = lambda: tmp_path

    res = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "2girls, sunset rooftop",
                "prompt_format": "nai",
                "characters": [
                    {"prompt": "1girl, blue dress", "x": -0.2, "y": 0.5},
                    {"prompt": "bad nan", "x": float("nan"), "y": 0.5},
                    {"prompt": "bad bool", "x": True, "y": 0.5},
                    {"prompt": "1girl, white coat", "x": 1.5, "y": 0.6},
                ],
            },
        )
    )
    assert res["handled"] is True
    assert res["image_path"]
    assert captured["kwargs"]["characters"] == [
        ("1girl, blue dress", 0.0, 0.5),
        ("1girl, white coat", 1.0, 0.6),
    ]

    # V5 allows > 6 characters (up to 22) without premature 6-char truncation
    captured.clear()
    many_chars = [
        {"prompt": f"1girl, outfit {i}", "x": (i % 10) / 10.0, "y": 0.5}
        for i in range(1, 25)
    ]
    res_v5_many = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "crowd, festival",
                "prompt_format": "nai",
                "characters": many_chars,
            },
        )
    )
    assert res_v5_many["handled"] is True
    assert len(captured["kwargs"]["characters"]) == 22

    # Per-request model_override to V4.5 caps characters at 6
    captured.clear()
    res_override_v45 = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "crowd, classroom",
                "prompt_format": "nai",
                "model_override": "nai-diffusion-4-5-full",
                "characters": many_chars[:10],
            },
        )
    )
    assert res_override_v45["handled"] is True
    assert len(captured["kwargs"]["characters"]) == 6

    # V3 model must NOT forward characters
    plugin_v3 = _make_plugin(call_mode="openai", openai_api_model="nai-diffusion-3")
    captured_v3: dict = {}

    async def _fake_openai_generate_v3(prompt, size, **kwargs):
        captured_v3["kwargs"] = copy.deepcopy(kwargs)
        return [_make_png()], "ok"

    plugin_v3._prepare_openai_prompt = _fake_prepare
    plugin_v3._openai_generate = _fake_openai_generate_v3

    api_v3 = NAIImageCompanionExtensionAPI(plugin_v3)
    api_v3._companion_image_dir = lambda: tmp_path
    res_v3 = asyncio.run(
        api_v3.generate_for_companion(
            None,
            {
                "prompt_text": "2girls, park",
                "prompt_format": "nai",
                "characters": [{"prompt": "1girl, red scarf", "x": 0.3, "y": 0.5}],
            },
        )
    )
    assert res_v3["handled"] is True
    assert "characters" not in captured_v3["kwargs"]

    # Per-request model_override must govern multi-char gating over default model:
    # 1) Default V5 overridden to V3 -> drops characters
    captured.clear()
    res_override_v3 = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "2girls, library",
                "prompt_format": "nai",
                "model_override": "nai-diffusion-3",
                "characters": [{"prompt": "1girl, glasses", "x": 0.4, "y": 0.5}],
            },
        )
    )
    assert res_override_v3["handled"] is True
    assert "characters" not in captured["kwargs"]

    # 2) Default V3 overridden to V5 -> forwards up to 22 characters
    captured_v3.clear()
    res_override_v5 = asyncio.run(
        api_v3.generate_for_companion(
            None,
            {
                "prompt_text": "crowd, library",
                "prompt_format": "nai",
                "model_override": "nai-diffusion-5-full",
                "characters": many_chars[:10],
            },
        )
    )
    assert res_override_v5["handled"] is True
    assert len(captured_v3["kwargs"]["characters"]) == 10
    assert api.companion_v2_status()["supports_multi_char"] is True
    assert api.companion_v2_status()["max_characters"] == 22
    assert api_v3.companion_v2_status()["supports_multi_char"] is False
    assert api_v3.companion_v2_status()["max_characters"] == 0
