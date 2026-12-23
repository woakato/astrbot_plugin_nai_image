import json
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import pytest

from astrbot.core.config.astrbot_config import AstrBotConfig
from main import (
    PLUGIN_NAME,
    NAIGenerateImagePlugin,
    migrate_director_fallback_image_paths,
    migrate_invalid_call_mode,
    migrate_legacy_translate_config,
)

SCHEMA = json.loads(
    (Path(__file__).resolve().parents[1] / "_conf_schema.json").read_text(
        encoding="utf-8"
    )
)


def _import_astrbot_validate_config():
    try:
        from astrbot.dashboard.services.config_service import validate_config

        return validate_config
    except ImportError:
        from astrbot.dashboard.routes.config import validate_config

        return validate_config


@pytest.mark.parametrize(
    ("legacy", "expected"),
    [
        (False, "关闭"),
        (True, "开启"),
    ],
)
def test_migrate_legacy_translate_config_migrates_bool(legacy, expected):
    config = {"enable_translate": legacy}
    assert migrate_legacy_translate_config(config) == expected
    assert config["enable_translate"] == expected


@pytest.mark.parametrize("value", ["关闭", "开启", "自动"])
def test_migrate_legacy_translate_config_leaves_string_untouched(value):
    config = {"enable_translate": value}
    assert migrate_legacy_translate_config(config) is None
    assert config["enable_translate"] == value


def test_migrate_legacy_translate_config_missing_key_untouched():
    config = {}
    assert migrate_legacy_translate_config(config) is None
    assert "enable_translate" not in config


def test_migrate_invalid_call_mode_resets_openai_without_base_url():
    config = {"call_mode": "openai", "openai_api_base_url": "", "openai_api_key": "k"}
    assert migrate_invalid_call_mode(config) == "direct"
    assert config["call_mode"] == "direct"


def test_migrate_invalid_call_mode_keeps_configured_openai():
    config = {"call_mode": "openai", "openai_api_base_url": "https://example.com"}
    assert migrate_invalid_call_mode(config) is None
    assert config["call_mode"] == "openai"


def test_migrate_invalid_call_mode_keeps_configured_backup_openai():
    config = {"call_mode": "openai", "openai_backup_base_url": "https://api.almoons.xyz"}
    assert migrate_invalid_call_mode(config) is None
    assert config["call_mode"] == "openai"


@pytest.mark.parametrize("value", [None, "", "OpenAI", "未知模式"])
def test_migrate_invalid_call_mode_normalizes_unknown_value(value):
    config = {"call_mode": value} if value is not None else {}
    assert migrate_invalid_call_mode(config) == "direct"
    assert config["call_mode"] == "direct"


def test_migrate_invalid_call_mode_keeps_direct():
    config = {"call_mode": "direct"}
    assert migrate_invalid_call_mode(config) is None
    assert config["call_mode"] == "direct"


def test_migrate_invalid_call_mode_maps_legacy_novelai_to_openai():
    config = {
        "call_mode": "novelai",
        "novelai_service": "starbride",
        "starbride_api_base_url": "https://api.starbridge.zone",
        "starbride_api_key": "synthetic-key",
    }
    assert migrate_invalid_call_mode(config) == "openai"
    assert config["call_mode"] == "openai"


def test_migrate_invalid_call_mode_keeps_openai_with_starbride_credentials():
    config = {
        "call_mode": "openai",
        "starbride_api_base_url": "https://api.starbridge.zone",
        "starbride_api_key": "synthetic-key",
    }
    assert migrate_invalid_call_mode(config) is None
    assert config["call_mode"] == "openai"


def test_migrate_invalid_call_mode_keeps_openai_with_legacy_key_only():
    config = {
        "call_mode": "openai",
        "novelai_official_api_key": "official-key",
    }
    assert migrate_invalid_call_mode(config) is None
    assert config["call_mode"] == "openai"


