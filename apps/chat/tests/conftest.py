"""Shared fakes: an RSA key pair and token minting, a scripted chat model, an
in-memory Redis (fakeredis) and a fake Node API (httpx.MockTransport)."""

from __future__ import annotations

import base64
import json
import time
from collections.abc import AsyncIterator
from typing import Any

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fakeredis import FakeAsyncRedis
from fastapi.testclient import TestClient

from app.api_client import ShopApi
from app.auth import TokenVerifier
from app.config import Settings
from app.llm import LlmEvent, TextDelta, ToolCall, ToolCalls, TurnEnd
from app.main import ChatDeps, create_app

ISSUER, AUDIENCE = "shop-api", "shop"
ORIGIN = "http://localhost:3000"

_private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PRIVATE_PEM = _private.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
PUBLIC_PEM = _private.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)


def make_token(sub: str = "user-1", *, exp_in: int = 900, issuer: str = ISSUER, audience: str = AUDIENCE, key: Any = PRIVATE_PEM, alg: str = "RS256") -> str:
    now = int(time.time())
    return jwt.encode({"sub": sub, "role": "CUSTOMER", "iss": issuer, "aud": audience, "iat": now, "exp": now + exp_in}, key, algorithm=alg)


def make_settings(**overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "redis_url": "redis://localhost:6379/15",
        "app_origin": ORIGIN,
        "jwt_public_key_base64": base64.b64encode(PUBLIC_PEM).decode(),
        "openai_secret_key": "test-key",
        "cookie_secure": False,
        "chat_rate_limit_max": 20,
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)  # type: ignore[call-arg]


class ScriptedModel:
    """Plays back one scripted turn per call. A turn is a list of events, or an Exception to raise."""

    def __init__(self, turns: list[list[LlmEvent] | Exception]):
        self.turns = list(turns)
        self.calls: list[dict[str, Any]] = []

    async def stream_turn(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None) -> AsyncIterator[LlmEvent]:
        self.calls.append({"messages": [dict(m) for m in messages], "tools": tools})
        if not self.turns:
            raise AssertionError("ScriptedModel: no more scripted turns")
        turn = self.turns.pop(0)
        if isinstance(turn, Exception):
            raise turn
        for event in turn:
            yield event


