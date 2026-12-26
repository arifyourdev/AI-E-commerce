"""HTTP entry point of the chat service.

    POST /api/v1/chat   {conversationId?, message}  → text/event-stream
    GET  /health        process is alive
    GET  /ready         Redis answers

The browser reaches it on the shop's own origin: nginx routes /api/v1/chat
here in production, and the Next.js dev server rewrites it in development.

SSE events (one JSON object per `data:` line):
    start   {conversationId, isNew}
    status  {tool, label}          a tool is running ("Searching the catalog…")
    delta   {text}                 reply text, in order
    done    {}
    error   {code, message}        the reply failed; message is safe to show (BOT-5)

Errors found BEFORE the stream starts (validation, auth, CSRF, rate limit)
are ordinary JSON responses in the API's error format.
"""

from __future__ import annotations

import json
import logging
import re
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import openai
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from redis.asyncio import Redis
from starlette.exceptions import HTTPException as StarletteHTTPException

from .agent import ChatAgent, Delta, Status, TurnOutcome
from .api_client import ShopApi, create_api_http_client
from .auth import (
    CHAT_COOKIE_PATH,
    CHAT_SESSION_COOKIE,
    TokenVerifier,
    Viewer,
    bearer_token,
    guest_owner,
    is_valid_session_secret,
    new_chat_session_secret,
)
from .config import Settings, load_settings
from .conversation import ConversationStore
from .errors import AppError, ForbiddenError, error_body
from .llm import ChatModel, OpenAIChatModel
from .logging_setup import request_id_var, setup_logging
from .prompts import build_system_prompts
from .ratelimit import ChatRateLimiter
from .tools import ToolContext, ToolRunner

log = logging.getLogger("chat.http")

REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
FALLBACK_MESSAGE = "Sorry, I'm having trouble answering right now. Please try again in a moment."


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    conversationId: str | None = Field(default=None, max_length=64)
    message: str = Field(min_length=1)


@dataclass
class ChatDeps:
    settings: Settings
    redis: Redis
    model: ChatModel
    api: ShopApi
    verifier: TokenVerifier


def sse(event: str, data: dict[str, Any]) -> bytes:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False, separators=(',', ':'))}\n\n".encode()


def client_ip(request: Request, trust_proxy: int) -> str:
    """The client IP: the n-th address from the right of X-Forwarded-For when n proxies are trusted."""
    direct = request.client.host if request.client else "unknown"
    if trust_proxy <= 0:
        return direct
    hops = [h.strip() for h in request.headers.get("x-forwarded-for", "").split(",") if h.strip()]
    return hops[-trust_proxy] if len(hops) >= trust_proxy else (hops[0] if hops else direct)