def test_migrate_director_fallback_paths_copies_legacy_subpath_and_passes_astrbot_validator(
    tmp_path,
):
    data_dir = tmp_path / "plugin_data" / PLUGIN_NAME
    legacy_dir = data_dir / "director_fallback"
    legacy_dir.mkdir(parents=True)
    daily_bytes = b"\x89PNG\r\n\x1a\ndaily-image-bytes"
    home_bytes = b"\x89PNG\r\n\x1a\nhome-image-bytes"
    (legacy_dir / "ref_daily.png").write_bytes(daily_bytes)
    (legacy_dir / "ref_home.png").write_bytes(home_bytes)

    config = {
        "call_mode": "openai",
        "openai_api_base_url": "https://api.starbridge.zone",
        "openai_reference_mode": "director",
        "openai_director_fallback_images": [
            "director_fallback/ref_daily.png",
            "director_fallback/ref_home.png",
        ],
    }

    migrated = migrate_director_fallback_image_paths(config, data_dir)

    expected = [
        "files/openai_director_fallback_images/ref_daily.png",
        "files/openai_director_fallback_images/ref_home.png",
    ]
    assert migrated == expected
    assert config["openai_director_fallback_images"] == expected
    # Copies exist with identical content and original files remain intact.
    assert (data_dir / expected[0]).read_bytes() == daily_bytes
    assert (data_dir / expected[1]).read_bytes() == home_bytes
    assert (legacy_dir / "ref_daily.png").is_file()
    assert (legacy_dir / "ref_home.png").is_file()

    # Migrated payload passes AstrBot Dashboard's real type="file" validator cleanly.
    validate_config = _import_astrbot_validate_config()
    errors, validated = validate_config(dict(config), SCHEMA, is_core=False)
    assert errors == []
    assert validated["openai_director_fallback_images"] == expected

    # Second pass is a strict no-op (idempotent).
    assert migrate_director_fallback_image_paths(config, data_dir) is None


