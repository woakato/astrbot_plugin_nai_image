import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import astrbot.core
import mcp
import pytest
from astrbot.api.event import MessageChain
from astrbot.api.message_components import Image
from astrbot.core.agent.hooks import BaseAgentRunHooks
from astrbot.core.agent.run_context import ContextWrapper
from astrbot.core.agent.runners.tool_loop_agent_runner import ToolLoopAgentRunner
from astrbot.core.agent.tool import FunctionTool, ToolSet
from astrbot.core.provider.entities import LLMResponse, ProviderRequest, TokenUsage
from astrbot.core.provider.func_tool_manager import FunctionToolManager
from astrbot.core.provider.provider import Provider

try:
    from astrbot.core.astr_agent_runtime.tool_executor import FunctionToolExecutor
except ModuleNotFoundError as exc:
    # Older AstrBot versions predate the runtime package. Keep dependency failures visible.
    if exc.name not in {"astrbot.core.astr_agent_runtime", "astrbot.core.astr_agent_runtime.tool_executor"}:
        raise
    from astrbot.core.astr_agent_tool_exec import FunctionToolExecutor

import main
from main import NAIGenerateImagePlugin


class FakeEvent:
    def __init__(self):
        self.extras = {}
        self.sent_messages = []

    def get_extra(self, key, default=None):
        return self.extras.get(key, default)

    def set_extra(self, key, value):
        self.extras[key] = value

    async def send(self, message):
        self.sent_messages.append(message)

    def get_result(self):
        return None


def make_plugin(generate_result):
    plugin = object.__new__(NAIGenerateImagePlugin)
    plugin.call_mode = "direct"
    plugin.enable_llm_tool = True
    plugin.enable_tool_style = True
    plugin.image_gen_key = "test-token"
    plugin.image_style = "vertical"
    plugin.image_size = "竖图"
    plugin._generate_one = AsyncMock(return_value=generate_result)
    return plugin


def make_openai_plugin(generate_result):
    plugin = make_plugin(generate_result)
    plugin.call_mode = "openai"
    plugin.openai_api_base_url = "https://openai.example"
    plugin.openai_api_key = "sk-test"
    plugin.custom_artists = ""
    plugin.translate_mode = "关闭"
    plugin.enable_translate = False
    plugin.enable_template = False
    plugin.character_preset = ""
    plugin.default_outfit = ""
    img_bytes, reason = generate_result
    plugin._openai_generate = AsyncMock(
        return_value=([img_bytes] if img_bytes else [], reason)
    )
    return plugin


def test_disabled_standalone_tools_are_removed_only_from_the_current_request():
    plugin = make_plugin((None, "unused"))
    plugin.enable_llm_tool = False
    original = ToolSet(
        tools=[
            FunctionTool(name="NAI_Generate_Image", description="", parameters={}),
            FunctionTool(name="NAI_Search_Grimoire", description="", parameters={}),
            FunctionTool(
                name="companion_v2_image_generate", description="", parameters={}
            ),
            FunctionTool(name="other_tool", description="", parameters={}),
        ]
    )
    request = ProviderRequest(func_tool=original)
    asyncio.run(plugin.filter_disabled_image_tools(FakeEvent(), request))
    assert request.func_tool.names() == ["companion_v2_image_generate", "other_tool"]
    assert original.names() == [
        "NAI_Generate_Image",
        "NAI_Search_Grimoire",
        "companion_v2_image_generate",
        "other_tool",
    ]


def test_enabled_standalone_tools_keep_the_original_catalog():
    plugin = make_plugin((None, "unused"))
    original = ToolSet(
        tools=[FunctionTool(name="NAI_Generate_Image", description="", parameters={})]
    )
    request = ProviderRequest(func_tool=original)
    asyncio.run(plugin.filter_disabled_image_tools(FakeEvent(), request))
    assert request.func_tool is original


async def collect_results(generator):
    return [result async for result in generator]


class ToolThenReplyProvider(Provider):
    def __init__(self):
        super().__init__({"id": "test-provider", "model": "test-model"}, {})
        self.call_count = 0

    def get_current_key(self):
        return "test-key"

    def set_key(self, key):
        return None

    async def get_models(self):
        return ["test-model"]

    async def text_chat(self, **kwargs):
        self.call_count += 1
        if self.call_count == 1:
            return LLMResponse(
                role="assistant",
                completion_text="",
                tools_call_name=["NAI_Generate_Image"],
                tools_call_args=[
                    {"prompt": "1girl", "style": "anime", "size_cn": "方图"}
                ],
                tools_call_ids=["call_nai_image"],
                usage=TokenUsage(input_other=10, output=5),
            )
        return LLMResponse(
            role="assistant",
            completion_text="图片已经发给你了。",
            usage=TokenUsage(input_other=10, output=5),
        )


