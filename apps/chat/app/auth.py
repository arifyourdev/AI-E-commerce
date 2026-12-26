"""Who is chatting (BOT-1, BOT-2).

A signed-in customer sends the same RS256 access token the storefront uses for
the API (`Authorization: Bearer …`). It is verified here with the PUBLIC key
only: algorithm pinned to RS256 (so "none" and HS256-with-the-public-key
tricks fail), and `exp`, `iss`, `aud` checked, exactly as the Node API does.

Guests have no token. They get an anonymous chat session: a random secret in
an httpOnly cookie scoped to /api/v1/chat. Only its hash is used as the
conversation owner, so a guest can continue their own conversation and nobody
else's.
"""

from __future__ import annotations

import hashlib
import secrets
from dataclasses import dataclass

import jwt

from .errors import UnauthorizedError

CHAT_SESSION_COOKIE = "chat_session"
CHAT_COOKIE_PATH = "/api/v1/chat"


@dataclass(frozen=True, slots=True)
class Viewer:
    """The person behind one chat request."""

    #: "user:<id>" or "anon:<sha256 of the chat session secret>".
    owner: str
    #: The user's access token, passed on to the API for tool calls; None for guests.
    access_token: str | None = None
    user_id: str | None = None

    @property
    def signed_in(self) -> bool:
        return self.user_id is not None


class TokenVerifier:
    def __init__(self, public_key_pem: bytes, issuer: str, audience: str):
        self._key = public_key_pem
        self._issuer = issuer
        self._audience = audience

    def verify(self, token: str) -> str:
        """Returns the user ID (`sub`). Raises UnauthorizedError (code TOKEN_EXPIRED when only the expiry failed)."""
        try:
            claims = jwt.decode(
                token,
                self._key,
                algorithms=["RS256"],
                issuer=self._issuer,
                audience=self._audience,
                options={"require": ["sub", "exp", "iat"]},
            )
        except jwt.ExpiredSignatureError as e:
            raise UnauthorizedError("TOKEN_EXPIRED", "The access token has expired.") from e
        except jwt.PyJWTError as e:
            raise UnauthorizedError("UNAUTHORIZED", "The access token is invalid.") from e
        sub = claims.get("sub")
        if not isinstance(sub, str) or not sub:
            raise UnauthorizedError("UNAUTHORIZED", "The access token is invalid.")
        return sub


def bearer_token(authorization: str | None) -> str | None:
    """The token from an `Authorization: Bearer …` header; None if absent. Other schemes are rejected."""
    if not authorization:
        return None
    scheme, _, token = authorization.partition(" ")
    token = token.strip()
    if scheme.lower() != "bearer" or not token:
        raise UnauthorizedError("UNAUTHORIZED", "Use an Authorization: Bearer token.")
    return token


def new_chat_session_secret() -> str:
    return secrets.token_urlsafe(32)


def guest_owner(session_secret: str) -> str:
    return "anon:" + hashlib.sha256(session_secret.encode()).hexdigest()


def is_valid_session_secret(value: str | None) -> bool:
    return value is not None and 32 <= len(value) <= 64 and all(c.isalnum() or c in "-_" for c in value)
