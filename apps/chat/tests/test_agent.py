from app.agent import FILTERED_REPLY, TRUNCATED_NOTE, ChatAgent, Delta, Status, TurnOutcome
from app.auth import Viewer
from app.llm import TextDelta, ToolCall, ToolCalls, TurnEnd
from app.tools import ToolContext, ToolRunner

from .conftest import ScriptedModel, text_turn, tool_turn

PROMPTS = {"guest": "GUEST PROMPT", "customer": "CUSTOMER PROMPT"}
GUEST = ToolContext(Viewer(owner="anon:x"), "req-1")


async def run(agent: ChatAgent, history=None, text="Do you have totes?", ctx=GUEST):
    outcome = TurnOutcome()
    events = [e async for e in agent.reply(history or [], text, ctx, outcome)]
    return events, outcome


async def test_tool_round_then_answer(shop_api) -> None:
    model = ScriptedModel([tool_turn(("search_products", {"query": "tote", "category": None, "min_price_dollars": None, "max_price_dollars": None, "sort": None})), text_turn("Yes: the Canvas Tote, /products/canvas-tote.")])
    events, outcome = await run(ChatAgent(model, ToolRunner(shop_api), PROMPTS, 5))

    assert Status("search_products", "Searching the catalog…") in events
    assert "".join(e.text for e in events if isinstance(e, Delta)) == "Yes: the Canvas Tote, /products/canvas-tote."
    roles = [m["role"] for m in outcome.new_messages]
    assert roles == ["user", "assistant", "tool", "assistant"]
    assert outcome.new_messages[2]["tool_call_id"] == outcome.new_messages[1]["tool_calls"][0]["id"]
    assert '"Canvas Tote"' in outcome.new_messages[2]["content"]
    # The second turn sees the tool result; the system prompt is first and unchanged.
    second = model.calls[1]["messages"]
    assert second[0] == {"role": "developer", "content": "GUEST PROMPT"}
    assert second[-1]["role"] == "tool"
    assert outcome.usage["inputTokens"] == 200 and outcome.tool_calls == 1


async def test_history_is_sent_before_the_new_message(shop_api) -> None:
    model = ScriptedModel([text_turn("Hello again.")])
    history = [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "Hello!"}]
    await run(ChatAgent(model, ToolRunner(shop_api), PROMPTS, 5), history=history, text="me again")
    sent = model.calls[0]["messages"]
    assert [m.get("content") for m in sent] == ["GUEST PROMPT", "hi", "Hello!", "me again"]


async def test_last_round_has_no_tools_so_the_reply_ends_in_text(shop_api) -> None:
    looping = tool_turn(("get_product", {"slug": "canvas-tote"}))
    model = ScriptedModel([looping, looping, text_turn("Here is what I found.")])
    events, outcome = await run(ChatAgent(model, ToolRunner(shop_api), PROMPTS, 2))
    assert model.calls[0]["tools"] and model.calls[1]["tools"]
    assert model.calls[2]["tools"] is None
    assert model.calls[2]["messages"][-1]["role"] == "developer"
    assert outcome.new_messages[-1] == {"role": "assistant", "content": "Here is what I found."}
    assert outcome.rounds == 3


async def test_truncated_turn_never_runs_half_written_tool_calls(shop_api, fake_api) -> None:
    model = ScriptedModel([[TextDelta("Let me"), ToolCalls([ToolCall("c1", "get_product", '{"slug": "can')]), TurnEnd("length")]])
    events, outcome = await run(ChatAgent(model, ToolRunner(shop_api), PROMPTS, 5))
    assert fake_api.requests == []
    assert outcome.new_messages[-1]["content"] == "Let me" + TRUNCATED_NOTE


async def test_content_filter_gives_a_polite_reply(shop_api) -> None:
    model = ScriptedModel([[TurnEnd("content_filter")]])
    events, outcome = await run(ChatAgent(model, ToolRunner(shop_api), PROMPTS, 5))
    assert events == [Delta(FILTERED_REPLY)]
    assert outcome.new_messages[-1]["content"] == FILTERED_REPLY


async def test_signed_in_customer_gets_the_customer_prompt_and_order_tools(shop_api) -> None:
    from .conftest import make_token

    ctx = ToolContext(Viewer(owner="user:user-1", access_token=make_token(), user_id="user-1"), "r")
    model = ScriptedModel([text_turn("Hi!")])
    await run(ChatAgent(model, ToolRunner(shop_api), PROMPTS, 5), ctx=ctx)
    assert model.calls[0]["messages"][0]["content"] == "CUSTOMER PROMPT"
    assert "get_order" in {t["function"]["name"] for t in model.calls[0]["tools"]}
