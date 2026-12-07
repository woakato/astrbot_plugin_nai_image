"""Unit tests for companion API model_override, UC/negative modes, prompt_format,
preserve_source_style, curated_nsfw_warning detection, diagnostic metadata,
and backward compatibility with legacy positional/kwarg callers.
"""

from __future__ import annotations

import asyncio
import copy
import inspect
import sys
import types
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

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

from astrbot_plugin_nai_image.companion_api import (
    NAIImageCompanionExtensionAPI,
    has_nsfw_explicit_tags,
    is_curated_model,
    resolve_companion_negative,
)
from test_companion_edit_and_errors import (
    FakeResponse,
    make_openai_plugin,
    make_png,
)


# ---------------------------------------------------------------------------
# 1. Signature & backward compatibility with old positional/kwarg callers
# ---------------------------------------------------------------------------
def test_generate_for_companion_signature_and_legacy_callers(tmp_path):
    plugin = make_openai_plugin(model="nai-diffusion-5-full", reference_mode="director")
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    sig = inspect.signature(api.generate_for_companion)
    for param_name in (
        "negative",
        "uc",
        "negative_mode",
        "prompt_format",
        "model_override",
        "preserve_source_style",
    ):
        assert param_name in sig.parameters
        assert sig.parameters[param_name].default is None

    # Legacy 2-arg positional call
    req_pos = {"prompt_text": "1girl, cafe window", "character_source": "companion"}
    req_pos_snapshot = copy.deepcopy(req_pos)
    res_pos = asyncio.run(api.generate_for_companion(None, req_pos))
    assert res_pos["handled"] is True
    assert res_pos["image_path"] == str(tmp_path / "out.png")
    assert res_pos["actual_model"] == "nai-diffusion-5-full"
    assert res_pos["prompt_format_used"] == "nai"
    assert res_pos["curated_nsfw_warning"] is False
    assert res_pos["metadata"]["actual_model"] == "nai-diffusion-5-full"
    assert res_pos["metadata"]["prompt_format_used"] == "nai"
    assert res_pos["metadata"]["curated_nsfw_warning"] is False
    assert req_pos == req_pos_snapshot

    # Legacy owner/request keyword call
    req_kw = {"prompt_text": "1girl, bookshop", "character_source": "companion"}
    res_kw = asyncio.run(api.generate_for_companion(owner=None, request=req_kw))
    assert res_kw["handled"] is True
    assert res_kw["actual_model"] == "nai-diffusion-5-full"

    # Disabled link retains exact legacy payload
    plugin.enable_companion_link = False
    disabled = asyncio.run(api.generate_for_companion(None, {"prompt_text": "x"}))
    assert disabled == {"handled": False, "reason": "disabled"}


def test_generate_for_companion_never_mutates_caller_request_dict(tmp_path):
    plugin = make_openai_plugin(model="nai-diffusion-5-curated", reference_mode="director")
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    caller_req = {
        "prompt_text": "1girl, studio portrait",
        "negative": "from_dict_neg",
        "uc": "from_dict_uc",
        "prompt_format": "natural_language",
        "model": "nai-diffusion-4-5-curated",
        "preserve_source_style": True,
        "character_source": "companion",
    }
    before = copy.deepcopy(caller_req)

    res = asyncio.run(
        api.generate_for_companion(
            None,
            caller_req,
            uc="from_kwarg_uc",
            negative_mode="replace",
            prompt_format="nai",
            model_override="nai-diffusion-5-full",
            preserve_source_style=False,
        )
    )
    assert res["handled"] is True
    assert caller_req == before


