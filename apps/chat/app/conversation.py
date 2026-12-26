"""Conversation history, kept on the SERVER (architecture §6.3, decision D7).

The browser only ever sends its new message and an opaque conversation ID. It
cannot rewrite earlier assistant turns or tool results to steer the model.

    chat:conv:{id}  → {"owner": ..., "messages": [...]}   (expires 24 h after the last message)
    chat:lock:{id}  → set while a reply is being generated (one reply at a time)

A conversation belongs to one owner ("user:<id>" or "anon:<hash>"). An ID that
does not exist, has expired, or belongs to someone else is treated the same
way: a new conversation starts. That also covers a guest who signs in halfway:
the signed-in conversation starts fresh, with the tools a customer gets.
"""

from __future__ import annotations

import json
import secrets
from dataclasses import dataclass, field
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError

from .errors import RequestInProgressError, ServiceUnavailableError

#: One chat message in the provider's wire format (role, content, tool_calls, tool_call_id).
Message = dict[str, Any]

LOCK_TTL_SECONDS = 120


@dataclass
class Conversation:
    id: str
    owner: str
    messages: list[Message] = field(default_factory=list)
    is_new: bool = False


def new_conversation_id() -> str:
    return secrets.token_hex(16)


def is_valid_conversation_id(value: str) -> bool:
    return len(value) == 32 and all(c in "0123456789abcdef" for c in value)


def trim_history(messages: list[Message], max_user_turns: int) -> list[Message]:
    """Keeps the last `max_user_turns` exchanges. Cuts only at a user message, so
    an assistant tool call is never separated from its tool results."""
    user_indexes = [i for i, m in enumerate(messages) if m.get("role") == "user"]
    if len(user_indexes) <= max_user_turns:
        return messages
    return messages[user_indexes[-max_user_turns]:]


class ConversationStore:
    def __init__(self, redis: Redis, ttl_seconds: int, max_user_turns: int):
        self._redis = redis
        self._ttl = ttl_seconds
        self._max_turns = max_user_turns

    async def open(self, conversation_id: str | None, owner: str) -> Conversation:
        """The owner's conversation with this ID, or a new one."""
        if conversation_id and is_valid_conversation_id(conversation_id):
            raw = await self._call(self._redis.get(f"chat:conv:{conversation_id}"))
            if raw is not None:
                data = json.loads(raw)
                if data.get("owner") == owner:
                    return Conversation(conversation_id, owner, list(data.get("messages", [])))
        return Conversation(new_conversation_id(), owner, [], is_new=True)

    async def save(self, conversation: Conversation) -> None:
        conversation.messages = trim_history(conversation.messages, self._max_turns)
        payload = json.dumps({"owner": conversation.owner, "messages": conversation.messages}, separators=(",", ":"))
        await self._call(self._redis.set(f"chat:conv:{conversation.id}", payload, ex=self._ttl))

    async def lock(self, conversation_id: str) -> str:
        """One reply at a time per conversation; returns a token for unlock()."""
        token = secrets.token_hex(8)
        acquired = await self._call(self._redis.set(f"chat:lock:{conversation_id}", token, nx=True, ex=LOCK_TTL_SECONDS))
        if not acquired:
            raise RequestInProgressError()
        return token

    async def unlock(self, conversation_id: str, token: str) -> None:
        # Delete only our own lock (it may have expired and been taken by a newer request).
        key = f"chat:lock:{conversation_id}"
        try:
            if await self._redis.get(key) == token:
                await self._redis.delete(key)
        except RedisError:
            pass  # it expires on its own

    @staticmethod
    async def _call(awaitable):  # type: ignore[no-untyped-def]
        try:
            return await awaitable
        except RedisError as e:
            raise ServiceUnavailableError() from e
