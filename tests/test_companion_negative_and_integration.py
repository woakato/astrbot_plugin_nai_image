"""Unit tests for companion negative_mode contract, test_endpoint openai_mode,
V5 x Vibe precheck, companion_images retention/lifecycle, gallery companion tagging,
and optional infill/mask helpers.
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import sys
import time
import types
from pathlib import Path
from unittest.mock import AsyncMock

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

from astrbot_plugin_nai_image.companion_api import (
    NAIImageCompanionExtensionAPI,
    merge_negative_prompts,
    resolve_companion_negative,
)
from gallery_service import list_gallery_images, read_gallery_image
from main import NAIGenerateImagePlugin
from starbridge import StarbridgeError, prepare_infill_mask, prepare_starbridge_request
from test_companion_edit_and_errors import FakeResponse, FakeSession, make_openai_plugin, make_png


# ---------------------------------------------------------------------------
# 1. Dual-repo negative_mode contract (merge / replace / legacy) + effective_negative
# ---------------------------------------------------------------------------
def test_merge_negative_prompts_deduplicates_case_and_whitespace_preserving_order():
    merged = merge_negative_prompts(
        "lowres, 1.2::bad hands::, worst quality",
        "Lowres, glasses，  1.2::bad   hands::\nextra fingers, worst  quality",
    )
    assert merged == "lowres, 1.2::bad hands::, worst quality, glasses, extra fingers"


def test_resolve_companion_negative_covers_merge_replace_and_legacy_modes():
    plugin_neg = "lowres, bad anatomy, bad hands"

    # merge + extra -> deduplicated merge
    arg, eff, mode = resolve_companion_negative(
        {"negative": "Lowres, glasses, watermark", "negative_mode": "merge"},
        plugin_negative=plugin_neg,
    )
    assert mode == "merge"
    assert arg == eff == "lowres, bad anatomy, bad hands, glasses, watermark"

    # merge + empty -> None (generator keeps plugin.negative), effective_negative reflects plugin.negative
    arg, eff, mode = resolve_companion_negative(
        {"negative": "", "negative_mode": "merge"},
        plugin_negative=plugin_neg,
    )
    assert mode == "merge"
    assert arg is None
    assert eff == plugin_neg

    # replace + custom -> overrides plugin.negative
    arg, eff, mode = resolve_companion_negative(
        {"negative": "only_glasses", "negative_mode": "replace"},
        plugin_negative=plugin_neg,
    )
    assert mode == "replace"
    assert arg == eff == "only_glasses"

    # replace + explicit empty string -> clears plugin.negative
    arg, eff, mode = resolve_companion_negative(
        {"negative": "", "negative_mode": "replace"},
        plugin_negative=plugin_neg,
    )
    assert mode == "replace"
    assert arg == ""
    assert eff == ""

    # legacy caller (no negative_mode) + non-empty -> defaults to replace
    arg, eff, mode = resolve_companion_negative(
        {"negative": "legacy_override"},
        plugin_negative=plugin_neg,
    )
    assert mode == "replace"
    assert arg == eff == "legacy_override"

    # legacy caller (no negative_mode) + empty "" -> falls back to plugin.negative
    arg, eff, mode = resolve_companion_negative(
        {"negative": ""},
        plugin_negative=plugin_neg,
    )
    assert mode == "replace"
    assert arg is None
    assert eff == plugin_neg


def test_companion_generate_negative_mode_merge_replace_and_starbridge_v4_negative(tmp_path):
    plugin = make_openai_plugin(model="nai-diffusion-5-curated", reference_mode="director")
    plugin.negative = "lowres, bad anatomy, bad hands"
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    # 1) merge mode with extra tags
    res_merge = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "1girl, piano room",
                "negative": "bad hands, glasses",
                "negative_mode": "merge",
                "character_source": "companion",
            },
        )
    )
    assert res_merge["handled"] is True
    expected_merged = "lowres, bad anatomy, bad hands, glasses"
    assert res_merge["metadata"]["effective_negative"] == expected_merged
    assert res_merge["metadata"]["negative_mode"] == "merge"
    params = plugin._session.calls[-1]["body"]["parameters"]
    assert params["negative_prompt"] == expected_merged
    assert params["v4_negative_prompt"]["caption"]["base_caption"] == expected_merged

    # 2) merge mode with empty negative keeps plugin.negative and reports it in metadata
    res_keep = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "1girl, sunlit cafe",
                "negative": "",
                "negative_mode": "merge",
                "character_source": "companion",
            },
        )
    )
    assert res_keep["handled"] is True
    assert res_keep["metadata"]["effective_negative"] == plugin.negative
    params_keep = plugin._session.calls[-1]["body"]["parameters"]
    assert params_keep["negative_prompt"] == plugin.negative
    assert params_keep["v4_negative_prompt"]["caption"]["base_caption"] == plugin.negative

    # 3) explicit replace mode with empty string clears plugin.negative completely
    res_clear = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "1girl, sunset",
                "negative": "",
                "negative_mode": "replace",
                "character_source": "companion",
            },
        )
    )
    assert res_clear["handled"] is True
    assert res_clear["metadata"]["effective_negative"] == ""
    assert res_clear["metadata"]["negative_mode"] == "replace"
    params_clear = plugin._session.calls[-1]["body"]["parameters"]
    assert "negative_prompt" not in params_clear
    assert params_clear["v4_negative_prompt"]["caption"]["base_caption"] == ""

    # 4) legacy caller without negative_mode replaces when non-empty
    res_legacy = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "prompt_text": "1girl, library",
                "negative": "hat, sunglasses",
                "character_source": "companion",
            },
        )
    )
    assert res_legacy["handled"] is True
    assert res_legacy["metadata"]["effective_negative"] == "hat, sunglasses"
    assert res_legacy["metadata"]["negative_mode"] == "replace"
    params_legacy = plugin._session.calls[-1]["body"]["parameters"]
    assert params_legacy["v4_negative_prompt"]["caption"]["base_caption"] == "hat, sunglasses"


def test_companion_generate_negative_mode_works_in_direct_mode(tmp_path):
    plugin = make_openai_plugin()
    plugin.call_mode = "direct"
    plugin.image_gen_key = "direct-token"
    plugin.negative = "lowres, worst quality"
    captured: dict[str, object] = {}

    async def fake_generate_one(prompt, style, size, **kwargs):
        captured["prompt"] = prompt
        captured["negative"] = kwargs.get("negative")
        captured["source"] = kwargs.get("source")
        captured["workflow_kind"] = kwargs.get("workflow_kind")
        return make_png(), "ok"

    plugin._generate_one = fake_generate_one
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "direct.png")

    res = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "workflow_kind": "selfie",
                "prompt_text": "1girl, winter coat",
                "negative": "lowres, text",
                "negative_mode": "merge",
            },
        )
    )
    assert res["handled"] is True
    assert captured["negative"] == "lowres, worst quality, text"
    assert captured["source"] == "companion"
    assert captured["workflow_kind"] == "selfie"
    assert res["metadata"]["effective_negative"] == "lowres, worst quality, text"
    assert res["metadata"]["negative_mode"] == "merge"


# ---------------------------------------------------------------------------
# 2. test_endpoint() openai_mode=True size passthrough
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("endpoint_cfg", "expected_w", "expected_h"),
    [
        ({"ratio": "2:3"}, 832, 1216),
        ({"ratio": "3:4"}, 896, 1152),
        ({"ratio": "16:9"}, 1344, 768),
        ({"size": "896x1152"}, 896, 1152),
    ],
)
def test_test_endpoint_passes_openai_mode_for_ratio_and_pixel_size(
    tmp_path, endpoint_cfg, expected_w, expected_h
):
    plugin = make_openai_plugin(model="nai-diffusion-5-curated")
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "endpoint_test.png")

    res = asyncio.run(api.test_endpoint(None, endpoint_cfg, "1girl, solo"))

    assert res["ok"] is True
    assert res["image_path"] == str(tmp_path / "endpoint_test.png")
    params = plugin._session.calls[0]["body"]["parameters"]
    assert (params["width"], params["height"]) == (expected_w, expected_h)


def test_test_endpoint_keeps_chinese_tier_in_direct_mode(tmp_path):
    plugin = make_openai_plugin()
    plugin.call_mode = "direct"
    plugin.image_gen_key = "direct-token"
    seen_sizes: list[str] = []

    async def fake_generate_one(prompt, style, size, **kwargs):
        seen_sizes.append(size)
        return make_png(), "ok"

    plugin._generate_one = fake_generate_one
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "direct_test.png")

    res = asyncio.run(api.test_endpoint(None, {"ratio": "2:3"}, "1girl"))
    assert res["ok"] is True
    assert seen_sizes == ["竖图"]


# ---------------------------------------------------------------------------
# 3. NAI V5 x Vibe Transfer incompatibility precheck & companion_v2_status()
# ---------------------------------------------------------------------------
def test_v5_vibe_incompatibility_reported_in_status_and_blocked_before_billing(tmp_path):
    ref = tmp_path / "identity.png"
    ref.write_bytes(make_png((832, 1216), "blue"))

    plugin = make_openai_plugin(
        model="nai-diffusion-5-curated",
        reference_mode="vibe",
        api_key="top-secret-v5-key",
    )
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "out.png")

    cap = api.capability_status(None)
    snap = api.status()
    v2 = api.companion_v2_status()

    assert cap["available"] is True
    assert cap["operations"] == ["generate", "edit"]
    assert cap["supported_reference_modes"] == ["director", "img2img"]
    assert cap["v5_vibe_incompatible"] is True
    assert cap["supports_infill"] is True
    assert cap["supports_multi_char"] is True
    assert any("V5" in w and "Vibe" in w for w in cap["warnings"])
    assert snap["v5_vibe_incompatible"] is True
    assert v2["schema"] == "companion.provider-status.v1"
    assert v2["plugin_id"] == "astrbot_plugin_nai_image"
    assert v2["runtime_ready"] is True
    assert v2["v5_vibe_incompatible"] is True
    assert "top-secret-v5-key" not in json.dumps([cap, snap, v2])

    # Precheck blocks reference generation in V5+Vibe BEFORE any upstream call.
    blocked = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "workflow_kind": "selfie",
                "prompt_text": "1girl, coffee shop",
                "reference_image_paths": [str(ref)],
                "reference_roles": ["identity"],
            },
        )
    )
    assert blocked["handled"] is True
    assert blocked["image_path"] == ""
    assert blocked["reason"] == "reference_model_unsupported_v5_vibe"
    assert blocked["http_status"] == 400
    assert blocked["retryable"] is False
    assert "V5" in blocked["note"] and "Vibe" in blocked["note"]
    assert "director" in blocked["note"]
    assert plugin._session.calls == []

    # Pure text2img (no reference) still succeeds on V5 even when ref_mode == vibe.
    ok_t2i = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "workflow_kind": "generate",
                "prompt_text": "scenery, snowy mountain",
            },
        )
    )
    assert ok_t2i["handled"] is True and ok_t2i["image_path"]

    # Pure edit_source (auto-routed to img2img) also still succeeds on V5.
    ok_edit = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "workflow_kind": "edit",
                "prompt_text": "add sunset light",
                "reference_image_paths": [str(ref)],
                "reference_roles": ["edit_source"],
            },
        )
    )
    assert ok_edit["handled"] is True and ok_edit["image_path"]


def test_v45_vibe_has_no_incompatibility_warning():
    plugin = make_openai_plugin(model="nai-diffusion-4-5-full", reference_mode="vibe")
    api = NAIImageCompanionExtensionAPI(plugin)
    cap = api.capability_status(None)
    assert cap["v5_vibe_incompatible"] is False
    assert cap["supported_reference_modes"] == ["vibe", "director", "img2img"]
    assert cap["warnings"] == []


# ---------------------------------------------------------------------------
# 4. companion_images retention, 0-day config preservation & lifecycle cleanup
# ---------------------------------------------------------------------------
def test_companion_maintenance_deletes_expired_images_and_stale_tmp(tmp_path):
    plugin = make_openai_plugin()
    plugin.companion_image_retention_days = 7
    api = NAIImageCompanionExtensionAPI(plugin)
    img_dir = tmp_path / "companion_images"
    img_dir.mkdir()
    api._companion_image_dir = lambda: img_dir

    old_img = img_dir / "nai_1001.png"
    fresh_img = img_dir / "nai_1002.png"
    unrelated = img_dir / "notes.txt"
    stale_tmp = img_dir / ".nai_1003.png.tmp"
    old_img.write_bytes(make_png())
    fresh_img.write_bytes(make_png())
    unrelated.write_text("keep", encoding="utf-8")
    stale_tmp.write_bytes(b"partial")

    old_ts = time.time() - 10 * 86400
    os.utime(old_img, (old_ts, old_ts))
    os.utime(stale_tmp, (old_ts, old_ts))

    res = asyncio.run(api.maintenance(None))
    assert res["removed_files"] == 1
    assert not old_img.exists()
    assert not stale_tmp.exists()
    assert fresh_img.exists()
    assert unrelated.exists()

    # retention_days == 0 explicitly disables cleanup
    plugin.companion_image_retention_days = 0
    fresh_old_ts = time.time() - 99 * 86400
    os.utime(fresh_img, (fresh_old_ts, fresh_old_ts))
    disabled_res = asyncio.run(api.maintenance(None))
    assert disabled_res["removed_files"] == 0
    assert fresh_img.exists()


def test_companion_retention_zero_is_preserved_during_config_init(tmp_path, monkeypatch):
    from unittest.mock import MagicMock

    monkeypatch.setattr("main.StarTools.get_data_dir", lambda _name: tmp_path)
    ctx = MagicMock()
    plugin = NAIGenerateImagePlugin(
        ctx,
        {
            "enable_companion_link": True,
            "companion_image_retention_days": 0,
            "enable_proxy": False,
        },
    )
    assert plugin.companion_image_retention_days == 0
    assert plugin._companion_cleanup_task is None


def test_lifecycle_maintenance_loop_runs_and_cancels_cleanly_on_terminate(tmp_path):
    plugin = make_openai_plugin()
    plugin.companion_image_retention_days = 3
    plugin._companion_cleanup_task = None
    plugin._companion_cleanup_interval_seconds = 3600
    plugin._upstream_billing_task = None
    plugin.outfit_cache_text = None
    plugin._stop_proxy_server = AsyncMock()
    plugin._session.close = AsyncMock()

    api = NAIImageCompanionExtensionAPI(plugin)
    img_dir = tmp_path / "companion_images"
    img_dir.mkdir()
    expired = img_dir / "nai_999.png"
    expired.write_bytes(make_png())
    old_ts = time.time() - 10 * 86400
    os.utime(expired, (old_ts, old_ts))
    api._companion_image_dir = lambda: img_dir
    plugin.extension_api = api

    async def _run():
        plugin._companion_cleanup_task = asyncio.create_task(
            plugin._companion_maintenance_loop()
        )
        # Allow the initial maintenance iteration to complete before sleeping.
        for _ in range(30):
            if not expired.exists():
                break
            await asyncio.sleep(0.01)
        assert not expired.exists()
        await plugin.terminate()
        assert plugin._companion_cleanup_task is None

    asyncio.run(_run())


# ---------------------------------------------------------------------------
# 5. Gallery companion-origin tagging & source filtering
# ---------------------------------------------------------------------------
def test_companion_generation_tags_gallery_metadata_and_supports_source_filter(tmp_path):
    plugin = make_openai_plugin(model="nai-diffusion-5-curated")
    plugin.save_image_history = True
    plugin.save_generation_parameters = True
    plugin.image_history_limit = 0
    plugin._image_history_dir = tmp_path
    plugin._image_history_lock = asyncio.Lock()
    # Restore real _archive_generated_image bound to plugin
    plugin._archive_generated_image = NAIGenerateImagePlugin._archive_generated_image.__get__(
        plugin, NAIGenerateImagePlugin
    )

    # 1) Companion-origin generation
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "comp_out.png")
    res = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "workflow_kind": "selfie",
                "prompt_text": "1girl, companion selfie",
                "character_source": "companion",
            },
        )
    )
    assert res["handled"] is True

    # 2) Standalone generation (no source tag)
    images, reason = asyncio.run(plugin._openai_generate("1girl, panel image", "1024x1024"))
    assert images and reason == "ok"

    all_page = list_gallery_images(tmp_path, 0, 12)
    assert all_page["total"] == 2
    comp_page = list_gallery_images(tmp_path, 0, 12, source="companion")
    assert comp_page["total"] == 1
    assert comp_page["items"][0]["source"] == "companion"
    assert comp_page["items"][0]["workflow_kind"] == "selfie"
    std_page = list_gallery_images(tmp_path, 0, 12, source="standard")
    assert std_page["total"] == 1
    assert std_page["items"][0]["source"] == ""

    full = read_gallery_image(tmp_path, comp_page["items"][0]["name"])
    assert full["metadata"]["source"] == "companion"
    assert full["metadata"]["workflow_kind"] == "selfie"


# ---------------------------------------------------------------------------
# 6. Optional infill / mask helper (starbridge + companion_api + main)
# ---------------------------------------------------------------------------
def test_prepare_infill_mask_normalizes_grayscale_and_inverts_rgba_alpha():
    # Grayscale mask: left half black (keep), right half white (repaint)
    gray = Image.new("L", (16, 16), 0)
    for x in range(8, 16):
        for y in range(16):
            gray.putpixel((x, y), 255)
    gbuf = io.BytesIO()
    gray.save(gbuf, format="PNG")
    encoded = prepare_infill_mask(
        base64.b64encode(gbuf.getvalue()).decode("ascii"), (64, 64)
    )
    with Image.open(io.BytesIO(base64.b64decode(encoded))) as out:
        assert out.size == (64, 64)
        assert out.mode == "L"
        assert out.getpixel((4, 32)) == 0
        assert out.getpixel((60, 32)) == 255

    # OpenAI RGBA mask: transparent (alpha=0) means repaint -> inverted to white (255)
    rgba = Image.new("RGBA", (16, 16), (0, 0, 0, 255))
    for x in range(8, 16):
        for y in range(16):
            rgba.putpixel((x, y), (0, 0, 0, 0))
    rbuf = io.BytesIO()
    rgba.save(rbuf, format="PNG")
    encoded_inv = prepare_infill_mask(
        base64.b64encode(rbuf.getvalue()).decode("ascii"),
        (64, 64),
        invert_alpha=True,
    )
    with Image.open(io.BytesIO(base64.b64decode(encoded_inv))) as out_inv:
        assert out_inv.getpixel((4, 32)) == 0
        assert out_inv.getpixel((60, 32)) == 255

    with pytest.raises(StarbridgeError):
        prepare_infill_mask("not-valid-base64!!!", (64, 64))


def test_starbridge_and_companion_infill_mask_edit_end_to_end(tmp_path):
    src = tmp_path / "base.png"
    src.write_bytes(make_png((1024, 1024), "skyblue"))
    mask = tmp_path / "mask.png"
    Image.new("L", (1024, 1024), 255).save(mask, format="PNG")

    plugin = make_openai_plugin(model="nai-diffusion-4-5-full", reference_mode="director")
    api = NAIImageCompanionExtensionAPI(plugin)
    api._save_companion_image = AsyncMock(return_value=tmp_path / "infill_out.png")

    res = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "workflow_kind": "mask_edit",
                "prompt_text": "red ribbon on hair",
                "reference_image_paths": [str(src)],
                "mask_image_path": str(mask),
                "strength": 0.6,
            },
        )
    )
    assert res["handled"] is True
    assert res["image_path"] == str(tmp_path / "infill_out.png")
    body = plugin._session.calls[0]["body"]
    assert body["action"] == "infill"
    assert body["parameters"]["add_original_image"] is True
    assert body["parameters"]["strength"] == 0.6
    assert "image" in body["parameters"] and "mask" in body["parameters"]
    assert not body["parameters"]["mask"].startswith("data:")

    # Missing mask fails cleanly before billing
    missing = asyncio.run(
        api.generate_for_companion(
            None,
            {
                "workflow_kind": "mask_edit",
                "prompt_text": "red ribbon",
                "reference_image_paths": [str(src)],
            },
        )
    )
    assert missing["handled"] is True
    assert missing["image_path"] == ""
    assert missing["reason"] == "missing_mask_image"
    assert missing["http_status"] == 400
    assert missing["retryable"] is False
    assert len(plugin._session.calls) == 1

    # Direct prepare_starbridge_request rejects infill without mask
    with pytest.raises(StarbridgeError, match="蒙版"):
        asyncio.run(
            prepare_starbridge_request(
                FakeSession(),
                "https://api.starbridge.zone",
                {
                    "model": "nai-diffusion-4-5-full",
                    "prompt": "test",
                    "action": "infill",
                    "size": "512x512",
                    "image": base64.b64encode(make_png()).decode("ascii"),
                },
                headers={},
                timeout=None,
            )
        )