# ---------------------------------------------------------------------------
# 2. negative & uc alias with merge / replace / default modes
# ---------------------------------------------------------------------------
def test_resolve_companion_negative_supports_uc_alias_and_default_mode():
    plugin_neg = "lowres, bad anatomy, bad hands"

    # uc alias in merge mode
    arg, eff, mode = resolve_companion_negative(
        {"uc": "Bad Hands, glasses, watermark", "negative_mode": "merge"},
        plugin_negative=plugin_neg,
    )
    assert mode == "merge"
    assert arg == eff == "lowres, bad anatomy, bad hands, glasses, watermark"

    # uc alias in replace mode
    arg, eff, mode = resolve_companion_negative(
        {"uc": "extra fingers, blurry", "negative_mode": "replace"},
        plugin_negative=plugin_neg,
    )
    assert mode == "replace"
    assert arg == eff == "extra fingers, blurry"

    # uc="" in replace mode clears plugin default
    arg, eff, mode = resolve_companion_negative(
        {"uc": "", "negative_mode": "replace"},
        plugin_negative=plugin_neg,
    )
    assert mode == "replace"
    assert arg == ""
    assert eff == ""

    # negative_mode="default" strictly preserves plugin default even if uc/section provided
    arg, eff, mode = resolve_companion_negative(
        {"uc": "ignored_tag", "negative_mode": "default"},
        section_negative="ignored_section",
        plugin_negative=plugin_neg,
    )
    assert mode == "default"
    assert arg is None
    assert eff == plugin_neg

    # negative_prompt dict alias also accepted when negative/uc omitted
    arg, eff, mode = resolve_companion_negative(
        {"negative_prompt": "blurry, text", "negative_mode": "merge"},
        plugin_negative=plugin_neg,
    )
    assert mode == "merge"
    assert arg == eff == "lowres, bad anatomy, bad hands, blurry, text"

    # Non-empty uc wins when negative is empty placeholder in request dict
    arg, eff, mode = resolve_companion_negative(
        {"negative": "", "uc": "watermark", "negative_mode": "replace"},
        plugin_negative=plugin_neg,
    )
    assert mode == "replace"
    assert arg == eff == "watermark"


def test_uc_and_negative_kwargs_merge_replace_default_end_to_end(tmp_path):
    plugin = make_openai_plugin(model="nai-diffusion-5-full", reference_mode="director")
    plugin.negative = "lowres, worst quality, bad hands"
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    # 1) uc kwarg + merge mode
    res_merge = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, balcony", "character_source": "companion"},
            uc="bad hands, glasses, 1.2::extra fingers::",
            negative_mode="merge",
        )
    )
    expected_merged = "lowres, worst quality, bad hands, glasses, 1.2::extra fingers::"
    assert res_merge["handled"] is True
    assert res_merge["metadata"]["negative_mode"] == "merge"
    assert res_merge["metadata"]["effective_negative"] == expected_merged
    params = plugin._session.calls[-1]["body"]["parameters"]
    assert params["negative_prompt"] == expected_merged
    assert params["v4_negative_prompt"]["caption"]["base_caption"] == expected_merged

    # 2) uc kwarg + replace mode
    res_replace = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, beach", "character_source": "companion"},
            uc="only_this_uc, blurry",
            negative_mode="replace",
        )
    )
    assert res_replace["metadata"]["negative_mode"] == "replace"
    assert res_replace["metadata"]["effective_negative"] == "only_this_uc, blurry"
    params = plugin._session.calls[-1]["body"]["parameters"]
    assert params["negative_prompt"] == "only_this_uc, blurry"
    assert params["v4_negative_prompt"]["caption"]["base_caption"] == "only_this_uc, blurry"

    # 3) uc="" + replace mode clears plugin negative
    res_clear = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, rooftop", "character_source": "companion"},
            uc="",
            negative_mode="replace",
        )
    )
    assert res_clear["metadata"]["negative_mode"] == "replace"
    assert res_clear["metadata"]["effective_negative"] == ""
    params = plugin._session.calls[-1]["body"]["parameters"]
    assert "negative_prompt" not in params
    assert params["v4_negative_prompt"]["caption"]["base_caption"] == ""

    # 4) negative_mode="default" keeps plugin.negative untouched
    res_default = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "1girl, library",
                "negative": "dict_ignored",
                "character_source": "companion",
            },
            uc="kwarg_ignored",
            negative_mode="default",
        )
    )
    assert res_default["metadata"]["negative_mode"] == "default"
    assert res_default["metadata"]["effective_negative"] == plugin.negative
    params = plugin._session.calls[-1]["body"]["parameters"]
    assert params["negative_prompt"] == plugin.negative
    assert params["v4_negative_prompt"]["caption"]["base_caption"] == plugin.negative

    # 5) kwarg negative takes precedence over kwarg uc and request dict negative
    res_prec = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "1girl, park",
                "negative": "from_dict",
                "character_source": "companion",
            },
            negative="canonical_negative",
            uc="alias_uc",
            negative_mode="replace",
        )
    )
    assert res_prec["metadata"]["effective_negative"] == "canonical_negative"

    # Global plugin.negative is never mutated
    assert plugin.negative == "lowres, worst quality, bad hands"


