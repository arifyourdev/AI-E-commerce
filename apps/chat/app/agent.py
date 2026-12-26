"""The conversation loop for one customer message (architecture §6.3):

    system prompt + history + new message
      → model turn (streamed)          text goes to the browser as it arrives
      → tool calls?  run them (API)    status events tell the browser what is happening
      → next model turn …              at most `max_tool_rounds` rounds; the last
                                       round is answered WITHOUT tools, so a
                                       reply always ends in text

Nothing is saved here: the caller saves the new messages only if the whole
turn succeeded, so a failed turn leaves the history exactly as it was and the
customer can simply ask again.
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

from .conversation import Message
from .llm import ChatModel, TextDelta, ToolCalls, TurnEnd
from .tools import ToolContext, ToolRunner, tools_for

log = logging.getLogger("chat.agent")

#: Shown when the reply was cut off by the output limit.
TRUNCATED_NOTE = "\n\n(My reply was cut short. Ask me to continue if you need more.)"
#: Shown when the provider's safety filter stopped the reply.
FILTERED_REPLY = "Sorry, I can't help with that. Is there something about our products or your orders I can help with?"

TOOL_STATUS = {
    "search_products": "Searching the catalog…",
    "get_product": "Checking product details…",
    "get_my_orders": "Looking up your orders…",
    "get_order": "Looking up your order…",
}


@dataclass(frozen=True, slots=True)
class Delta:
    text: str


@dataclass(frozen=True, slots=True)
class Status:
    tool: str
    label: str


AgentEvent = Delta | Status


@dataclass
class TurnOutcome:
    """Filled in while the turn runs; read by the caller afterwards."""

    new_messages: list[Message] = field(default_factory=list)
    usage: dict[str, int] = field(default_factory=lambda: {"inputTokens": 0, "outputTokens": 0, "cachedTokens": 0})
    tool_calls: int = 0
    rounds: int = 0


class ChatAgent:
    def __init__(self, model: ChatModel, tools: ToolRunner, system_prompts: dict[str, str], max_tool_rounds: int):
        self._model = model
        self._tools = tools
        self._prompts = system_prompts
        self._max_rounds = max_tool_rounds

    async def reply(self, history: list[Message], user_text: str, ctx: ToolContext, outcome: TurnOutcome) -> AsyncIterator[AgentEvent]:
        system = self._prompts["customer" if ctx.viewer.signed_in else "guest"]
        tool_defs = tools_for(ctx.viewer)
        outcome.new_messages.append({"role": "user", "content": user_text})

        for round_no in range(self._max_rounds + 1):
            outcome.rounds = round_no + 1
            final_round = round_no == self._max_rounds
            messages: list[dict[str, Any]] = [{"role": "developer", "content": system}, *history, *outcome.new_messages]
            if final_round:
                # Out of tool rounds: answer with what has been found so far.
                messages.append({"role": "developer", "content": "Answer the customer now with the information you already have. Do not call tools."})

            text_parts: list[str] = []
            calls = []
            finish: str | None = None
            async for event in self._model.stream_turn(messages, None if final_round else tool_defs):
                if isinstance(event, TextDelta):
                    text_parts.append(event.text)
                    yield Delta(event.text)
                elif isinstance(event, ToolCalls):
                    calls = event.calls
                elif isinstance(event, TurnEnd):
                    finish = event.finish_reason
                    for k, v in event.usage.items():
                        outcome.usage[k] = outcome.usage.get(k, 0) + v

            text = "".join(text_parts)
            if finish == "content_filter":
                yield Delta(FILTERED_REPLY if not text else "\n\n" + FILTERED_REPLY)
                outcome.new_messages.append({"role": "assistant", "content": (text + "\n\n" + FILTERED_REPLY).strip()})
                return
            if finish == "length" or not calls:
                if finish == "length":
                    yield Delta(TRUNCATED_NOTE)
                    text += TRUNCATED_NOTE
                # A truncated turn may hold half-written tool calls: never run them.
                outcome.new_messages.append({"role": "assistant", "content": text})
                return

            outcome.new_messages.append(
                {
                    "role": "assistant",
                    "content": text or None,
                    "tool_calls": [{"id": c.id, "type": "function", "function": {"name": c.name, "arguments": c.arguments}} for c in calls],
                }
            )
            for c in calls:
                yield Status(c.name, TOOL_STATUS.get(c.name, "Working on it…"))
            results = await self._tools.run_all([(c.name, c.arguments) for c in calls], ctx)
            outcome.tool_calls += len(calls)
            for c, r in zip(calls, results, strict=True):
                if r.is_error:
                    log.info("tool %s returned an error result", c.name)
                outcome.new_messages.append({"role": "tool", "tool_call_id": c.id, "content": r.content})
            if text:
                yield Delta("\n\n")
