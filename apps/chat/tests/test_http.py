import openai
import pytest

from .conftest import ORIGIN, ScriptedModel, build_client, make_token, parse_sse, text_turn, tool_turn

HEADERS = {"X-Requested-With": "XMLHttpRequest", "Origin": ORIGIN}


def chat(client, message="Do you have totes?", conversation_id=None, headers=None, cookies=None):
    body = {"message": message}
    if conversation_id:
        body["conversationId"] = conversation_id
    if cookies:
        client.cookies.update(cookies)
    return client.post("/api/v1/chat", json=body, headers={**HEADERS, **(headers or {})})


def test_guest_chat_streams_and_sets_an_anonymous_session(shop_api, redis) -> None:
    client = build_client(ScriptedModel([text_turn("Hello! How can I help?")]), shop_api, redis)
    res = chat(client)
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("text/event-stream")
    cookie = res.headers["set-cookie"]
    assert "chat_session=" in cookie and "HttpOnly" in cookie and "Path=/api/v1/chat" in cookie and "samesite=lax" in cookie.lower()
    events = parse_sse(res.text)
    assert events[0][0] == "start" and events[0][1]["isNew"] is True
    assert "".join(d["text"] for e, d in events if e == "delta") == "Hello! How can I help?"
    assert events[-1] == ("done", {})


def test_conversation_continues_for_its_owner_only(shop_api, redis) -> None:
    model = ScriptedModel([text_turn("First."), text_turn("Second."), text_turn("Stranger.")])
    client = build_client(model, shop_api, redis)
    first = chat(client, "hi")
    conv_id = parse_sse(first.text)[0][1]["conversationId"]

    second = chat(client, "again", conversation_id=conv_id)  # same cookie jar
    assert parse_sse(second.text)[0][1] == {"conversationId": conv_id, "isNew": False}
    assert [m["content"] for m in model.calls[1]["messages"][1:]] == ["hi", "First.", "again"]

    stranger = build_client(model, shop_api, redis)  # different browser, no cookie
    third = chat(stranger, "let me in", conversation_id=conv_id)
    start = parse_sse(third.text)[0][1]
    assert start["isNew"] is True and start["conversationId"] != conv_id
    assert [m["content"] for m in model.calls[2]["messages"][1:]] == ["let me in"]


def test_signed_in_conversation_is_not_shared_with_the_guest_session(shop_api, redis) -> None:
    model = ScriptedModel([text_turn("Guest hi."), text_turn("Customer hi.")])
    client = build_client(model, shop_api, redis)
    conv_id = parse_sse(chat(client, "hi").text)[0][1]["conversationId"]
    res = chat(client, "hi", conversation_id=conv_id, headers={"Authorization": f"Bearer {make_token()}"})
    assert parse_sse(res.text)[0][1]["isNew"] is True


def test_customer_order_question_runs_the_order_tool_with_their_token(shop_api, fake_api, redis) -> None:
    model = ScriptedModel([tool_turn(("get_order", {"order_number": "ORD-7KQ29XHM"})), text_turn("It is awaiting payment.")])
    client = build_client(model, shop_api, redis)
    res = chat(client, "Where is ORD-7KQ29XHM?", headers={"Authorization": f"Bearer {make_token()}"})
    events = parse_sse(res.text)
    assert ("status", {"tool": "get_order", "label": "Looking up your order…"}) in events
    sent = fake_api.requests[0].headers["authorization"]
    assert sent.startswith("Bearer ") and len(sent) > 50  # the customer's own JWT, passed on
    assert "set-cookie" not in res.headers  # customers need no anonymous session


def test_expired_token_is_401_token_expired_so_the_widget_can_refresh(shop_api, redis) -> None:
    client = build_client(ScriptedModel([]), shop_api, redis)
    res = chat(client, headers={"Authorization": f"Bearer {make_token(exp_in=-5)}"})
    assert res.status_code == 401
    assert res.json()["error"]["code"] == "TOKEN_EXPIRED"
    assert res.json()["error"]["requestId"]