class RepeatedToolThenReplyProvider(ToolThenReplyProvider):
    async def text_chat(self, **kwargs):
        self.call_count += 1
        if self.call_count == 1:
            return LLMResponse(
                role="assistant",
                completion_text="",
                tools_call_name=["NAI_Generate_Image", "NAI_Generate_Image"],
                tools_call_args=[
                    {"prompt": "1girl", "style": "anime", "size_cn": "方图"},
                    {"prompt": "2girls", "style": "galgame", "size_cn": "横图"},
                ],
                tools_call_ids=["call_nai_image_1", "call_nai_image_2"],
                usage=TokenUsage(input_other=10, output=5),
            )
        return LLMResponse(
            role="assistant",
            completion_text="图片已经发给你了。",
            usage=TokenUsage(input_other=10, output=5),
        )


def test_llm_tool_sends_image_and_returns_one_text_result():
    plugin = make_plugin((b"test-image-bytes", "ok"))
    event = FakeEvent()

    results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "1girl", "anime", "方图"))
    )

    assert len(results) == 1
    assert results[0] == "图片已生成并发送给用户，请根据本次请求继续回复。"
    assert len(event.sent_messages) == 1
    assert isinstance(event.sent_messages[0], MessageChain)
    assert isinstance(event.sent_messages[0].chain[0], Image)
    assert len(event.sent_messages[0].chain) == 1
    assert event.sent_messages[0].chain[0].file.startswith("base64://")
    plugin._generate_one.assert_awaited_once_with(
        "1girl", "anime", "方图", model=None, custom_artists=None
    )


def test_llm_tool_passes_supported_sizes_to_api_unchanged():
    for size_cn in (
        "竖图",
        "横图",
        "方图",
        "2K竖图",
        "2K横图",
        "2K方图",
        "4K竖图",
        "4K横图",
        "4K方图",
    ):
        plugin = make_plugin((b"test-image-bytes", "ok"))
        event = FakeEvent()

        results = asyncio.run(
            collect_results(plugin.NAI_Generate_Image(event, "1girl", "anime", size_cn))
        )

        assert results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
        plugin._generate_one.assert_awaited_once_with(
            "1girl", "anime", size_cn, model=None, custom_artists=None
        )


def test_llm_tool_openai_mode_uses_pixel_resolution():
    plugin = make_openai_plugin((b"test-image-bytes", "ok"))
    event = FakeEvent()

    results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "1girl", "anime", "1024x1536"))
    )

    assert results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    args, _ = plugin._openai_generate.await_args
    assert args[1] == "1024x1536"


def test_llm_tool_openai_mode_maps_tier_names_to_resolution():
    plugin = make_openai_plugin((b"test-image-bytes", "ok"))
    event = FakeEvent()

    results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "1girl", "anime", "4K竖图"))
    )

    assert results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    args, _ = plugin._openai_generate.await_args
    # 4K 档在 OpenAI 接口被降级为 2K 上限分辨率（与 _openai_size 契约一致）
    assert args[1] == "1088x1920"


def test_llm_tool_openai_mode_rejects_invalid_size():
    plugin = make_openai_plugin((b"test-image-bytes", "ok"))
    event = FakeEvent()

    results = asyncio.run(
        collect_results(
            plugin.NAI_Generate_Image(event, "1girl", "anime", "not-a-size")
        )
    )

    assert len(results) == 1
    assert "未知尺寸" in results[0]
    assert "832x1216" in results[0]
    plugin._openai_generate.assert_not_awaited()


def test_llm_tool_direct_mode_maps_pixel_size_to_tier():
    plugin = make_plugin((b"test-image-bytes", "ok"))
    event = FakeEvent()

    results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "1girl", "anime", "1024x1536"))
    )

    assert results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    plugin._generate_one.assert_awaited_once_with(
        "1girl", "anime", "竖图", model=None, custom_artists=None
    )