# ---------------------------------------------------------------------------
# 3. prompt_format override & raw Danbooru / NAI tag passthrough
# ---------------------------------------------------------------------------
def test_prompt_format_override_supports_raw_nai_tags_and_isolated_per_call(tmp_path):
    plugin = make_openai_plugin(
        model="nai-diffusion-5-full",
        reference_mode="director",
        custom_artists="",
    )
    plugin.companion_prompt_format = "自然语言模式（en）"
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    raw_tags = (
        "1girl, solo, rating:explicit, nsfw,\n"
        "1.2::silver hair, red ribbon::, -0.5::blurry::"
    )
    res_nai = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": raw_tags, "character_source": "companion"},
            prompt_format="nai",
        )
    )
    assert res_nai["handled"] is True
    assert res_nai["prompt_format_used"] == "nai"
    assert res_nai["metadata"]["prompt_format_used"] == "nai"
    assert res_nai["metadata"]["prompt_format"] == "nai"
    sent_nai = plugin._session.calls[-1]["body"]["input"]
    assert sent_nai == (
        "1girl, solo, rating:explicit, nsfw, "
        "1.2::silver hair, red ribbon::, -0.5::blurry::"
    )
    # Global prompt format setting must remain unchanged
    assert plugin.companion_prompt_format == "自然语言模式（en）"

    # Next call without prompt_format falls back to configured natural_language
    res_nl = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "A quiet autumn courtyard at dusk\nwarm lantern light",
                "character_source": "companion",
            },
        )
    )
    assert res_nl["prompt_format_used"] == "natural_language"
    assert (
        plugin._session.calls[-1]["body"]["input"]
        == "A quiet autumn courtyard at dusk warm lantern light"
    )

    # Reverse direction: global nai mode overridden per-call to natural_language
    plugin.companion_prompt_format = "nai tag模式"
    res_override_nl = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "Soft morning sunlight across a wooden desk\nopen notebook",
                "prompt_format": "nai",
                "character_source": "companion",
            },
            prompt_format="natural_language",
        )
    )
    assert res_override_nl["prompt_format_used"] == "natural_language"
    assert (
        plugin._session.calls[-1]["body"]["input"]
        == "Soft morning sunlight across a wooden desk open notebook"
    )
    assert plugin.companion_prompt_format == "nai tag模式"


