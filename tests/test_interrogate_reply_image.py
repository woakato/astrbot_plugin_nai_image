"""Unit tests for Issue #21: interrogating images inside quoted Reply messages."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

from astrbot.api.message_components import Image as Img
from astrbot.api.message_components import Node, Nodes, Plain, Reply

_REPO_ROOT = Path(__file__).resolve().parents[1]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from main import NAIGenerateImagePlugin


class FakeInterrogateEvent:
    def __init__(
        self,
        *,
        message_str: str = "反推",
        message: list | None = None,
        raw_message=None,
        bot=None,
    ) -> None:
        self.message_str = message_str
        self.unified_msg_origin = "aiocqhttp:FriendMessage:10001"
        self.message_obj = SimpleNamespace(
            message=list(message or []),
            raw_message=raw_message,
        )
        self.bot = bot

    def plain_result(self, text: str) -> str:
        return text


def _make_plugin(provider=None) -> NAIGenerateImagePlugin:
    plugin = object.__new__(NAIGenerateImagePlugin)
    plugin.interrogate_provider = "vision-prov"
    plugin.translate_provider = ""
    plugin.translate_mode = "关闭"
    plugin.interrogate_max_tokens = 256
    plugin.context = SimpleNamespace(
        get_provider_by_id=lambda _pid: provider,
        get_using_provider=lambda _umo: provider,
    )
    return plugin


async def _collect(gen) -> list[str]:
    return [item async for item in gen]


def test_interrogate_extracts_image_component_from_reply_chain():
    provider = SimpleNamespace(
        text_chat=AsyncMock(
            return_value=SimpleNamespace(completion_text="1girl, blue dress, smile")
        )
    )
    plugin = _make_plugin(provider)
    quoted_img = Img(file="https://cdn.example.com/quoted.png", url="https://cdn.example.com/quoted.png")
    event = FakeInterrogateEvent(
        message_str="反推 重点看衣服",
        message=[
            Reply(id="9001", chain=[Plain("看这张图"), quoted_img]),
            Plain("反推 重点看衣服"),
        ],
    )

    assert (
        plugin._interrogate_image_source(event, "")
        == "https://cdn.example.com/quoted.png"
    )
    outputs = asyncio.run(_collect(plugin.interrogate(event)))
    assert outputs == ["反推结果：\n1girl, blue dress, smile"]
    provider.text_chat.assert_awaited_once()
    call_kwargs = provider.text_chat.await_args.kwargs
    assert call_kwargs["image_urls"] == ["https://cdn.example.com/quoted.png"]
    assert "重点看衣服" in call_kwargs["prompt"]


def test_interrogate_extracts_cq_image_from_reply_chain_plain_text():
    provider = SimpleNamespace(
        text_chat=AsyncMock(
            return_value=SimpleNamespace(completion_text="1girl, silver hair")
        )
    )
    plugin = _make_plugin(provider)
    cq = "[CQ:image,file=abc.jpg,url=https://cdn.example.com/cq.png?a=1&amp;b=2]"
    event = FakeInterrogateEvent(
        message_str="反推",
        message=[
            Reply(id="9002", chain=[Plain(cq)]),
            Plain("反推"),
        ],
    )

    assert (
        plugin._interrogate_image_source(event, "")
        == "https://cdn.example.com/cq.png?a=1&b=2"
    )
    outputs = asyncio.run(_collect(plugin.interrogate(event)))
    assert outputs == ["反推结果：\n1girl, silver hair"]
    assert provider.text_chat.await_args.kwargs["image_urls"] == [
        "https://cdn.example.com/cq.png?a=1&b=2"
    ]


def test_interrogate_fetches_reply_via_aiocqhttp_get_msg_list_segments():
    provider = SimpleNamespace(
        text_chat=AsyncMock(
            return_value=SimpleNamespace(completion_text="landscape, sunset sky")
        )
    )
    plugin = _make_plugin(provider)
    call_action = AsyncMock(
        return_value={
            "message_id": 9003,
            "message": [
                {"type": "text", "data": {"text": "原消息"}},
                {
                    "type": "image",
                    "data": {
                        "file": "sunset.jpg",
                        "url": "https://cdn.example.com/from-get-msg.png",
                    },
                },
            ],
        }
    )
    bot = SimpleNamespace(api=SimpleNamespace(call_action=call_action))
    event = FakeInterrogateEvent(
        message_str="反推",
        message=[Reply(id="9003", chain=[]), Plain("反推")],
        bot=bot,
    )

    outputs = asyncio.run(_collect(plugin.interrogate(event)))
    assert outputs == ["反推结果：\nlandscape, sunset sky"]
    call_action.assert_awaited_once_with("get_msg", message_id=9003)
    assert provider.text_chat.await_args.kwargs["image_urls"] == [
        "https://cdn.example.com/from-get-msg.png"
    ]


def test_interrogate_fetches_reply_via_get_msg_cq_string_and_bot_call_action():
    provider = SimpleNamespace(
        text_chat=AsyncMock(
            return_value=SimpleNamespace(completion_text="1boy, school uniform")
        )
    )
    plugin = _make_plugin(provider)
    call_action = AsyncMock(
        return_value={
            "status": "ok",
            "retcode": 0,
            "data": {
                "message": "[CQ:image,file=u.png,url=https://cdn.example.com/cq-str.png?x=1&amp;y=2]"
            },
        }
    )
    # Also verify adapters exposing bot.call_action directly (without bot.api).
    bot = SimpleNamespace(call_action=call_action)
    event = FakeInterrogateEvent(
        message_str="nai反推",
        message=[Reply(id="9004", chain=[]), Plain("nai反推")],
        bot=bot,
    )

    outputs = asyncio.run(_collect(plugin.interrogate(event)))
    assert outputs == ["反推结果：\n1boy, school uniform"]
    call_action.assert_awaited_once_with("get_msg", message_id=9004)
    assert provider.text_chat.await_args.kwargs["image_urls"] == [
        "https://cdn.example.com/cq-str.png?x=1&y=2"
    ]


def test_interrogate_reply_plain_text_and_get_msg_failure_prompt_for_image():
    provider = SimpleNamespace(text_chat=AsyncMock())
    plugin = _make_plugin(provider)

    # 1) Reply containing only plain text (get_msg also returns plain text)
    call_action_text = AsyncMock(
        return_value={
            "message": [
                {"type": "text", "data": {"text": "只是一段纯文字"}},
                {
                    "type": "file",
                    "data": {"file": "notes.pdf", "url": "https://cdn.example.com/notes.pdf"},
                },
            ]
        }
    )
    event_text = FakeInterrogateEvent(
        message_str="反推",
        message=[Reply(id="9005", chain=[Plain("只是一段纯文字")]), Plain("反推")],
        bot=SimpleNamespace(api=SimpleNamespace(call_action=call_action_text)),
    )
    outputs_text = asyncio.run(_collect(plugin.interrogate(event_text)))
    assert outputs_text == ["请附带图片，或使用 /nai_interrogate <图片路径或URL> [补充要求]。"]

    # 2) Reply with empty chain where get_msg raises an error must not crash
    call_action_fail = AsyncMock(side_effect=RuntimeError("onebot timeout"))
    event_fail = FakeInterrogateEvent(
        message_str="反推",
        message=[Reply(id="9006", chain=[]), Plain("反推")],
        bot=SimpleNamespace(api=SimpleNamespace(call_action=call_action_fail)),
    )
    outputs_fail = asyncio.run(_collect(plugin.interrogate(event_fail)))
    assert outputs_fail == ["请附带图片，或使用 /nai_interrogate <图片路径或URL> [补充要求]。"]
    provider.text_chat.assert_not_called()


def test_interrogate_prefers_direct_image_over_quoted_and_supports_forward_nodes():
    plugin = _make_plugin()
    quoted_img = Img(file="https://cdn.example.com/old_quoted.png", url="https://cdn.example.com/old_quoted.png")
    direct_img = Img(file="https://cdn.example.com/new_direct.png", url="https://cdn.example.com/new_direct.png")
    event_both = FakeInterrogateEvent(
        message_str="反推",
        message=[Reply(id="9010", chain=[quoted_img]), direct_img, Plain("反推")],
    )
    assert (
        plugin._interrogate_image_source(event_both, "")
        == "https://cdn.example.com/new_direct.png"
    )

    fwd_img = Img(file="https://cdn.example.com/forwarded.png", url="https://cdn.example.com/forwarded.png")
    event_fwd = FakeInterrogateEvent(
        message_str="反推",
        message=[
            Reply(id="9011", chain=[Nodes([Node(content=[Plain("合集"), fwd_img])])]),
            Plain("反推"),
        ],
    )
    assert (
        plugin._interrogate_image_source(event_fwd, "")
        == "https://cdn.example.com/forwarded.png"
    )