def test_llm_tool_defaults_style_and_size_from_plugin_config():
    plugin = make_plugin((b"test-image-bytes", "ok"))
    plugin.image_style = "galgame"
    plugin.image_size = "2K横图"
    event = FakeEvent()

    results = asyncio.run(collect_results(plugin.NAI_Generate_Image(event, "1girl")))

    assert results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    plugin._generate_one.assert_awaited_once_with(
        "1girl", "galgame", "2K横图", model=None, custom_artists=None
    )


def test_llm_tool_style_disabled_forces_plugin_default_style():
    plugin = make_plugin((b"test-image-bytes", "ok"))
    plugin.enable_tool_style = False
    plugin.image_style = "galgame"
    event = FakeEvent()

    # 即使模型仍然传来 style，开关关闭时也必须使用插件设置的默认画风
    results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "1girl", "anime", "方图"))
    )

    assert results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    plugin._generate_one.assert_awaited_once_with(
        "1girl", "galgame", "方图", model=None, custom_artists=None
    )


def test_llm_tool_style_disabled_ignores_style_slot_override():
    """关闭 enable_tool_style 时，即使模型从历史上下文带了画风槽位名也不得覆盖默认画风/模型/画师串。"""

    plugin = make_plugin((b"test-image-bytes", "ok"))
    plugin.enable_tool_style = False
    plugin.enable_artist_slots = True
    plugin.image_style = "vertical"
    plugin._match_style_slot = lambda _name: {
        "id": 4,
        "name": "本子里番风",
        "model": "nai-diffusion-4-5-full",
        "artists": "artist:doujin",
    }
    event = FakeEvent()

    results = asyncio.run(
        collect_results(
            plugin.NAI_Generate_Image(event, "1girl", "本子里番风", "方图")
        )
    )

    assert results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    plugin._generate_one.assert_awaited_once_with(
        "1girl", "vertical", "方图", model=None, custom_artists=None
    )


def test_refresh_llm_tool_schema_hides_style_and_switches_size_format():
    plugin = make_plugin((b"test-image-bytes", "ok"))
    registered = {
        "prompt": {"type": "string", "description": "提示词"},
        "style": {"type": "string", "description": "画风"},
        "size_cn": {"type": "string", "description": "尺寸"},
    }

    class FakeTool:
        def __init__(self):
            self.parameters = {"type": "object", "properties": dict(registered)}

    class FakeManager:
        def __init__(self):
            self.tool = FakeTool()

        def get_func(self, name):
            return self.tool if name == "NAI_Generate_Image" else None

    class FakeContext:
        def __init__(self):
            self.manager = FakeManager()

        def get_llm_tool_manager(self):
            return self.manager

    plugin.context = FakeContext()
    tool = plugin.context.get_llm_tool_manager().tool

    # 关闭画风参数 + OpenAI 模式：style 隐藏，size 描述改为像素分辨率
    plugin.enable_tool_style = False
    plugin.call_mode = "openai"
    plugin.image_size = "竖图"
    plugin._refresh_llm_tool_schema()
    props = tool.parameters["properties"]
    assert "style" not in props
    assert "宽x高" in props["size_cn"]["description"]

    # 重新开启 + 切回 direct：从原始 schema 重建，style 恢复，size 描述回到分档名
    plugin.enable_tool_style = True
    plugin.call_mode = "direct"
    plugin._refresh_llm_tool_schema()
    props = tool.parameters["properties"]
    assert "style" in props
    assert props["style"]["description"] == "画风"
    assert "竖图" in props["size_cn"]["description"]


def test_llm_tool_allows_only_one_generation_attempt_per_event():
    plugin = make_plugin((b"test-image-bytes", "ok"))
    event = FakeEvent()

    first_results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "1girl", "anime", "方图"))
    )
    second_results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "2girls", "galgame", "横图"))
    )

    assert len(first_results) == 1
    assert first_results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    assert len(second_results) == 1
    assert "本轮消息已经执行过一次" in second_results[0]
    assert "send_message_to_user" in second_results[0]
    assert len(event.sent_messages) == 1
    plugin._generate_one.assert_awaited_once()


def test_llm_tool_does_not_retry_after_failed_attempt_in_same_event():
    plugin = make_plugin((None, "timeout"))
    event = FakeEvent()

    first_results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "1girl", "anime", "方图"))
    )
    second_results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "1girl", "anime", "方图"))
    )

    assert len(first_results) == 1
    assert "生成失败" in first_results[0]
    assert len(second_results) == 1
    assert "本轮消息已经执行过一次" in second_results[0]
    assert event.sent_messages == []
    plugin._generate_one.assert_awaited_once()