def test_explicit_nai_or_danbooru_prompt_format_skips_global_translation(tmp_path):
    """When global translation is enabled, explicit prompt_format='nai'/'danbooru'
    must bypass LLM translation so raw tags reach upstream intact, while omitted or
    natural_language requests continue to honor global translation.
    """
    plugin = make_openai_plugin(
        model="nai-diffusion-5-full",
        reference_mode="director",
        custom_artists="",
    )
    plugin.companion_prompt_format = "自然语言模式（en）"
    plugin.translate_mode = "开启"
    plugin.enable_translate = True

    translate_spy = AsyncMock(return_value="translated_by_llm, rewritten_tag")
    plugin._translate_prompt = translate_spy

    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    # 1) Explicit prompt_format="nai" (kwarg) skips global translation completely
    raw_nai = "1girl, solo, 1.2::silver hair::, sailor collar, blue eyes"
    res_nai = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": raw_nai, "character_source": "companion"},
            prompt_format="nai",
        )
    )
    assert res_nai["handled"] is True
    assert res_nai["prompt_format_used"] == "nai"
    assert res_nai["metadata"]["prompt_format_used"] == "nai"
    translate_spy.assert_not_awaited()
    sent_nai = plugin._session.calls[-1]["body"]
    assert sent_nai["input"] == raw_nai
    assert sent_nai["parameters"]["v4_prompt"]["caption"]["base_caption"] == raw_nai

    # 2) Explicit prompt_format="danbooru" (in request dict) also resolves to "nai" and skips translation
    raw_danbooru = "1girl, long hair, pleated skirt, sunlit classroom"
    res_danbooru = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": raw_danbooru,
                "prompt_format": "danbooru",
                "character_source": "companion",
            },
        )
    )
    assert res_danbooru["handled"] is True
    assert res_danbooru["prompt_format_used"] == "nai"
    translate_spy.assert_not_awaited()
    assert plugin._session.calls[-1]["body"]["input"] == raw_danbooru

    # 3) Omitted prompt_format still honors global enable_translate / translate_mode
    res_default = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "A girl reading a book beside a sunny window",
                "character_source": "companion",
            },
        )
    )
    assert res_default["handled"] is True
    assert res_default["prompt_format_used"] == "natural_language"
    assert translate_spy.await_count == 1
    assert plugin._session.calls[-1]["body"]["input"] == "translated_by_llm, rewritten_tag"

    # 4) Explicit prompt_format="natural" also honors global translation
    res_natural = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "Warm autumn street at dusk",
                "character_source": "companion",
            },
            prompt_format="natural",
        )
    )
    assert res_natural["handled"] is True
    assert res_natural["prompt_format_used"] == "natural_language"
    assert translate_spy.await_count == 2
    assert plugin._session.calls[-1]["body"]["input"] == "translated_by_llm, rewritten_tag"

    # Global translation settings must remain untouched
    assert plugin.translate_mode == "开启"
    assert plugin.enable_translate is True


def test_explicit_nai_prompt_format_passes_enable_translate_false_in_direct_mode(
    tmp_path,
):
    plugin = make_openai_plugin()
    plugin.call_mode = "direct"
    plugin.image_gen_key = "direct-token"
    plugin.translate_mode = "开启"
    plugin.enable_translate = True
    seen_translate_flags: list[object] = []

    async def fake_generate_one(prompt, style, size, **kwargs):
        seen_translate_flags.append(kwargs.get("enable_translate"))
        return make_png(), "ok"

    plugin._generate_one = fake_generate_one
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "direct.png")

    res_nai = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, red scarf"},
            prompt_format="nai",
        )
    )
    assert res_nai["handled"] is True
    assert res_nai["prompt_format_used"] == "nai"
    assert seen_translate_flags[-1] is False

    res_default = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "a cozy winter cafe"},
        )
    )
    assert res_default["handled"] is True
    assert seen_translate_flags[-1] is None


