import asyncio
import json
from unittest.mock import AsyncMock

import pytest

import main
from panel_settings import SettingsError, validate_settings


@pytest.fixture
def plugin(tmp_path):
    instance = object.__new__(main.NAIGenerateImagePlugin)
    instance._config_path = lambda: tmp_path / "settings.json"
    cfg = instance._read_plugin_config()
    cfg.update(image_gen_key="direct-secret", openai_api_key="primary-secret",
               openai_backup_key="backup-secret", proxy_port=9999)
    cfg.save_config()
    instance._dashboard_config = cfg
    instance.openai_active_channel = "primary"
    instance.openai_primary_base_url = ""
    instance.openai_primary_key = "primary-secret"
    instance.openai_backup_base_url = ""
    instance.openai_backup_key = "backup-secret"
    instance._upstream_billing_task = None
    instance.enable_upstream_billing_sync = False
    return instance


def test_settings_update_disk_runtime_and_dashboard(plugin, monkeypatch):
    response = asyncio.run(plugin._test_panel_settings())
    assert response.status_code == 200
    assert b"secret" not in response.body
    data = json.loads(response.body)
    request = AsyncMock()
    request.json.return_value = {
        "revision": data["revision"],
        "changes": {"steps": 31, "cfg": 0, "scale": 0, "enable_translate": "自动",
                    "call_mode": "openai", "openai_api_base_url": "https://example.org/",
                    "openai_api_key": "new-secret", "openai_backup_key": ""},
    }
    monkeypatch.setattr(main, "web_request", request)
    saved = asyncio.run(plugin._test_panel_settings_save())
    assert saved.status_code == 200
    assert b"secret" not in saved.body
    assert plugin.cfg_value == plugin.scale == 0
    assert plugin.enable_translate and plugin.translate_mode == "自动"
    assert plugin.openai_api_key == "new-secret"
    assert plugin.openai_api_base_url == "https://example.org"
    cfg = plugin._read_plugin_config()
    assert plugin.steps == plugin._dashboard_config["steps"] == cfg["steps"] == 31
    assert cfg["image_gen_key"] == "direct-secret"
    assert cfg["proxy_port"] == 9999 and cfg["openai_backup_key"] == ""
    assert asyncio.run(plugin._test_panel_settings_save()).status_code == 400


def test_unrelated_settings_do_not_require_a_configured_channel(plugin):
    cfg = plugin._dashboard_config
    cfg["call_mode"] = "openai"
    patch = {"image_history_limit": 100}
    assert validate_settings(cfg.schema, cfg, patch) == patch
    with pytest.raises(SettingsError):
        validate_settings(cfg.schema, cfg, {"openai_active_channel": "backup"})


@pytest.mark.parametrize("patch", [
    {"proxy_port": 1234}, {"steps": 51}, {"steps": True}, {"cfg": -1},
    {"call_mode": "other"}, {"save_image_history": "false"},
    {"base_url": "https://new.example.org"},
    {"base_url": "file:///abc", "image_gen_key": ""},
])
def test_invalid_or_unsafe_changes_are_rejected(plugin, patch):
    config = plugin._dashboard_config
    with pytest.raises(SettingsError):
        validate_settings(config.schema, config, patch)