def test_llm_tool_blocks_concurrent_generation_in_same_event():
    plugin = make_plugin((b"unused", "ok"))
    event = FakeEvent()
    started = asyncio.Event()
    release = asyncio.Event()

    async def delayed_generate(*args, **kwargs):
        started.set()
        await release.wait()
        return b"test-image-bytes", "ok"

    plugin._generate_one = AsyncMock(side_effect=delayed_generate)

    async def run_calls():
        first_task = asyncio.create_task(
            collect_results(plugin.NAI_Generate_Image(event, "1girl", "anime", "方图"))
        )
        await started.wait()
        second_results = await collect_results(
            plugin.NAI_Generate_Image(event, "2girls", "galgame", "横图")
        )
        release.set()
        first_results = await first_task
        return first_results, second_results

    first_results, second_results = asyncio.run(run_calls())

    assert first_results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    assert len(second_results) == 1
    assert "本轮消息已经执行过一次" in second_results[0]
    assert len(event.sent_messages) == 1
    plugin._generate_one.assert_awaited_once()


def test_llm_tool_validation_error_does_not_consume_event_attempt():
    plugin = make_plugin((b"test-image-bytes", "ok"))
    event = FakeEvent()

    invalid_results = asyncio.run(
        collect_results(
            plugin.NAI_Generate_Image(event, "1girl", "unknown-style", "方图")
        )
    )
    valid_results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "1girl", "anime", "方图"))
    )

    assert len(invalid_results) == 1
    assert "未知风格" in invalid_results[0]
    assert valid_results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    assert len(event.sent_messages) == 1
    plugin._generate_one.assert_awaited_once()


def test_llm_tool_executor_returns_content_instead_of_ending_agent_loop():
    plugin = make_plugin((b"test-image-bytes", "ok"))
    event = FakeEvent()
    run_context = ContextWrapper(context=SimpleNamespace(event=event))
    tool = FunctionTool(
        name="NAI_Generate_Image",
        description="Generate an image",
        parameters={"type": "object", "properties": {}},
        handler=plugin.NAI_Generate_Image,
    )

    async def execute_tool():
        return [
            result
            async for result in FunctionToolExecutor.execute(
                tool,
                run_context,
                prompt="1girl",
                style="anime",
                size_cn="方图",
            )
        ]

    results = asyncio.run(execute_tool())

    assert len(results) == 1
    assert isinstance(results[0], mcp.types.CallToolResult)
    assert results[0].content[0].text == (
        "图片已生成并发送给用户，请根据本次请求继续回复。"
    )
    assert len(event.sent_messages) == 1


def test_llm_tool_keeps_agent_loop_open_and_preserves_complete_turn():
    plugin = make_plugin((b"test-image-bytes", "ok"))
    event = FakeEvent()
    provider = ToolThenReplyProvider()
    tool = FunctionTool(
        name="NAI_Generate_Image",
        description="Generate an image",
        parameters={
            "type": "object",
            "properties": {
                "prompt": {"type": "string"},
                "style": {"type": "string"},
                "size_cn": {"type": "string"},
            },
        },
        handler=plugin.NAI_Generate_Image,
    )
    request = ProviderRequest(
        prompt="request 1",
        contexts=[],
        func_tool=ToolSet(tools=[tool]),
    )
    run_context = ContextWrapper(context=SimpleNamespace(event=event))
    runner = ToolLoopAgentRunner()

    async def run_agent():
        await runner.reset(
            provider=provider,
            request=request,
            run_context=run_context,
            tool_executor=FunctionToolExecutor(),
            agent_hooks=BaseAgentRunHooks(),
            streaming=False,
        )
        return [response async for response in runner.step_until_done(3)]

    asyncio.run(run_agent())

    assert provider.call_count == 2
    assert runner.done()
    assert runner.get_final_llm_resp().completion_text == "图片已经发给你了。"
    assert [message.role for message in runner.run_context.messages] == [
        "user",
        "assistant",
        "tool",
        "assistant",
    ]
    assert runner.run_context.messages[1].tool_calls[0].id == "call_nai_image"
    assert runner.run_context.messages[2].tool_call_id == "call_nai_image"
    assert len(event.sent_messages) == 1