@pytest.mark.parametrize(
    "headers,code",
    [({"X-Requested-With": ""}, 403), ({"Origin": "https://evil.example"}, 403)],
)
def test_csrf_checks(shop_api, redis, headers, code) -> None:
    client = build_client(ScriptedModel([]), shop_api, redis)
    res = client.post("/api/v1/chat", json={"message": "hi"}, headers={**HEADERS, **headers})
    assert res.status_code == code and res.json()["error"]["code"] == "FORBIDDEN"


def test_validation(shop_api, redis) -> None:
    client = build_client(ScriptedModel([]), shop_api, redis, chat_max_message_chars=100)
    assert chat(client, "x" * 101).json()["error"]["code"] == "VALIDATION_FAILED"
    assert chat(client, "   ").status_code == 400
    res = client.post("/api/v1/chat", json={"message": "hi", "role": "system"}, headers=HEADERS)
    assert res.status_code == 400


def test_rate_limit(shop_api, redis) -> None:
    client = build_client(ScriptedModel([text_turn("a"), text_turn("b")]), shop_api, redis, chat_rate_limit_max=2)
    assert chat(client).status_code == 200
    assert chat(client).status_code == 200
    res = chat(client)
    assert res.status_code == 429
    assert res.json()["error"]["code"] == "RATE_LIMITED"
    assert int(res.headers["retry-after"]) > 0


def test_one_reply_at_a_time_per_conversation(shop_api, redis) -> None:
    import asyncio

    client = build_client(ScriptedModel([text_turn("First."), text_turn("x")]), shop_api, redis)
    conv_id = parse_sse(chat(client, "hi").text)[0][1]["conversationId"]
    asyncio.run(redis.set(f"chat:lock:{conv_id}", "someone-else"))
    res = chat(client, "again", conversation_id=conv_id)
    assert res.status_code == 409 and res.json()["error"]["code"] == "REQUEST_IN_PROGRESS"


def test_provider_failure_sends_a_polite_error_and_keeps_history_unchanged(shop_api, redis) -> None:
    import httpx

    failure = openai.APIConnectionError(request=httpx.Request("POST", "https://api.openai.com/v1/chat/completions"))
    model = ScriptedModel([text_turn("First."), failure, text_turn("Back again.")])
    client = build_client(model, shop_api, redis)
    conv_id = parse_sse(chat(client, "hi").text)[0][1]["conversationId"]

    events = parse_sse(chat(client, "are you there?", conversation_id=conv_id).text)
    assert events[-1][0] == "error"
    assert events[-1][1]["code"] == "ASSISTANT_UNAVAILABLE" and "try again" in events[-1][1]["message"]

    chat(client, "retry", conversation_id=conv_id)
    # The failed turn was not saved: the history is "hi" / "First." / "retry".
    assert [m["content"] for m in model.calls[2]["messages"][1:]] == ["hi", "First.", "retry"]


def test_redis_down_fails_closed(shop_api) -> None:
    from redis.asyncio import Redis

    dead = Redis.from_url("redis://127.0.0.1:1/0", socket_connect_timeout=0.2, socket_timeout=0.2)
    client = build_client(ScriptedModel([]), shop_api, dead)
    res = chat(client)
    assert res.status_code == 503 and res.json()["error"]["code"] == "DEPENDENCY_UNAVAILABLE"


def test_health_and_ready(shop_api, redis) -> None:
    client = build_client(ScriptedModel([]), shop_api, redis)
    with client:
        assert client.get("/health").json() == {"status": "ok"}
        assert client.get("/ready").status_code == 200
        res = client.get("/nope")
        assert res.status_code == 404 and res.json()["error"]["code"] == "NOT_FOUND"
        assert res.headers["x-request-id"]


def test_request_id_is_passed_on_to_the_api(shop_api, fake_api, redis) -> None:
    model = ScriptedModel([tool_turn(("get_product", {"slug": "canvas-tote"})), text_turn("Done.")])
    client = build_client(model, shop_api, redis)
    res = chat(client, headers={"X-Request-Id": "trace-123"})
    assert res.headers["x-request-id"] == "trace-123"
    assert fake_api.requests[0].headers["x-request-id"] == "trace-123"