# ---------------------------------------------------------------------------
# 4. model_override isolation (OpenAI mode, slots, Direct mode, V5/V4.5)
# ---------------------------------------------------------------------------
def test_model_override_isolation_in_openai_mode_with_active_slot(tmp_path, monkeypatch):
    plugin = make_openai_plugin(
        model="nai-diffusion-5-curated",
        reference_mode="director",
        enable_artist_slots=True,
    )
    slot_data = {
        "id": 1,
        "name": "主画风",
        "model": "nai-diffusion-5-curated",
        "artists": "artist:sample_artist",
    }
    monkeypatch.setattr(plugin, "_active_artist_slot", lambda: slot_data)
    monkeypatch.setattr(plugin, "_slot_model", lambda: slot_data["model"])
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    # 1) Override to nai-diffusion-5-full via kwarg
    res_v5 = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, starry sky", "character_source": "companion"},
            model_override="nai-diffusion-5-full",
        )
    )
    assert res_v5["handled"] is True
    assert res_v5["actual_model"] == "nai-diffusion-5-full"
    assert res_v5["metadata"]["actual_model"] == "nai-diffusion-5-full"
    assert plugin._session.calls[-1]["body"]["model"] == "nai-diffusion-5-full"

    # 2) Override to nai-diffusion-4-5-full via alias in request dict
    res_v45 = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "1girl, rainy street",
                "model_override": "nai45",
                "character_source": "companion",
            },
        )
    )
    assert res_v45["handled"] is True
    assert res_v45["actual_model"] == "nai-diffusion-4-5-full"
    assert plugin._session.calls[-1]["body"]["model"] == "nai-diffusion-4-5-full"

    # 3) Next call with no override reverts cleanly to plugin/slot default
    res_default = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, sunny garden", "character_source": "companion"},
        )
    )
    assert res_default["handled"] is True
    assert res_default["actual_model"] == "nai-diffusion-5-curated"
    assert plugin._session.calls[-1]["body"]["model"] == "nai-diffusion-5-curated"

    # Verify global config and slot were never mutated
    assert plugin.openai_api_model == "nai-diffusion-5-curated"
    assert plugin.model == "nai-diffusion-4-5-full"
    assert slot_data["model"] == "nai-diffusion-5-curated"


def test_model_override_v45_native_to_v5_coerces_karras_without_mutating_global(tmp_path):
    plugin = make_openai_plugin(
        model="nai-diffusion-4-5-full",
        reference_mode="director",
    )
    plugin.noise_schedule = "native"
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    res = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, moonlight", "character_source": "companion"},
            model_override="nai-diffusion-5-full",
        )
    )
    assert res["handled"] is True
    assert res["actual_model"] == "nai-diffusion-5-full"
    sent = plugin._session.calls[-1]["body"]
    assert sent["model"] == "nai-diffusion-5-full"
    assert sent["parameters"]["noise_schedule"] == "karras"
    # Global config stays native
    assert plugin.noise_schedule == "native"
    assert plugin.openai_api_model == "nai-diffusion-4-5-full"


def test_model_override_isolation_in_direct_mode(tmp_path):
    plugin = make_openai_plugin()
    plugin.call_mode = "direct"
    plugin.image_gen_key = "direct-token"
    plugin.model = "nai-diffusion-4-5-full"
    seen_models: list[str | None] = []

    async def fake_generate_one(prompt, style, size, **kwargs):
        seen_models.append(kwargs.get("model"))
        return make_png(), "ok"

    plugin._generate_one = fake_generate_one
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "direct.png")

    res_override = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, sunset"},
            model_override="nai-diffusion-5-full",
        )
    )
    assert res_override["handled"] is True
    assert res_override["actual_model"] == "nai-diffusion-5-full"
    assert seen_models[-1] == "nai-diffusion-5-full"
    assert plugin.model == "nai-diffusion-4-5-full"

    res_plain = asyncio.run(
        api.generate_for_companion(None, {"prompt_text": "1girl, sunrise"})
    )
    assert res_plain["actual_model"] == "nai-diffusion-4-5-full"
    assert seen_models[-1] is None