def test_llm_tool_returns_results_for_repeated_calls_but_generates_once():
    plugin = make_plugin((b"test-image-bytes", "ok"))
    event = FakeEvent()
    provider = RepeatedToolThenReplyProvider()
    tool = FunctionTool(
        name="NAI_Generate_Image",
        description="Generate an image",
        parameters={
            "type": "object",
            "properties": {
                "prompt": {"type": "string"},
                "style": {"type": "string"},
                "size_cn": {"type": "string"},
            },
        },
        handler=plugin.NAI_Generate_Image,
    )
    request = ProviderRequest(
        prompt="request repeated images",
        contexts=[],
        func_tool=ToolSet(tools=[tool]),
    )
    run_context = ContextWrapper(context=SimpleNamespace(event=event))
    runner = ToolLoopAgentRunner()

    async def run_agent():
        await runner.reset(
            provider=provider,
            request=request,
            run_context=run_context,
            tool_executor=FunctionToolExecutor(),
            agent_hooks=BaseAgentRunHooks(),
            streaming=False,
        )
        return [response async for response in runner.step_until_done(3)]

    asyncio.run(run_agent())

    assert provider.call_count == 2
    assert [message.role for message in runner.run_context.messages] == [
        "user",
        "assistant",
        "tool",
        "tool",
        "assistant",
    ]
    assert [
        tool_call.id for tool_call in runner.run_context.messages[1].tool_calls
    ] == ["call_nai_image_1", "call_nai_image_2"]
    assert [
        message.tool_call_id
        for message in runner.run_context.messages
        if message.role == "tool"
    ] == ["call_nai_image_1", "call_nai_image_2"]
    assert len(event.sent_messages) == 1
    plugin._generate_one.assert_awaited_once_with(
        "1girl", "anime", "方图", model=None, custom_artists=None
    )


def test_llm_tool_returns_one_error_result():
    plugin = make_plugin((None, "timeout"))
    event = FakeEvent()

    results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "1girl", "anime", "方图"))
    )

    assert len(results) == 1
    assert isinstance(results[0], str)
    assert "生成失败" in results[0]
    assert "超时" in results[0]


def test_llm_tool_uses_style_slot_model_and_artists():
    """模型按画风名选槽位时，该槽位绑定的模型与画师串要一起生效。"""

    plugin = make_plugin((b"test-image-bytes", "ok"))
    plugin.enable_artist_slots = True
    plugin._match_style_slot = lambda _name: {
        "id": 1,
        "name": "我的科幻风",
        "model": "nai-diffusion-5-full",
        "artists": "artist:slot",
    }
    event = FakeEvent()

    results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "1girl", "我的科幻风", "方图"))
    )

    assert results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    plugin._generate_one.assert_awaited_once_with(
        "1girl",
        "vertical",
        "方图",
        model="nai-diffusion-5-full",
        custom_artists="artist:slot",
    )


@pytest.mark.parametrize("call_mode", ["direct", "openai"])
def test_llm_tool_preserves_explicit_empty_slot_artists(call_mode):
    plugin = (
        make_openai_plugin((b"img", "ok"))
        if call_mode == "openai"
        else make_plugin((b"img", "ok"))
    )
    plugin._match_style_slot = lambda _name: {
        "id": 2,
        "name": "No artists",
        "model": "nai-diffusion-5-full",
        "artists": "",
    }
    event = FakeEvent()

    results = asyncio.run(
        collect_results(plugin.NAI_Generate_Image(event, "1girl", "No artists", "方图"))
    )

    assert results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    if call_mode == "openai":
        assert plugin._openai_generate.await_args.args[0] == "1girl"
    else:
        assert plugin._generate_one.await_args.kwargs["custom_artists"] == ""


def test_character_blocks_also_expand_grimoire_macros():
    """角色块里的【法典:词条】也要展开——不能只处理主 prompt。"""

    plugin = make_plugin((b"test-image-bytes", "ok"))
    plugin.enable_character_blocks = True
    seen: list[str] = []

    def fake_expand(text):
        seen.append(text)
        return f"{text} => expanded" if text else text

    plugin._expand_grimoire = fake_expand
    event = FakeEvent()

    results = asyncio.run(
        collect_results(
            plugin.NAI_Generate_Image(
                event,
                "1girl, classroom",
                "",
                "方图",
                "【法典:女仆装】, smile",
                "1boy",
            )
        )
    )

    assert results == ["图片已生成并发送给用户，请根据本次请求继续回复。"]
    assert "【法典:女仆装】, smile" in seen
    prompt_arg = plugin._generate_one.await_args.args[0]
    assert "{人物 [【法典:女仆装】, smile => expanded], {位置左} 人物}" in prompt_arg
    assert "{人物 [1boy => expanded], {位置右} 人物}" in prompt_arg