def test_migrate_director_fallback_paths_handles_v211_novelai_upgrade_end_to_end(
    monkeypatch, tmp_path
):
    config_dir = tmp_path / "config"
    config_dir.mkdir()
    data_dir = tmp_path / "plugin_data" / PLUGIN_NAME
    v211_file = data_dir / "files" / "novelai_director_fallback_images" / "portrait.png"
    v211_file.parent.mkdir(parents=True)
    v211_bytes = b"\x89PNG\r\n\x1a\nv211-portrait"
    v211_file.write_bytes(v211_bytes)

    config_path = config_dir / f"{PLUGIN_NAME}_config.json"
    config_path.write_text(
        json.dumps(
            {
                "call_mode": "novelai",
                "novelai_service": "starbride",
                "starbride_api_base_url": "https://api.starbridge.zone",
                "starbride_api_key": "synthetic-key",
                "novelai_reference_mode": "director",
                "novelai_director_fallback_images": [
                    "files/novelai_director_fallback_images/portrait.png"
                ],
                "_api_credentials_version": 1,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    monkeypatch.setattr(
        "astrbot.core.utils.astrbot_path.get_astrbot_config_path",
        lambda: str(config_dir),
    )
    monkeypatch.setattr(
        "main.StarTools.get_data_dir",
        lambda plugin_name: data_dir if plugin_name == PLUGIN_NAME else None,
    )
    monkeypatch.setattr("main.NAIImageCompanionExtensionAPI", Mock(), raising=False)
    monkeypatch.setattr("main._active_plugin", None)
    monkeypatch.setattr(
        NAIGenerateImagePlugin, "_refresh_llm_tool_schema", lambda _: None
    )
    monkeypatch.setattr(NAIGenerateImagePlugin, "_slot_model", lambda _: "")
    monkeypatch.setattr(NAIGenerateImagePlugin, "_archive_generated_image", AsyncMock())
    monkeypatch.setattr(NAIGenerateImagePlugin, "_record_usage_stat", AsyncMock())

    cfg = AstrBotConfig(config_path=str(config_path), schema=SCHEMA)
    plugin = NAIGenerateImagePlugin(Mock(), cfg)
    saved = json.loads(config_path.read_text(encoding="utf-8-sig"))

    expected = ["files/openai_director_fallback_images/portrait.png"]
    assert plugin.openai_director_fallback_images == expected
    assert cfg["openai_director_fallback_images"] == expected
    assert saved["openai_director_fallback_images"] == expected
    assert (data_dir / expected[0]).read_bytes() == v211_bytes

    validate_config = _import_astrbot_validate_config()
    saved["openai_api_base_url"] = "https://api.example.com"
    errors, _ = validate_config(saved, SCHEMA, is_core=False)
    assert errors == []


def test_migrate_director_fallback_paths_disambiguates_name_collisions_and_dedups(
    tmp_path,
):
    data_dir = tmp_path / "plugin_data" / PLUGIN_NAME
    (data_dir / "a").mkdir(parents=True)
    (data_dir / "b").mkdir(parents=True)
    (data_dir / "c").mkdir(parents=True)
    bytes_1 = b"\x89PNG\r\n\x1a\nfirst-variant"
    bytes_2 = b"\x89PNG\r\n\x1a\nsecond-variant"
    (data_dir / "a" / "ref.png").write_bytes(bytes_1)
    (data_dir / "b" / "ref.png").write_bytes(bytes_2)
    (data_dir / "c" / "ref.png").write_bytes(bytes_1)

    config = {
        "openai_director_fallback_images": [
            "a/ref.png",
            "b/ref.png",
            "c/ref.png",
        ]
    }
    migrated = migrate_director_fallback_image_paths(config, data_dir)

    assert migrated is not None
    assert len(migrated) == 2
    assert migrated[0] == "files/openai_director_fallback_images/ref.png"
    assert migrated[1].startswith("files/openai_director_fallback_images/ref_")
    assert migrated[1].endswith(".png")
    assert (data_dir / migrated[0]).read_bytes() == bytes_1
    assert (data_dir / migrated[1]).read_bytes() == bytes_2
    assert migrate_director_fallback_image_paths(config, data_dir) is None


def test_migrate_director_fallback_paths_blocks_traversal_outside_root_and_non_images(
    tmp_path,
):
    outside = tmp_path / "outside.png"
    outside.write_bytes(b"\x89PNG\r\n\x1a\noutside-secret")
    data_dir = tmp_path / "plugin_data" / PLUGIN_NAME
    data_dir.mkdir(parents=True)
    (data_dir / "usage_stats.json").write_text("{}", encoding="utf-8")

    config = {
        "openai_director_fallback_images": [
            "../../outside.png",
            "files/openai_director_fallback_images/../outside.png",
            str(outside),
            "usage_stats.json",
            "director_fallback/missing.png",
            "files\\openai_director_fallback_images\\valid_existing.png",
        ]
    }

    migrated = migrate_director_fallback_image_paths(config, data_dir)

    assert migrated == ["files/openai_director_fallback_images/valid_existing.png"]
    assert config["openai_director_fallback_images"] == migrated
    target_dir = data_dir / "files" / "openai_director_fallback_images"
    assert not (target_dir / "outside.png").exists()
    assert not (target_dir / "usage_stats.json").exists()

    validate_config = _import_astrbot_validate_config()
    errors, _ = validate_config(dict(config), SCHEMA, is_core=False)
    assert errors == []


def test_migrate_director_fallback_paths_drops_entry_on_copy_oserror_and_passes_validator(
    monkeypatch, tmp_path
):
    data_dir = tmp_path / "plugin_data" / PLUGIN_NAME
    src = data_dir / "director_fallback" / "ref.png"
    src.parent.mkdir(parents=True)
    src.write_bytes(b"\x89PNG\r\n\x1a\nref")

    def fail_copy(*_args, **_kwargs):
        raise OSError("disk full")

    warnings: list[str] = []
    monkeypatch.setattr("main.shutil.copy2", fail_copy)
    monkeypatch.setattr("main.logger.warning", warnings.append)
    validate_config = _import_astrbot_validate_config()

    # Single legacy entry: copy failure drops the non-conforming path instead of keeping it.
    config = {"openai_director_fallback_images": ["director_fallback/ref.png"]}
    assert migrate_director_fallback_image_paths(config, data_dir) == []
    assert config["openai_director_fallback_images"] == []
    assert src.is_file()
    assert any("director_fallback/ref.png" in msg and "disk full" in msg for msg in warnings)

    errors, validated = validate_config(dict(config), SCHEMA, is_core=False)
    assert errors == []
    assert validated["openai_director_fallback_images"] == []
    assert migrate_director_fallback_image_paths(config, data_dir) is None

    # Mixed entries: existing canonical paths are kept while failed legacy path is dropped.
    mixed_config = {
        "openai_director_fallback_images": [
            "files/openai_director_fallback_images/existing.png",
            "director_fallback/ref.png",
        ]
    }
    assert migrate_director_fallback_image_paths(mixed_config, data_dir) == [
        "files/openai_director_fallback_images/existing.png"
    ]
    assert mixed_config["openai_director_fallback_images"] == [
        "files/openai_director_fallback_images/existing.png"
    ]
    mixed_errors, mixed_validated = validate_config(
        dict(mixed_config), SCHEMA, is_core=False
    )
    assert mixed_errors == []
    assert mixed_validated["openai_director_fallback_images"] == [
        "files/openai_director_fallback_images/existing.png"
    ]
    assert migrate_director_fallback_image_paths(mixed_config, data_dir) is None