def test_model_override_interacts_cleanly_with_v5_vibe_precheck(tmp_path):
    ref = tmp_path / "identity.png"
    ref.write_bytes(make_png((832, 1216), "blue"))

    # Global V5 + Vibe blocked by default, but overriding to V4.5-full succeeds
    plugin = make_openai_plugin(
        model="nai-diffusion-5-curated",
        reference_mode="vibe",
    )
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    res_v45 = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "workflow_kind": "selfie",
                "prompt_text": "1girl, cafe",
                "reference_image_paths": [str(ref)],
                "reference_roles": ["identity"],
            },
            model_override="nai-diffusion-4-5-full",
        )
    )
    assert res_v45["handled"] is True
    assert res_v45["actual_model"] == "nai-diffusion-4-5-full"
    assert plugin._session.calls[-1]["body"]["model"] == "nai-diffusion-4-5-full"

    # Global V4.5 + Vibe overridden to V5-full gets blocked pre-billing with accurate metadata
    plugin.openai_api_model = "nai-diffusion-4-5-full"
    plugin._session.calls.clear()
    blocked = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "workflow_kind": "selfie",
                "prompt_text": "1girl, cafe",
                "reference_image_paths": [str(ref)],
                "reference_roles": ["identity"],
            },
            model_override="nai-diffusion-5-full",
        )
    )
    assert blocked["handled"] is True
    assert blocked["reason"] == "reference_model_unsupported_v5_vibe"
    assert blocked["actual_model"] == "nai-diffusion-5-full"
    assert blocked["metadata"]["actual_model"] == "nai-diffusion-5-full"
    assert plugin._session.calls == []


# ---------------------------------------------------------------------------
# 5. preserve_source_style behavior (False/omitted keeps preset, True skips)
# ---------------------------------------------------------------------------
def test_preserve_source_style_keeps_user_preset_unless_explicitly_true(tmp_path):
    plugin = make_openai_plugin(
        model="nai-diffusion-5-full",
        reference_mode="director",
        custom_artists="1.2::artist:user_preset_style::, painterly",
    )
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    # 1) Omitted (None) -> keeps user artist/style preset
    res_omitted = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, lantern festival", "character_source": "companion"},
        )
    )
    assert res_omitted["handled"] is True
    assert "user_preset_style" in plugin._session.calls[-1]["body"]["input"]

    # 2) Explicit False (overrides dict preserve_source_style=True / edit_preserve) -> keeps preset
    res_false = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "1girl, lantern festival",
                "subject_mode": "edit_preserve",
                "preserve_source_style": True,
                "character_source": "companion",
            },
            preserve_source_style=False,
        )
    )
    assert res_false["handled"] is True
    assert "user_preset_style" in plugin._session.calls[-1]["body"]["input"]

    # 3) Explicit True -> skips user artist/style preset without mutating plugin config
    res_true = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, lantern festival", "character_source": "companion"},
            preserve_source_style=True,
        )
    )
    assert res_true["handled"] is True
    sent = plugin._session.calls[-1]["body"]["input"]
    assert "user_preset_style" not in sent
    assert sent == "1girl, lantern festival"
    assert plugin.custom_artists == "1.2::artist:user_preset_style::, painterly"


# ---------------------------------------------------------------------------
# 6. curated_nsfw_warning detection & diagnostic metadata
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("model", "expected"),
    [
        ("nai-diffusion-5-curated", True),
        ("nai-diffusion-4-5-curated", True),
        ("nai5-curated", True),
        ("nai45-curated", True),
        ("nai-diffusion-5-full", False),
        ("nai-diffusion-4-5-full", False),
        ("nai5", False),
        ("", False),
        (None, False),
    ],
)
def test_is_curated_model_helper(model, expected):
    assert is_curated_model(model) is expected