def test_grimoire_tool_dynamically_mounts_filters_and_unmounts(monkeypatch):
    assert NAIGenerateImagePlugin.NAI_Search_Grimoire.__doc__ == main.GRIMOIRE_TOOL_DESCRIPTION

    # Default-off safety invariant: missing enable_llm_tool defaults to False even when enable_grimoire=True.
    uninitialized = object.__new__(NAIGenerateImagePlugin)
    uninitialized.enable_grimoire = True
    manager = FunctionToolManager()
    uninitialized._sync_grimoire_llm_tool(manager)
    assert manager.get_func(main.GRIMOIRE_TOOL_NAME) is None

    plugin = make_plugin((None, "unused"))
    plugin.enable_llm_tool = True
    plugin.enable_grimoire = False
    plugin.model = "nai-diffusion-4-5-full"

    # When grimoire is disabled, request filter strips NAI_Search_Grimoire but keeps NAI_Generate_Image.
    original = ToolSet(
        tools=[
            FunctionTool(name="NAI_Generate_Image", description="", parameters={}),
            FunctionTool(name="NAI_Search_Grimoire", description="", parameters={}),
            FunctionTool(name="other_tool", description="", parameters={}),
        ]
    )
    req = ProviderRequest(func_tool=original)
    asyncio.run(plugin.filter_disabled_image_tools(FakeEvent(), req))
    assert req.func_tool.names() == ["NAI_Generate_Image", "other_tool"]

    # Dynamic mount/unmount via real FunctionToolManager follows enable_grimoire & enable_llm_tool.
    plugin._sync_grimoire_llm_tool(manager)
    assert manager.get_func(main.GRIMOIRE_TOOL_NAME) is None

    plugin.enable_grimoire = True
    plugin._sync_grimoire_llm_tool(manager)
    registered = manager.get_func(main.GRIMOIRE_TOOL_NAME)
    assert registered is not None
    assert registered.description == main.GRIMOIRE_TOOL_DESCRIPTION
    assert registered.parameters["properties"]["query"]["type"] == "string"
    assert registered.handler_module_path == type(plugin).__module__
    assert registered.active is True

    # Invoke the registered functools.partial handler directly to verify the runtime call contract.
    captured_calls = []

    def fake_search_grimoire(query, limit, model_ver):
        captured_calls.append((query, limit, model_ver))
        return [
            {
                "title": "透明水彩",
                "volume": "NAI4.5",
                "category": "画风",
                "clean_tags": "watercolor (medium), soft lighting",
            }
        ]

    monkeypatch.setattr(main, "search_grimoire", fake_search_grimoire)
    reply = asyncio.run(registered.handler(FakeEvent(), query="水彩"))
    assert "透明水彩" in reply
    assert "watercolor (medium), soft lighting" in reply
    assert captured_calls == [("水彩", 8, "NAI4.5")]

    # Enabled grimoire keeps NAI_Search_Grimoire in the request catalog unchanged.
    req_enabled = ProviderRequest(func_tool=original)
    asyncio.run(plugin.filter_disabled_image_tools(FakeEvent(), req_enabled))
    assert req_enabled.func_tool is original

    # Turning off enable_llm_tool unmounts NAI_Search_Grimoire cleanly.
    plugin.enable_llm_tool = False
    plugin._sync_grimoire_llm_tool(manager)
    assert manager.get_func(main.GRIMOIRE_TOOL_NAME) is None


