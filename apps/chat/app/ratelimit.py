"""Chat rate limit (architecture §11): N messages per window per user, or per
client IP for guests. Redis INCR + EXPIRE, a fixed window.

Fails CLOSED: if Redis cannot be reached the message is refused, because every
message costs money at the LLM provider (risk R1).
"""

from __future__ import annotations

import logging

from redis.asyncio import Redis
from redis.exceptions import RedisError

from .errors import RateLimitedError, ServiceUnavailableError

log = logging.getLogger("chat.ratelimit")


class ChatRateLimiter:
    def __init__(self, redis: Redis, limit: int, window_seconds: int):
        self._redis = redis
        self._limit = limit
        self._window = window_seconds

    async def hit(self, key: str) -> None:
        redis_key = f"rl:chat:{key}"
        try:
            async with self._redis.pipeline(transaction=True) as pipe:
                pipe.incr(redis_key)
                pipe.expire(redis_key, self._window, nx=True)
                pipe.ttl(redis_key)
                count, _, ttl = await pipe.execute()
        except RedisError as e:
            log.error("rate limiter unavailable; refusing chat message", exc_info=e)
            raise ServiceUnavailableError() from e
        if int(count) > self._limit:
            raise RateLimitedError(max(int(ttl), 1))
