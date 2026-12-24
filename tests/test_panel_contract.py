"""Cross-stack contract tests between backend gallery API and test-panel frontend."""

from __future__ import annotations

import asyncio
import io
import json
import os
import re
from pathlib import Path

from PIL import Image

from gallery_service import list_gallery_images
from main import NAIGenerateImagePlugin

REPO_ROOT = Path(__file__).resolve().parent.parent
PANEL_DIR = REPO_ROOT / "pages" / "test-panel"


class _FakeWebRequest:
    def __init__(self, body):
        self.body = body

    async def json(self, default=None):
        return self.body


def _write_png(path: Path) -> None:
    img = Image.new("RGB", (64, 80), (20, 208, 208))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    path.write_bytes(buf.getvalue())


def _extract_css_block(css: str, selector: str) -> str:
    """Return the declaration body for an exact CSS selector block."""
    pattern = re.compile(
        rf"(?:^|\n){re.escape(selector)}\s*\{{([^}}]*)\}}",
        re.MULTILINE,
    )
    matches = pattern.findall(css)
    assert matches, f"CSS selector block not found: {selector}"
    return "\n".join(matches)


def _mirror_js_detect_source_capability(data: dict, items: list[dict]) -> bool:
    """Python mirror of app.js detectGallerySourceCapability() for cross-stack verification."""
    if not isinstance(data, dict):
        return False
    if (
        data.get("supports_source_filter") is False
        or data.get("source_filter_supported") is False
    ):
        return False
    if (
        data.get("supports_source_filter") is True
        or data.get("source_filter_supported") is True
        or (
            isinstance(data.get("supported_sources"), list)
            and len(data["supported_sources"]) > 0
        )
        or isinstance(data.get("source"), str)
    ):
        return True
    return any(
        isinstance(item, dict)
        and isinstance(item.get("source"), str)
        and bool(item["source"].strip())
        for item in items
    )


def test_real_backend_gallery_contract_aligns_with_frontend_capability_detection(
    tmp_path, monkeypatch
):
    """Real backend gallery response must match frontend capability detection without mismatch."""
    for idx, src in enumerate(("companion", "panel"), start=1):
        img_path = tmp_path / f"nai_{idx}.png"
        _write_png(img_path)
        os.utime(img_path, (idx * 1000, idx * 1000))
        img_path.with_suffix(".prompt.txt").write_text(
            f"1girl, sample {idx}", encoding="utf-8"
        )
        img_path.with_suffix(".yaml").write_text(
            f"tag: 1girl, sample {idx}\nsource: {src}\nmodel: nai-diffusion-5-full\n",
            encoding="utf-8",
        )

    plugin = object.__new__(NAIGenerateImagePlugin)
    plugin._image_history_dir = tmp_path
    plugin.save_image_history = True

    # Real backend without source param (frontend's initial load)
    monkeypatch.setattr(
        "main.web_request", _FakeWebRequest({"offset": 0, "limit": 12})
    )
    resp = asyncio.run(plugin._test_panel_gallery())
    assert resp.status_code == 200
    payload = json.loads(resp.body)["data"]
    assert payload["total"] == 2
    assert len(payload["items"]) == 2

    # Check whether the live backend exposes source metadata/filter capability
    direct_page = list_gallery_images(tmp_path, 0, 12, "")
    backend_exposes_source = isinstance(direct_page.get("source"), str) or any(
        isinstance(item.get("source"), str) and item["source"].strip()
        for item in direct_page["items"]
    )
    detected = _mirror_js_detect_source_capability(payload, payload["items"])
    assert detected is backend_exposes_source

    # Verify both contract variants (no-source main vs source-enabled PR #18)
    no_source_payload = {
        "items": [
            {
                "name": "nai_1.png",
                "created_at": 1000,
                "width": 64,
                "height": 80,
                "prompt_preview": "1girl",
            }
        ],
        "total": 1,
        "all_total": 1,
        "offset": 0,
        "limit": 12,
        "query": "",
        "saving_enabled": True,
    }
    assert _mirror_js_detect_source_capability(
        no_source_payload, no_source_payload["items"]
    ) is False

    source_item_payload = {
        **no_source_payload,
        "items": [{**no_source_payload["items"][0], "source": "companion"}],
    }
    assert _mirror_js_detect_source_capability(
        source_item_payload, source_item_payload["items"]
    ) is True

    source_header_payload = {**no_source_payload, "source": ""}
    assert _mirror_js_detect_source_capability(
        source_header_payload, source_header_payload["items"]
    ) is True

    # Verify frontend files wire up default-hidden filter + guarded payload.source
    html = (PANEL_DIR / "index.html").read_text(encoding="utf-8")
    js = (PANEL_DIR / "app.js").read_text(encoding="utf-8")
    assert re.search(
        r'id="gallerySourceFilter"[^>]*class="[^"]*\bhidden\b', html
    ), "#gallerySourceFilter must default to hidden before capability detection"
    assert "function detectGallerySourceCapability(" in js
    assert "function syncGallerySourceFilterUI(" in js
    assert "if (gallerySourceSupported && gallerySource) payload.source = gallerySource;" in js