@pytest.mark.parametrize(
    ("prompt", "expected"),
    [
        ("1girl, nsfw, bedroom", True),
        ("1girl, rating:explicit, 1.2::lace::", True),
        ("1girl, rating: explicit, moonlit room", True),
        ("1girl, explicit, bed", True),
        ("1girl, 1.3::nsfw::, portrait", True),
        ("1girl, {rating:explicit}", True),
        ("1girl, r-18, uncensored", True),
        ("1girl, nude, warm light", True),
        ("1girl, sfw, rating:safe, smiling", False),
        ("1girl, rating:general, sundress, cafe", False),
        ("1girl, explicitly detailed architectural background", False),
        ("1girl, nude lipstick, soft makeup", False),
        ("1girl, unisex jacket, essex street", False),
        ("1girl, no nsfw, peaceful cafe", False),
        ("1girl, non-explicit portrait, not explicit", False),
        ("1girl, -1::nsfw::, cafe", False),
        ("1girl, -0.5::blurry::, 1.2::nsfw::", True),
    ],
)
def test_has_nsfw_explicit_tags_helper(prompt, expected):
    assert has_nsfw_explicit_tags(prompt) is expected


def test_curated_nsfw_warning_end_to_end_across_curated_full_and_uc(tmp_path):
    plugin = make_openai_plugin(
        model="nai-diffusion-5-curated",
        reference_mode="director",
    )
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    # 1) Curated model + explicit tags -> warning True (does NOT block generation)
    res_warn = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "1girl, rating:explicit, nsfw, 1.2::moonlit bedroom::",
                "character_source": "companion",
            },
            prompt_format="nai",
        )
    )
    assert res_warn["handled"] is True
    assert res_warn["image_path"] == str(tmp_path / "out.png")
    assert res_warn["actual_model"] == "nai-diffusion-5-curated"
    assert res_warn["prompt_format_used"] == "nai"
    assert res_warn["curated_nsfw_warning"] is True
    assert res_warn["metadata"]["curated_nsfw_warning"] is True
    assert res_warn["metadata"]["actual_model"] == "nai-diffusion-5-curated"
    assert res_warn["metadata"]["prompt_format_used"] == "nai"

    # 2) Same explicit prompt + model_override to -full -> warning False!
    res_full = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "1girl, rating:explicit, nsfw, 1.2::moonlit bedroom::",
                "character_source": "companion",
            },
            prompt_format="nai",
            model_override="nai-diffusion-5-full",
        )
    )
    assert res_full["handled"] is True
    assert res_full["actual_model"] == "nai-diffusion-5-full"
    assert res_full["curated_nsfw_warning"] is False
    assert res_full["metadata"]["curated_nsfw_warning"] is False

    # 3) Curated model + SFW positive prompt + NSFW tags ONLY in negative/UC -> warning False!
    res_uc_only = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, sundress, sunlit garden", "character_source": "companion"},
            uc="nsfw, rating:explicit, explicit, nude",
            negative_mode="merge",
        )
    )
    assert res_uc_only["handled"] is True
    assert res_uc_only["actual_model"] == "nai-diffusion-5-curated"
    assert res_uc_only["curated_nsfw_warning"] is False
    assert res_uc_only["metadata"]["curated_nsfw_warning"] is False

    # 4) Curated model + NSFW tag in character caption -> warning True!
    res_char = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "quiet room",
                "characters": [{"prompt": "1girl, explicit", "x": 0.5, "y": 0.5}],
                "character_source": "companion",
            },
        )
    )
    assert res_char["handled"] is True
    assert res_char["curated_nsfw_warning"] is True

    # 5) Upstream failure still preserves diagnostic fields
    plugin_err = make_openai_plugin(
        model="nai-diffusion-4-5-curated",
        handler=lambda _ep, _payload: FakeResponse({"message": "upstream err"}, status=503),
    )
    api_err = NAIImageCompanionExtensionAPI(plugin_err)
    res_err = asyncio.run(
        api_err.generate_for_companion(
            None,
            {"prompt_text": "1girl, nsfw"},
            prompt_format="nai",
        )
    )
    assert res_err["handled"] is True
    assert res_err["image_path"] == ""
    assert res_err["actual_model"] == "nai-diffusion-4-5-curated"
    assert res_err["prompt_format_used"] == "nai"
    assert res_err["curated_nsfw_warning"] is True
    assert res_err["metadata"]["curated_nsfw_warning"] is True


