"""The language model behind the bot, behind a small port so the loop (and its
tests) does not depend on one provider.

OpenAIChatModel streams one Chat Completions turn and reports:
  TextDelta  as reply text arrives,
  ToolCalls  with the complete calls at the end of a turn that wants tools,
  TurnEnd    with the finish reason and token usage.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any, Protocol

from openai import AsyncOpenAI


@dataclass(frozen=True, slots=True)
class TextDelta:
    text: str


@dataclass(frozen=True, slots=True)
class ToolCall:
    id: str
    name: str
    arguments: str


@dataclass(frozen=True, slots=True)
class ToolCalls:
    calls: list[ToolCall]


@dataclass(frozen=True, slots=True)
class TurnEnd:
    #: "stop", "tool_calls", "length", "content_filter", …
    finish_reason: str | None
    usage: dict[str, int] = field(default_factory=dict)


LlmEvent = TextDelta | ToolCalls | TurnEnd


class ChatModel(Protocol):
    def stream_turn(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None) -> AsyncIterator[LlmEvent]: ...


class OpenAIChatModel:
    def __init__(self, client: AsyncOpenAI, model: str, reasoning_effort: str, max_output_tokens: int):
        self._client = client
        self._model = model
        self._effort = reasoning_effort
        self._max_tokens = max_output_tokens

    async def stream_turn(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None) -> AsyncIterator[LlmEvent]:
        params: dict[str, Any] = {
            "model": self._model,
            "messages": messages,
            "stream": True,
            "stream_options": {"include_usage": True},
            "reasoning_effort": self._effort,
            "max_completion_tokens": self._max_tokens,
            # The tool definitions and system prompt are identical for every
            # conversation of the same kind, so they share a provider-side cache.
            "prompt_cache_key": "shop-chat-v1",
        }
        if tools:
            params["tools"] = tools
            params["parallel_tool_calls"] = True
        stream = await self._client.chat.completions.create(**params)

        # Tool calls arrive in fragments keyed by index: id and name first, then argument pieces.
        pending: dict[int, dict[str, str]] = {}
        finish_reason: str | None = None
        usage: dict[str, int] = {}
        async for chunk in stream:
            if chunk.usage is not None:
                usage = {
                    "inputTokens": chunk.usage.prompt_tokens,
                    "outputTokens": chunk.usage.completion_tokens,
                    "cachedTokens": getattr(chunk.usage.prompt_tokens_details, "cached_tokens", 0) or 0,
                }
            for choice in chunk.choices:
                delta = choice.delta
                if delta.content:
                    yield TextDelta(delta.content)
                for tc in delta.tool_calls or []:
                    slot = pending.setdefault(tc.index, {"id": "", "name": "", "arguments": ""})
                    if tc.id:
                        slot["id"] = tc.id
                    if tc.function is not None:
                        if tc.function.name:
                            slot["name"] = tc.function.name
                        if tc.function.arguments:
                            slot["arguments"] += tc.function.arguments
                if choice.finish_reason:
                    finish_reason = choice.finish_reason
        if pending:
            yield ToolCalls([ToolCall(s["id"], s["name"], s["arguments"]) for _, s in sorted(pending.items())])
        yield TurnEnd(finish_reason, usage)