def test_grimoire_tool_preserves_activation_and_metadata_across_refresh_and_reload(
    monkeypatch,
):
    manager = FunctionToolManager()
    manager.func_list.append(
        FunctionTool(
            name="NAI_Generate_Image",
            description="generate",
            parameters={
                "type": "object",
                "properties": {
                    "prompt": {"type": "string", "description": "提示词"},
                    "style": {"type": "string", "description": "画风"},
                    "size_cn": {"type": "string", "description": "尺寸"},
                },
            },
        )
    )

    def build_instance():
        inst = make_plugin((None, "unused"))
        inst.enable_llm_tool = True
        inst.enable_grimoire = True
        inst.enable_artist_slots = False
        inst.enable_character_blocks = False
        inst.model = "nai-diffusion-4-5-full"
        inst.context = SimpleNamespace(get_llm_tool_manager=lambda: manager)
        inst._upstream_billing_task = None
        inst._companion_cleanup_task = None
        inst._session = None
        inst.outfit_cache_text = None
        inst._stop_proxy_server = AsyncMock()
        return inst

    plugin_v1 = build_instance()
    plugin_v1._refresh_llm_tool_schema()
    registered = manager.get_func(main.GRIMOIRE_TOOL_NAME)
    assert registered is not None
    assert registered.active is True

    # Simulate admin disabling the tool and setting custom runtime metadata.
    object.__setattr__(registered, "active", False)
    object.__setattr__(registered, "execution_timeout", 42.0)
    object.__setattr__(registered, "always_load", True)

    add_calls = 0
    real_add_func = manager.add_func

    def counting_add_func(*args, **kwargs):
        nonlocal add_calls
        add_calls += 1
        return real_add_func(*args, **kwargs)

    monkeypatch.setattr(manager, "add_func", counting_add_func)

    # Repeated schema refreshes on the same instance must NOT delete/re-add or clobber state.
    plugin_v1.image_size = "横图"
    plugin_v1._refresh_llm_tool_schema()
    assert add_calls == 0
    same_tool = manager.get_func(main.GRIMOIRE_TOOL_NAME)
    assert same_tool is registered
    assert same_tool.active is False
    assert same_tool.execution_timeout == 42.0
    assert same_tool.always_load is True

    # Hot-reload: a newer instance from the same module rebinds the handler while preserving metadata.
    plugin_v2 = build_instance()
    plugin_v2._refresh_llm_tool_schema()
    assert add_calls == 1
    reloaded = manager.get_func(main.GRIMOIRE_TOOL_NAME)
    assert reloaded is not None
    assert reloaded is not registered
    assert reloaded.handler.args == (plugin_v2,)
    assert reloaded.handler_module_path == type(plugin_v2).__module__
    assert reloaded.active is False
    assert reloaded.execution_timeout == 42.0
    assert reloaded.always_load is True

    # Verify the rebound handler executes against plugin_v2.
    monkeypatch.setattr(
        main,
        "search_grimoire",
        lambda query, limit, model_ver: [
            {
                "title": "新中式旗袍",
                "volume": model_ver,
                "category": "服饰",
                "clean_tags": "china dress",
            }
        ],
    )
    assert "新中式旗袍" in asyncio.run(reloaded.handler(FakeEvent(), query="旗袍"))

    # Teardown race guard: old instance terminate() must not remove the new instance's tool.
    asyncio.run(plugin_v1.terminate())
    assert manager.get_func(main.GRIMOIRE_TOOL_NAME) is reloaded

    # Owning instance terminate() cleanly removes its own tool.
    asyncio.run(plugin_v2.terminate())
    assert manager.get_func(main.GRIMOIRE_TOOL_NAME) is None


def test_grimoire_tool_fresh_mount_respects_inactivated_llm_tools(monkeypatch):
    class FakeSP:
        def __init__(self, data):
            self.data = data

        def get(self, key, default=None, scope=None, scope_id=None):
            return self.data.get((scope, scope_id, key), default)

    plugin = make_plugin((None, "unused"))
    plugin.enable_llm_tool = True
    plugin.enable_grimoire = True

    # 1. Legacy global inactivated_llm_tools disables freshly mounted tool.
    monkeypatch.setattr(
        astrbot.core,
        "sp",
        FakeSP({("global", "global", "inactivated_llm_tools"): [main.GRIMOIRE_TOOL_NAME]}),
    )
    manager_legacy = FunctionToolManager()
    plugin._sync_grimoire_llm_tool(manager_legacy)
    tool_legacy = manager_legacy.get_func(main.GRIMOIRE_TOOL_NAME)
    assert tool_legacy is not None
    assert tool_legacy.active is False

    # 2. Modern global_resource_settings explicit enabled=True overrides legacy list.
    try:
        from astrbot.core.resource_settings import SETTINGS_SCOPE, tool_ref
    except ImportError:
        SETTINGS_SCOPE = None
        tool_ref = None

    if SETTINGS_SCOPE and tool_ref is not None:
        ref_key = tool_ref(tool_legacy).key
        monkeypatch.setattr(
            astrbot.core,
            "sp",
            FakeSP(
                {
                    (SETTINGS_SCOPE, "legacy", "inactivated_llm_tools"): [
                        main.GRIMOIRE_TOOL_NAME
                    ],
                    (SETTINGS_SCOPE, "global", ref_key): {"enabled": True},
                }
            ),
        )
        manager_override = FunctionToolManager()
        plugin._sync_grimoire_llm_tool(manager_override)
        tool_override = manager_override.get_func(main.GRIMOIRE_TOOL_NAME)
        assert tool_override is not None
        assert tool_override.active is True

        monkeypatch.setattr(
            astrbot.core,
            "sp",
            FakeSP({(SETTINGS_SCOPE, "global", ref_key): {"enabled": False}}),
        )
        manager_scoped_off = FunctionToolManager()
        plugin._sync_grimoire_llm_tool(manager_scoped_off)
        tool_scoped_off = manager_scoped_off.get_func(main.GRIMOIRE_TOOL_NAME)
        assert tool_scoped_off is not None
        assert tool_scoped_off.active is False

    # 3. Fallback to manager.inactivated_llm_tools when sp has no entry.
    monkeypatch.setattr(astrbot.core, "sp", FakeSP({}))
    manager_fallback = FunctionToolManager()
    manager_fallback.inactivated_llm_tools = [main.GRIMOIRE_TOOL_NAME]
    plugin._sync_grimoire_llm_tool(manager_fallback)
    tool_fallback = manager_fallback.get_func(main.GRIMOIRE_TOOL_NAME)
    assert tool_fallback is not None
    assert tool_fallback.active is False