def text_turn(text: str, finish: str = "stop") -> list[LlmEvent]:
    return [TextDelta(text[: len(text) // 2]), TextDelta(text[len(text) // 2 :]), TurnEnd(finish, {"inputTokens": 100, "outputTokens": 20})]


def tool_turn(*calls: tuple[str, dict[str, Any]], text: str = "") -> list[LlmEvent]:
    events: list[LlmEvent] = [TextDelta(text)] if text else []
    events.append(ToolCalls([ToolCall(f"call_{i}", name, json.dumps(args)) for i, (name, args) in enumerate(calls)]))
    events.append(TurnEnd("tool_calls", {"inputTokens": 100, "outputTokens": 10}))
    return events


PRODUCT = {
    "id": "p1",
    "slug": "canvas-tote",
    "name": "Canvas Tote",
    "description": "Heavy cotton canvas tote with an inside pocket.",
    "category": {"id": "c1", "slug": "bags", "name": "Bags"},
    "images": [{"url": "https://example.com/x.jpg", "alt": "x"}],
    "options": [{"name": "Colour", "values": ["Natural", "Navy"]}],
    "priceRange": {"minCents": 2499, "maxCents": 2499},
    "variants": [
        {"id": "v1", "sku": "TOTE-NAT", "options": {"Colour": "Natural"}, "priceCents": 2499, "compareAtPriceCents": None, "inStock": True, "lowStock": False},
        {"id": "v2", "sku": "TOTE-NVY", "options": {"Colour": "Navy"}, "priceCents": 2499, "compareAtPriceCents": None, "inStock": False, "lowStock": False},
    ],
}

ORDER = {
    "orderNumber": "ORD-7KQ29XHM",
    "status": "PENDING_PAYMENT",
    "email": "secret@example.com",
    "currency": "USD",
    "isGuest": False,
    "items": [{"variantId": "v1", "productId": "p1", "productName": "Canvas Tote", "variantLabel": "Natural", "sku": "TOTE-NAT", "unitPriceCents": 2499, "quantity": 2, "lineTotalCents": 4998}],
    "shippingAddress": {"name": "Jo Doe", "line1": "1 Secret Street", "line2": None, "city": "Springfield", "region": None, "postalCode": "12345", "country": "US"},
    "phone": "+1 555 0100",
    "subtotalCents": 4998,
    "shippingCents": 500,
    "taxCents": 0,
    "totalCents": 5498,
    "reservationExpiresAt": "2026-12-22T12:15:00.000Z",
    "createdAt": "2026-12-22T12:00:00.000Z",
    "paidAt": None,
    "fulfilledAt": None,
    "deliveredAt": None,
    "cancelledAt": None,
    "refundedAt": None,
    "timeline": [],
}


class FakeShopApi:
    """Answers like the Node API. Records every request; enforces order ownership via the token."""

    def __init__(self, owner_sub: str = "user-1"):
        self.requests: list[httpx.Request] = []
        self.owner_sub = owner_sub
        self.fail_with: int | None = None

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.fail_with:
            return httpx.Response(self.fail_with, json={"error": {"code": "INTERNAL_ERROR", "message": "x", "requestId": "r"}})
        path = request.url.path
        auth = request.headers.get("authorization")
        sub = None
        if auth:
            sub = jwt.decode(auth.split(" ", 1)[1], PUBLIC_PEM, algorithms=["RS256"], audience=AUDIENCE, issuer=ISSUER)["sub"]
        if path == "/api/v1/products":
            q = request.url.params.get("q")
            items = [] if q and "tote" not in q.lower() else [
                {"id": "p1", "slug": "canvas-tote", "name": "Canvas Tote", "category": {"slug": "bags", "name": "Bags"}, "image": None, "inStock": True, "priceRange": {"minCents": 2499, "maxCents": 2499}}
            ]
            return httpx.Response(200, json={"items": items, "page": 1, "limit": 8, "hasMore": False})
        if path == "/api/v1/products/canvas-tote":
            return httpx.Response(200, json={"product": PRODUCT})
        if path.startswith("/api/v1/products/"):
            return httpx.Response(404, json={"error": {"code": "PRODUCT_NOT_FOUND", "message": "Product not found.", "requestId": "r"}})
        if path == "/api/v1/orders":
            if not sub:
                return httpx.Response(401, json={"error": {"code": "UNAUTHORIZED", "message": "x", "requestId": "r"}})
            items = [{"orderNumber": ORDER["orderNumber"], "status": "PENDING_PAYMENT", "currency": "USD", "totalCents": 5498, "itemCount": 2, "createdAt": ORDER["createdAt"]}] if sub == self.owner_sub else []
            return httpx.Response(200, json={"items": items, "page": 1, "limit": 10, "hasMore": False})
        if path.startswith("/api/v1/orders/"):
            if path.endswith(ORDER["orderNumber"]) and sub == self.owner_sub:
                return httpx.Response(200, json={"order": ORDER})
            return httpx.Response(404, json={"error": {"code": "ORDER_NOT_FOUND", "message": "Order not found.", "requestId": "r"}})
        return httpx.Response(404, json={"error": {"code": "NOT_FOUND", "message": "x", "requestId": "r"}})


@pytest.fixture
def fake_api() -> FakeShopApi:
    return FakeShopApi()


@pytest.fixture
def shop_api(fake_api: FakeShopApi) -> ShopApi:
    return ShopApi(httpx.AsyncClient(base_url="http://api.test", transport=httpx.MockTransport(fake_api.handler)))


@pytest.fixture
def redis() -> FakeAsyncRedis:
    return FakeAsyncRedis(decode_responses=True)


def build_client(model: ScriptedModel, shop_api: ShopApi, redis: Any, **settings: Any) -> TestClient:
    s = make_settings(**settings)
    deps = ChatDeps(settings=s, redis=redis, model=model, api=shop_api, verifier=TokenVerifier(PUBLIC_PEM, ISSUER, AUDIENCE))
    client = TestClient(create_app(deps))
    client.__enter__()  # runs the app's startup (lifespan)
    return client


def parse_sse(text: str) -> list[tuple[str, dict[str, Any]]]:
    events = []
    for block in text.strip().split("\n\n"):
        lines = dict(line.split(": ", 1) for line in block.splitlines() if ": " in line)
        events.append((lines["event"], json.loads(lines["data"])))
    return events