def create_app(deps: ChatDeps | None = None) -> FastAPI:
    """Builds the app. Tests pass their own deps (fake model, fake Redis, mock API)."""

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        owned: list[Any] = []
        d = deps
        if d is None:
            settings = load_settings()
            setup_logging(settings.log_level)
            redis = Redis.from_url(settings.redis_url, decode_responses=True, socket_timeout=2, socket_connect_timeout=2)
            api_http = create_api_http_client(settings.chat_api_base_url, settings.chat_api_timeout_seconds)
            oai = openai.AsyncOpenAI(api_key=settings.openai_secret_key.get_secret_value(), timeout=settings.openai_timeout_seconds, max_retries=1)
            owned += [redis, api_http, oai]
            d = ChatDeps(
                settings=settings,
                redis=redis,
                model=OpenAIChatModel(oai, settings.openai_model, settings.openai_reasoning_effort, settings.chat_max_output_tokens),
                api=ShopApi(api_http),
                verifier=TokenVerifier(settings.jwt_public_key_pem, settings.jwt_issuer, settings.jwt_audience),
            )
            log.info("chat service starting", extra={"model": settings.openai_model, "apiBaseUrl": settings.chat_api_base_url})
        s = d.settings
        app.state.deps = d
        app.state.store = ConversationStore(d.redis, s.chat_history_ttl_seconds, s.chat_max_history_turns)
        app.state.limiter = ChatRateLimiter(d.redis, s.chat_rate_limit_max, s.chat_rate_limit_window_seconds)
        app.state.agent = ChatAgent(d.model, ToolRunner(d.api), build_system_prompts(s), s.chat_max_tool_rounds)
        try:
            yield
        finally:
            for res in owned:
                close = getattr(res, "aclose", None) or getattr(res, "close", None)
                if close:
                    await close()

    app = FastAPI(title="Shop chat", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def request_context(request: Request, call_next):  # type: ignore[no-untyped-def]
        incoming = request.headers.get("x-request-id", "")
        rid = incoming if REQUEST_ID_RE.match(incoming) else str(uuid.uuid4())
        token = request_id_var.set(rid)
        request.state.request_id = rid
        started = time.perf_counter()
        try:
            response = await call_next(request)
        finally:
            request_id_var.reset(token)
        response.headers["X-Request-Id"] = rid
        response.headers["X-Content-Type-Options"] = "nosniff"
        if request.url.path not in ("/health", "/ready"):
            log.info(
                "request",
                extra={"requestId": rid, "method": request.method, "path": request.url.path, "status": response.status_code, "ms": round((time.perf_counter() - started) * 1000)},
            )
        return response

    def _json_error(request: Request, status: int, code: str, message: str, details: Any = None, headers: dict[str, str] | None = None) -> JSONResponse:
        rid = getattr(request.state, "request_id", "")
        return JSONResponse(error_body(code, message, rid, details), status_code=status, headers={"Cache-Control": "no-store", **(headers or {})})

    @app.exception_handler(AppError)
    async def _app_error(request: Request, exc: AppError) -> JSONResponse:
        log.warning("request refused", extra={"code": exc.code, "status": exc.status})
        return _json_error(request, exc.status, exc.code, exc.message, exc.details, exc.headers)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        details = [
            {"location": "body", "path": ".".join(str(p) for p in err["loc"][1:]), "message": err["msg"]}
            for err in exc.errors()
        ]
        return _json_error(request, 400, "VALIDATION_FAILED", "The request is invalid.", details)

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        if exc.status_code == 404:
            return _json_error(request, 404, "NOT_FOUND", "Not found.")
        if exc.status_code == 405:
            return _json_error(request, 405, "METHOD_NOT_ALLOWED", "Method not allowed.")
        return _json_error(request, exc.status_code, "HTTP_ERROR", str(exc.detail))

    @app.exception_handler(Exception)
    async def _unexpected(request: Request, exc: Exception) -> JSONResponse:
        log.error("unhandled error", exc_info=exc)
        return _json_error(request, 500, "INTERNAL_ERROR", "Something went wrong.")

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/ready")
    async def ready(request: Request) -> JSONResponse:
        try:
            await request.app.state.deps.redis.ping()
            return JSONResponse({"status": "ok", "checks": {"redis": "ok"}})
        except Exception:
            return JSONResponse({"status": "unavailable", "checks": {"redis": "down"}}, status_code=503)

    @app.post("/api/v1/chat")
    async def chat(request: Request, body: ChatRequest) -> Response:
        d: ChatDeps = request.app.state.deps
        s = d.settings

        # CSRF (same rules as the API's cookie routes): a custom header a
        # cross-site page cannot send, and, if present, our own Origin.
        if not request.headers.get("x-requested-with"):
            raise ForbiddenError("Missing X-Requested-With header.")
        origin = request.headers.get("origin")
        if origin is not None and origin.rstrip("/") != s.app_origin:
            raise ForbiddenError("Cross-origin request rejected.")

        message = body.message.strip()
        if not message:
            raise AppError(400, "VALIDATION_FAILED", "The request is invalid.", [{"location": "body", "path": "message", "message": "Type a message."}])
        if len(message) > s.chat_max_message_chars:
            raise AppError(
                400,
                "VALIDATION_FAILED",
                "The request is invalid.",
                [{"location": "body", "path": "message", "message": f"Keep messages under {s.chat_max_message_chars} characters."}],
            )

        # Who is asking: a verified customer, or a guest with an anonymous chat session.
        token = bearer_token(request.headers.get("authorization"))
        set_session: str | None = None
        if token:
            user_id = d.verifier.verify(token)
            viewer = Viewer(owner=f"user:{user_id}", access_token=token, user_id=user_id)
            limit_key = f"u:{user_id}"
        else:
            secret = request.cookies.get(CHAT_SESSION_COOKIE)
            if not is_valid_session_secret(secret):
                secret = set_session = new_chat_session_secret()
            viewer = Viewer(owner=guest_owner(secret))  # type: ignore[arg-type]
            limit_key = f"ip:{client_ip(request, s.chat_trust_proxy)}"

        await request.app.state.limiter.hit(limit_key)

        store: ConversationStore = request.app.state.store
        conversation = await store.open(body.conversationId, viewer.owner)
        lock = await store.lock(conversation.id)
        ctx = ToolContext(viewer=viewer, request_id=request.state.request_id)
        agent: ChatAgent = request.app.state.agent
        rid = request.state.request_id

        async def events() -> AsyncIterator[bytes]:
            outcome = TurnOutcome()
            started = time.perf_counter()
            ok = False
            try:
                yield sse("start", {"conversationId": conversation.id, "isNew": conversation.is_new})
                async for ev in agent.reply(conversation.messages, message, ctx, outcome):
                    if isinstance(ev, Delta):
                        yield sse("delta", {"text": ev.text})
                    elif isinstance(ev, Status):
                        yield sse("status", {"tool": ev.tool, "label": ev.label})
                conversation.messages.extend(outcome.new_messages)
                await store.save(conversation)
                ok = True
                yield sse("done", {})
            except openai.APIError as e:
                log.error("model provider error", extra={"requestId": rid, "errorType": type(e).__name__, "status": getattr(e, "status_code", None)})
                yield sse("error", {"code": "ASSISTANT_UNAVAILABLE", "message": FALLBACK_MESSAGE})
            except AppError as e:
                yield sse("error", {"code": e.code, "message": FALLBACK_MESSAGE})
            except Exception as e:  # never let the stream just stop (BOT-5)
                log.error("chat turn failed", exc_info=e, extra={"requestId": rid})
                yield sse("error", {"code": "INTERNAL_ERROR", "message": FALLBACK_MESSAGE})
            finally:
                await store.unlock(conversation.id, lock)
                log.info(
                    "chat turn",
                    extra={
                        "requestId": rid,
                        "ok": ok,
                        "signedIn": viewer.signed_in,
                        "newConversation": conversation.is_new,
                        "rounds": outcome.rounds,
                        "toolCalls": outcome.tool_calls,
                        "messageChars": len(message),
                        "ms": round((time.perf_counter() - started) * 1000),
                        **outcome.usage,
                    },
                )

        response = StreamingResponse(
            events(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no", "Connection": "keep-alive"},
        )
        if set_session:
            response.set_cookie(
                CHAT_SESSION_COOKIE,
                set_session,
                max_age=s.chat_history_ttl_seconds,
                path=CHAT_COOKIE_PATH,
                httponly=True,
                secure=s.cookie_secure,
                samesite="lax",
            )
        return response

    return app


app = create_app()


def run() -> None:
    import uvicorn

    settings = load_settings()
    uvicorn.run("app.main:app", host=settings.chat_host, port=settings.chat_port, proxy_headers=False, log_config=None, access_log=False)


if __name__ == "__main__":
    run()