def test_panel_css_reserves_sufficient_bottom_clearance_for_sticky_action_dock():
    """Verify bottom padding exceeds sticky action dock height on both desktop and mobile."""
    css = (PANEL_DIR / "app.css").read_text(encoding="utf-8")

    desktop_height = re.search(r"--action-dock-height:\s*(\d+)px;", css)
    desktop_clearance = re.search(r"--action-dock-clearance:\s*(\d+)px;", css)
    assert desktop_height and desktop_clearance
    assert int(desktop_clearance.group(1)) > int(desktop_height.group(1))

    mobile_match = re.search(
        r"@media\s*\(max-width:\s*640px\)\s*\{[^{}]*:root\s*\{([^}]*)\}",
        css,
        re.DOTALL,
    )
    assert mobile_match, "Expected mobile @media (max-width: 640px) dock clearance override"
    mobile_root = mobile_match.group(1)
    mobile_height = re.search(r"--action-dock-height:\s*(\d+)px;", mobile_root)
    mobile_clearance = re.search(r"--action-dock-clearance:\s*(\d+)px;", mobile_root)
    assert mobile_height and mobile_clearance
    assert int(mobile_clearance.group(1)) > int(mobile_height.group(1))

    app_main = _extract_css_block(css, ".app-main")
    assert "var(--action-dock-clearance)" in app_main
    assert "env(safe-area-inset-bottom" in app_main

    html_block = _extract_css_block(css, "html")
    assert "scroll-padding-bottom" in html_block
    assert "var(--action-dock-clearance)" in html_block


def test_panel_css_locks_modal_scroll_on_html_not_body():
    """Locking scroll on body or setting body overflow-x:hidden breaks position:sticky descendants."""
    css = (PANEL_DIR / "app.css").read_text(encoding="utf-8")
    assert not re.search(r"body:has\([^)]*dialog\[open\]", css)
    dialog_lock = _extract_css_block(css, "html:has(dialog[open])")
    assert "overflow: hidden;" in dialog_lock
    assert "overscroll-behavior: none;" in dialog_lock

    html_block = _extract_css_block(css, "html")
    assert "scrollbar-gutter: stable;" in html_block

    body_block = _extract_css_block(css, "body")
    assert "overflow-x: clip;" in body_block
    assert "overflow-x: hidden;" not in body_block


def test_panel_css_keeps_desktop_sticky_result_track_and_select_chevrons():
    """Desktop grid stretches result column for sticky monitor; acrylic-input preserves select chevrons."""
    css = (PANEL_DIR / "app.css").read_text(encoding="utf-8")
    desktop_grid = re.search(
        r"@media\s*\(min-width:\s*1080px\)\s*\{[^}]*\.app-main\s*\{([^}]*)\}",
        css,
        re.DOTALL,
    )
    assert desktop_grid, "Expected desktop @media (min-width: 1080px) .app-main block"
    assert "align-items: stretch;" in desktop_grid.group(1)

    acrylic_input = _extract_css_block(css, ".acrylic-input")
    assert "background-color:" in acrylic_input
    assert not re.search(r"(?<![-\w])background\s*:", acrylic_input)
    assert "appearance: auto;" not in css

    gallery_dialog = _extract_css_block(css, ".gallery-dialog")
    assert "flex-direction: column;" in gallery_dialog