def test_panel_settings_save_refreshes_grimoire_mount_and_image_size_schema(
    tmp_path, monkeypatch
):
    manager = FunctionToolManager()
    gen_tool = FunctionTool(
        name="NAI_Generate_Image",
        description="generate",
        parameters={
            "type": "object",
            "properties": {
                "prompt": {"type": "string", "description": "提示词"},
                "style": {"type": "string", "description": "画风"},
                "size_cn": {"type": "string", "description": "尺寸"},
            },
        },
    )
    manager.func_list.append(gen_tool)

    plugin = object.__new__(NAIGenerateImagePlugin)
    plugin._config_path = lambda: tmp_path / "settings.json"
    cfg = plugin._read_plugin_config()
    cfg.update(
        call_mode="direct",
        image_size="竖图",
        enable_grimoire=False,
        model="nai-diffusion-4-5-full",
        openai_api_model="nai-diffusion-4-5-full",
    )
    cfg.save_config()
    plugin._dashboard_config = cfg
    plugin.call_mode = "direct"
    plugin.image_size = "竖图"
    plugin.model = "nai-diffusion-4-5-full"
    plugin.openai_api_model = "nai-diffusion-4-5-full"
    plugin.enable_llm_tool = True
    plugin.enable_tool_style = True
    plugin.enable_grimoire = False
    plugin.enable_artist_slots = False
    plugin.enable_character_blocks = False
    plugin.openai_active_channel = "primary"
    plugin.openai_primary_base_url = ""
    plugin.openai_primary_key = ""
    plugin.openai_backup_base_url = ""
    plugin.openai_backup_key = ""
    plugin._upstream_billing_task = None
    plugin.enable_upstream_billing_sync = False
    plugin.context = SimpleNamespace(get_llm_tool_manager=lambda: manager)

    def save_changes(changes):
        current = json.loads(asyncio.run(plugin._test_panel_settings()).body)
        req = AsyncMock()
        req.json.return_value = {"revision": current["revision"], "changes": changes}
        monkeypatch.setattr(main, "web_request", req)
        resp = asyncio.run(plugin._test_panel_settings_save())
        assert resp.status_code == 200
        return json.loads(resp.body)

    # Enabling grimoire + updating image_size mounts tool and refreshes size_cn default.
    save_changes({"enable_grimoire": True, "image_size": "横图"})
    mounted = manager.get_func(main.GRIMOIRE_TOOL_NAME)
    assert mounted is not None
    assert "当前默认 横图" in gen_tool.parameters["properties"]["size_cn"]["description"]

    # Admin disables grimoire tool; saving image_size alone refreshes schema without clobbering active=False.
    object.__setattr__(mounted, "active", False)
    save_changes({"image_size": "方图"})
    assert "当前默认 方图" in gen_tool.parameters["properties"]["size_cn"]["description"]
    assert manager.get_func(main.GRIMOIRE_TOOL_NAME) is mounted
    assert mounted.active is False

    # Disabling grimoire via panel unmounts the tool cleanly.
    save_changes({"enable_grimoire": False})
    assert manager.get_func(main.GRIMOIRE_TOOL_NAME) is None