def test_direct_mode_uc_modes_and_preserve_source_style(tmp_path):
    plugin = make_openai_plugin()
    plugin.call_mode = "direct"
    plugin.image_gen_key = "direct-token"
    plugin.model = "nai-diffusion-4-5-curated"
    plugin.negative = "lowres, worst quality"
    captured: list[dict[str, object]] = []

    async def fake_generate_one(prompt, style, size, **kwargs):
        captured.append({"prompt": prompt, "style": style, "size": size, **kwargs})
        return make_png(), "ok"

    plugin._generate_one = fake_generate_one
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "direct.png")

    # preserve_source_style=False keeps artist preset (no custom_artists="" override)
    res_keep = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, rating:explicit, nsfw", "character_source": "companion"},
            uc="bad hands, lowres",
            negative_mode="merge",
            prompt_format="nai",
            preserve_source_style=False,
        )
    )
    assert res_keep["handled"] is True
    assert res_keep["actual_model"] == "nai-diffusion-4-5-curated"
    assert res_keep["prompt_format_used"] == "nai"
    assert res_keep["curated_nsfw_warning"] is True
    assert captured[-1]["negative"] == "lowres, worst quality, bad hands"
    assert "custom_artists" not in captured[-1]

    # preserve_source_style=True sets custom_artists="" and negative_mode="default" ignores uc
    res_skip = asyncio.run(
        api.generate_for_companion(
            None,
            {"prompt_text": "1girl, park", "character_source": "companion"},
            uc="ignored_uc",
            negative_mode="default",
            model_override="nai-diffusion-5-full",
            preserve_source_style=True,
        )
    )
    assert res_skip["actual_model"] == "nai-diffusion-5-full"
    assert res_skip["curated_nsfw_warning"] is False
    assert captured[-1]["model"] == "nai-diffusion-5-full"
    assert captured[-1]["negative"] is None
    assert captured[-1]["custom_artists"] == ""
    assert plugin.model == "nai-diffusion-4-5-curated"


def test_combined_raw_nai_tags_passthrough_via_request_dict_and_kwargs(tmp_path):
    plugin = make_openai_plugin(
        model="nai-diffusion-5-curated",
        reference_mode="director",
        custom_artists="1.2::artist:favorite_style::",
    )
    plugin.companion_prompt_format = "自然语言模式（en）"
    plugin.negative = "lowres, bad anatomy"
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    # Request-dict passthrough (e.g. map_companion raw_nai_tags contract)
    res_dict = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "1girl, rating:explicit, nsfw, 1.2::moonlit window::",
                "uc": "bad anatomy, extra fingers",
                "negative_mode": "merge",
                "prompt_format": "nai",
                "nai_model_override": "nai-diffusion-5-full",
                "preserve_source_style": False,
                "character_source": "companion",
            },
        )
    )
    assert res_dict["handled"] is True
    assert res_dict["actual_model"] == "nai-diffusion-5-full"
    assert res_dict["prompt_format_used"] == "nai"
    assert res_dict["curated_nsfw_warning"] is False
    body = plugin._session.calls[-1]["body"]
    assert body["model"] == "nai-diffusion-5-full"
    assert "artist:favorite_style" in body["input"]
    assert "rating:explicit, nsfw, 1.2::moonlit window::" in body["input"]
    assert body["parameters"]["negative_prompt"] == "lowres, bad anatomy, extra fingers"
    assert (
        body["parameters"]["v4_negative_prompt"]["caption"]["base_caption"]
        == "lowres, bad anatomy, extra fingers"
    )
    # Global state completely intact
    assert plugin.openai_api_model == "nai-diffusion-5-curated"
    assert plugin.companion_prompt_format == "自然语言模式（en）"
    assert plugin.negative == "lowres, bad anatomy"

