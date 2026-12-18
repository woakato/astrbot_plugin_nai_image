"""Editable subset of AstrBot's plugin schema. Never return stored credentials."""

from threading import RLock
from urllib.parse import urlsplit


CONFIG_LOCK = RLock()
GROUPS = {
    "接入方式": ("call_mode", "request_timeout", "base_url", "image_gen_key",
                 "enable_direct_failover"),
    "NovelAI 协议": ("openai_active_channel", "openai_enable_fallback",
                 "openai_api_name", "openai_api_base_url", "openai_api_key",
                 "openai_backup_name", "openai_backup_base_url", "openai_backup_key"),
    "生图默认值": ("model", "openai_api_model", "image_size", "image_count",
                   "steps", "scale", "cfg", "openai_variety", "sampler", "openai_seed", "negative"),
    "参考图": ("openai_reference_mode", "openai_director_caption",
               "openai_vibe_strength", "openai_director_strength",
               "openai_director_secondary_strength"),
    "提示词": ("enable_template", "character_preset", "default_outfit",
               "enable_outfit_cache", "enable_translate", "translate_provider",
               "interrogate_provider", "interrogate_max_tokens", "enable_grimoire"),
    "历史与统计": ("bot_reply_mode", "save_image_history", "save_generation_parameters",
                   "image_history_limit", "show_cost_estimate", "enable_usage_stats",
                   "enable_upstream_billing_sync", "upstream_billing_sync_interval"),
}
KEYS = {key for keys in GROUPS.values() for key in keys}
CREDENTIALS = {
    "base_url": "image_gen_key",
    "openai_api_base_url": "openai_api_key",
    "openai_backup_base_url": "openai_backup_key",
}
RUNTIME_NAMES = {
    "openai_api_base_url": "openai_primary_base_url",
    "openai_api_key": "openai_primary_key",
    "cfg": "cfg_value",
    "enable_translate": "translate_mode",
}


class SettingsError(ValueError):
    pass


def describe_settings(schema, config, revision):
    groups = []
    for title, keys in GROUPS.items():
        fields = []
        for key in keys:
            spec = schema[key]
            field = {k: spec[k] for k in ("description", "type", "options", "labels", "min", "max") if k in spec}
            value = config.get(key, spec["default"])
            if key in CREDENTIALS.values():
                field.update(type="password", configured=bool(value))
            else:
                field["value"] = value
            fields.append(dict(field, key=key))
        groups.append({"title": title, "fields": fields})
    return {"revision": revision, "groups": groups}


def _valid_endpoint(value):
    try:
        url = urlsplit(value)
        return (
            url.scheme in ("https", "http") and bool(url.hostname)
            and url.username is None and not url.query and not url.fragment
            and url.port != 0 and "\\" not in value
            and not any(c.isspace() or ord(c) < 32 for c in value)
        )
    except ValueError:
        return False


def validate_settings(schema, config, changes):
    if not isinstance(changes, dict) or not changes or not changes.keys() <= KEYS:
        raise SettingsError("没有可保存的设置或包含不支持的字段")
    updates = {}
    for key, value in changes.items():
        spec = schema[key]
        kind = spec["type"]
        error = SettingsError(f"请检查「{spec['description']}」的取值")
        if kind == "bool":
            if type(value) is not bool:
                raise error
        elif kind in ("int", "float"):
            if type(value) not in (int, float) or (kind == "int" and type(value) is not int):
                raise error
            if not spec["min"] <= value <= spec.get("max", 2**53 - 1):
                raise error
        elif kind == "string" and isinstance(value, str):
            value = value.strip()
            if len(value) > 32768 or ("options" in spec and value not in spec["options"]):
                raise error
            if key in CREDENTIALS:
                value = value.rstrip("/")
                if (value or key == "base_url") and not _valid_endpoint(value):
                    raise error
                secret = CREDENTIALS[key]
                old = str(config.get(key) or "").rstrip("/")
                if value != old and config.get(secret) and secret not in changes:
                    raise SettingsError("更换服务地址时，请重新输入或清除该渠道的密钥")
        else:
            raise error
        updates[key] = value

    merged = {**config, **updates}
    channel_keys = {
        "call_mode", "openai_active_channel", "openai_enable_fallback",
        "openai_api_base_url", "openai_backup_base_url",
    }
    if updates.keys() & channel_keys and merged.get("call_mode") == "openai":
        backup = merged.get("openai_active_channel") == "backup"
        primary_url = merged.get("openai_api_base_url")
        backup_url = merged.get("openai_backup_base_url")
        if not (backup_url if backup else primary_url) and not (
            merged.get("openai_enable_fallback", True) and (primary_url or backup_url)
        ):
            raise SettingsError("请先在「NovelAI 协议」填写可用的渠道地址")
    return updates
