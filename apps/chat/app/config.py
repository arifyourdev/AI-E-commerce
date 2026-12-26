"""Settings, validated once at startup (architecture §12: pydantic-settings).

Values come from the environment, falling back to the repository's root
`.env` (shared with the Node API, so JWT_*, REDIS_URL, APP_ORIGIN and the
order settings are configured once). Unknown variables are ignored. The
process refuses to start if a required value is missing or invalid.
"""

from __future__ import annotations

import base64
from functools import cached_property
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

#: <repo>/.env when running from the repository (apps/chat/app/config.py → <repo>).
#: In a container the path is shallower and the file absent; values come from the environment.
_parents = Path(__file__).resolve().parents
ROOT_ENV_FILE = (_parents[3] / ".env") if len(_parents) > 3 else Path(".env")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ROOT_ENV_FILE, env_file_encoding="utf-8", extra="ignore")

    # --- process ---------------------------------------------------------------
    #: 127.0.0.1 locally; 0.0.0.0 in a container (set in compose.yaml).
    chat_host: str = "127.0.0.1"
    chat_port: int = Field(default=8000, ge=1, le=65535)
    log_level: Literal["debug", "info", "warning", "error", "critical", "trace", "fatal", "warn", "silent"] = "info"
    #: Reverse-proxy hops to trust for X-Forwarded-For (1 behind nginx or the Next.js dev rewrite).
    chat_trust_proxy: int = Field(default=0, ge=0, le=5)

    # --- shared with the Node API ---------------------------------------------
    redis_url: str
    #: Public origin of the shop; the only Origin accepted on POST /chat (CSRF).
    app_origin: str
    #: RS256 public key (base64-encoded PEM) used to verify access tokens. The
    #: chat service never sees the private key, so it cannot mint tokens.
    jwt_public_key_base64: str = Field(min_length=1)
    jwt_issuer: str = "shop-api"
    jwt_audience: str = "shop"
    cookie_secure: bool = True
    #: Shown in the store policies the bot may quote.
    shipping_flat_cents: int = Field(default=500, ge=0)
    tax_rate_bps: int = Field(default=0, ge=0)
    order_reservation_minutes: int = Field(default=15, ge=1)

    # --- the Node API (tools) --------------------------------------------------
    #: Where tool calls go. Internal address: the chat service calls the API directly.
    chat_api_base_url: str = "http://localhost:4000"
    chat_api_timeout_seconds: float = Field(default=5.0, gt=0, le=30)

    # --- OpenAI (requirements A10, changed in Module 9) ------------------------
    openai_secret_key: SecretStr
    openai_model: str = "gpt-5.4-mini"
    #: Chat Completions rejects function tools combined with reasoning on the
    #: GPT-5.x models, so the default is "none" (see docs/13 A-M9-3).
    openai_reasoning_effort: Literal["none", "minimal", "low", "medium", "high", "xhigh"] = "none"
    openai_timeout_seconds: float = Field(default=30.0, gt=0, le=120)
    #: Cap on each model reply (risk R1: per-message cost).
    chat_max_output_tokens: int = Field(default=1200, ge=200, le=8000)

    # --- limits (architecture §11) --------------------------------------------
    chat_rate_limit_max: int = Field(default=20, ge=1)
    chat_rate_limit_window_seconds: int = Field(default=600, ge=1)
    chat_max_message_chars: int = Field(default=2000, ge=100, le=10_000)
    #: Conversation history kept in Redis for this long after the last message.
    chat_history_ttl_seconds: int = Field(default=24 * 60 * 60, ge=60)
    #: Earlier exchanges beyond this many user turns are dropped from the history sent to the model.
    chat_max_history_turns: int = Field(default=12, ge=1, le=100)
    #: Tool rounds per message; the last round is answered without tools.
    chat_max_tool_rounds: int = Field(default=5, ge=1, le=10)

    @field_validator("app_origin", "chat_api_base_url")
    @classmethod
    def _strip_trailing_slash(cls, v: str) -> str:
        return v.rstrip("/")

    @field_validator("redis_url")
    @classmethod
    def _prefer_ipv4_loopback(cls, v: str) -> str:
        # On Windows "localhost" resolves to ::1 first; the compose Redis listens
        # on 127.0.0.1 only, and redis-py waits out the IPv6 attempt instead of
        # falling back (ioredis in the Node API falls back by itself).
        return v.replace("://localhost:", "://127.0.0.1:", 1)

    @cached_property
    def jwt_public_key_pem(self) -> bytes:
        try:
            pem = base64.b64decode(self.jwt_public_key_base64, validate=True)
        except ValueError as e:  # binascii.Error is a ValueError
            raise ValueError("JWT_PUBLIC_KEY_BASE64 is not valid base64") from e
        if b"BEGIN PUBLIC KEY" not in pem:
            raise ValueError("JWT_PUBLIC_KEY_BASE64 does not contain a PEM public key")
        return pem


def load_settings() -> Settings:
    settings = Settings()  # type: ignore[call-arg]  # values come from the environment
    _ = settings.jwt_public_key_pem  # fail at startup, not on the first signed-in request
    return settings
