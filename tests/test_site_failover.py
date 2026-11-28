"""直连多站点优先级故障转移（site_failover）的离线单元测试。"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock

import aiohttp
import pytest

from main import NAIGenerateImagePlugin, _format_generate_error
from site_failover import (
    build_site,
    describe_site,
    enabled_sites,
    is_switchable,
    normalize_base_url,
    normalize_sites,
    switch_decision,
)


def _direct_site(name, base_url, *, api_key="", priority=1, enabled=True):
    return {
        "name": name,
        "base_url": base_url,
        "api_key": api_key,
        "priority": priority,
        "enabled": enabled,
    }


def _direct_plugin(sites=None, *, enabled=True, token="fallback-token", base_url="https://primary.example"):
    plugin = object.__new__(NAIGenerateImagePlugin)
    plugin.base_url = base_url
    plugin.image_gen_key = token
    plugin.enable_direct_failover = enabled
    plugin._direct_failover_sites_raw = list(sites or [])
    plugin.request_timeout = 30
    plugin.steps = 24
    plugin.scale = 6
    plugin.cfg_value = 1.0
    plugin.sampler = "k_dpmpp_2m_sde"
    plugin.noise_schedule = "karras"
    plugin.negative = ""
    plugin.model = "nai-diffusion-4-5-full"
    plugin.enable_template = False
    plugin.translate_mode = "关闭"
    plugin.character_preset = ""
    plugin.custom_artists = ""
    plugin.default_outfit = ""

    class _DummySession:
        closed = False

    plugin._session = _DummySession()
    plugin._prepare_translated_prompt = AsyncMock(
        side_effect=lambda p, **_: (p, "none", False, "sd_tags")
    )
    plugin._build_full_prompt = lambda p, **_: p
    plugin._resolve_artists = lambda style, custom=None: custom or ""
    plugin._archive_generated_image = AsyncMock()
    plugin._record_usage_from_parameters = AsyncMock()
    return plugin


def test_normalize_sites_sorts_by_priority_and_filters_invalid():
    raw = [
        {"name": "低优先", "mode": "direct", "base_url": "https://b.example/", "priority": 10},
        {"name": "非法协议", "mode": "direct", "base_url": "ftp://bad.example", "priority": 1},
        {"name": "高优先", "mode": "novelai", "base_url": "https://a.example", "priority": 1},
        {"name": "同优后到", "mode": "openai", "base_url": "https://c.example", "priority": 1},
        {"name": "已禁用", "mode": "direct", "base_url": "https://off.example", "priority": 0, "enabled": False},
    ]
    all_sites = normalize_sites(raw)
    assert [s["name"] for s in all_sites] == ["已禁用", "高优先", "同优后到", "低优先"]
    assert all_sites[1]["mode"] == "openai"
    assert all_sites[3]["base_url"] == "https://b.example"

    active = enabled_sites(raw)
    assert [s["name"] for s in active] == ["高优先", "同优后到", "低优先"]
    assert len(enabled_sites(raw, mode="direct")) == 1
    assert "api_key" not in describe_site(build_site("主站", "direct", "https://a.example", api_key="secret"))
    assert normalize_base_url("not-a-url") == ""


@pytest.mark.parametrize(
    "reason",
    [
        "connect_failed",
        "web_jobs_unavailable",
        "web_job_failed",
        "no_token",
        "http_4xx (HTTP 401): bad token",
        "http_5xx (HTTP 503): busy",
        "http_502 | bad gateway",
        "starbridge | 站点地址无效",
    ],
)
def test_switchable_reasons(reason):
    assert is_switchable(reason) is True
    should, _ = switch_decision(reason, remaining=1)
    assert should is True


@pytest.mark.parametrize(
    "reason",
    [
        "timeout",
        "empty_response",
        "invalid_response",
        "no_session",
        "no_reference_image",
        "exception",
        "starbridge | 参考图编码超时",
    ],
)
def test_unswitchable_reasons_prevent_double_billing(reason):
    assert is_switchable(reason) is False
    should, _ = switch_decision(reason, remaining=2)
    assert should is False


def test_direct_failover_switches_on_connect_failed_and_http_errors():
    plugin = _direct_plugin(
        [
            _direct_site("备一站", "https://backup-1.example", api_key="b1-token", priority=1),
            _direct_site("备二站", "https://backup-2.example", api_key="b2-token", priority=2),
        ],
        base_url="https://primary.example",
        token="p-token",
    )
    plugin._submit_web_job = AsyncMock(
        side_effect=[
            (None, "connect_failed"),
            (None, "web_job_failed"),
            (b"img-from-b2", "ok"),
        ]
    )

    img, reason = asyncio.run(plugin._generate_one("1girl", "custom", "方图", steps=24))
    assert (img, reason) == (b"img-from-b2", "ok")
    assert [c.kwargs["base_url"] for c in plugin._submit_web_job.await_args_list] == [
        "https://primary.example",
        "https://backup-1.example",
        "https://backup-2.example",
    ]
    assert [c.kwargs["token"] for c in plugin._submit_web_job.await_args_list] == [
        "p-token",
        "b1-token",
        "b2-token",
    ]
    plugin._archive_generated_image.assert_awaited_once()
    plugin._record_usage_from_parameters.assert_awaited_once()


def test_submit_web_job_maps_client_connector_error_to_connect_failed():
    from types import SimpleNamespace

    class _FailingSession:
        closed = False

        def post(self, *args, **kwargs):
            conn_key = SimpleNamespace(
                host="primary.example", port=443, ssl=False, is_ssl=False
            )
            raise aiohttp.ClientConnectorError(
                connection_key=conn_key, os_error=OSError("connection refused")
            )

    plugin = _direct_plugin([])
    plugin._session = _FailingSession()

    img, reason = asyncio.run(
        plugin._submit_web_job(
            "1girl",
            "",
            "方图",
            steps=24,
            scale=6.0,
            cfg=1.0,
            sampler="k_dpmpp_2m_sde",
            noise_schedule="karras",
            negative="",
            model="nai-diffusion-4-5-full",
        )
    )
    assert img is None
    assert reason == "connect_failed"
    assert "无法连接生图站点" in _format_generate_error(reason)


def test_direct_failover_stops_on_timeout_without_switching():
    plugin = _direct_plugin(
        [_direct_site("备一站", "https://backup-1.example", api_key="b1-token", priority=1)]
    )
    plugin._submit_web_job = AsyncMock(return_value=(None, "timeout"))

    img, reason = asyncio.run(plugin._generate_one("1girl", "custom", "方图", steps=24))
    assert (img, reason) == (None, "timeout")
    assert plugin._submit_web_job.await_count == 1
    plugin._archive_generated_image.assert_not_awaited()


def test_direct_failover_skips_empty_token_site_and_short_circuits_when_all_empty():
    plugin = _direct_plugin(
        [
            _direct_site("无Token", "https://site-a.example", api_key="", priority=1),
            _direct_site("有Token", "https://site-b.example", api_key="t2", priority=2),
        ],
        base_url="https://site-a.example",
        token="",
    )
    plugin._submit_web_job = AsyncMock(return_value=(b"ok-img", "ok"))

    img, reason = asyncio.run(plugin._generate_one("1girl", "custom", "方图", steps=24))
    assert (img, reason) == (b"ok-img", "ok")
    assert plugin._submit_web_job.await_count == 1
    assert plugin._submit_web_job.await_args.kwargs["base_url"] == "https://site-b.example"

    plugin_no_cred = _direct_plugin(
        [_direct_site("空", "https://site-b.example", api_key="", priority=1)],
        token="",
    )
    plugin_no_cred._submit_web_job = AsyncMock()
    img2, reason2 = asyncio.run(
        plugin_no_cred._generate_one("1girl", "custom", "方图", steps=24)
    )
    assert (img2, reason2) == (None, "no_token")
    plugin_no_cred._submit_web_job.assert_not_awaited()
