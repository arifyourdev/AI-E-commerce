import json

from app.auth import Viewer
from app.tools import CUSTOMER_TOOLS, GUEST_TOOLS, ToolContext, ToolRunner, tools_for

from .conftest import make_token

GUEST = ToolContext(Viewer(owner="anon:x"), "req-1")


def customer(sub: str = "user-1") -> ToolContext:
    return ToolContext(Viewer(owner=f"user:{sub}", access_token=make_token(sub), user_id=sub), "req-1")


def names(tools: list[dict]) -> set[str]:
    return {t["function"]["name"] for t in tools}


def test_guests_are_never_given_order_tools() -> None:
    assert names(tools_for(GUEST.viewer)) == {"search_products", "get_product"}
    assert names(tools_for(customer().viewer)) == {"search_products", "get_product", "get_my_orders", "get_order"}


def test_tool_schemas_are_strict() -> None:
    for t in CUSTOMER_TOOLS + GUEST_TOOLS:
        params = t["function"]["parameters"]
        assert t["function"]["strict"] is True
        assert params["additionalProperties"] is False
        assert set(params["required"]) == set(params["properties"])


async def test_guest_cannot_call_an_order_tool_even_if_the_model_tries(shop_api, fake_api) -> None:
    result = await ToolRunner(shop_api).run("get_my_orders", "{}", GUEST)
    assert result.is_error
    assert fake_api.requests == []


async def test_search_passes_filters_in_cents_and_trims_results(shop_api, fake_api) -> None:
    args = {"query": "tote", "category": "Bags", "min_price_dollars": 30, "max_price_dollars": 10, "sort": "price_asc"}
    result = await ToolRunner(shop_api).run("search_products", json.dumps(args), GUEST)
    assert not result.is_error
    params = fake_api.requests[0].url.params
    assert params["q"] == "tote" and params["category"] == "bags"
    assert (params["minPrice"], params["maxPrice"]) == ("1000", "3000")  # swapped into order, in cents
    assert "authorization" not in fake_api.requests[0].headers  # guests never send a token
    data = json.loads(result.content)
    assert data["results"][0] == {"name": "Canvas Tote", "slug": "canvas-tote", "url": "/products/canvas-tote", "category": "Bags", "price": "$24.99", "inStock": True}


async def test_one_letter_query_is_dropped_rather_than_failing(shop_api, fake_api) -> None:
    result = await ToolRunner(shop_api).run("search_products", json.dumps({"query": "a", "category": None, "min_price_dollars": None, "max_price_dollars": None, "sort": None}), GUEST)
    assert not result.is_error
    assert "q" not in fake_api.requests[0].url.params


async def test_invalid_arguments_return_an_error_without_calling_the_api(shop_api, fake_api) -> None:
    runner = ToolRunner(shop_api)
    assert (await runner.run("get_product", "{not json", GUEST)).is_error
    assert (await runner.run("get_product", json.dumps({"slug": "../../admin"}), GUEST)).is_error
    assert (await runner.run("search_products", json.dumps({"query": "x", "extra": 1}), GUEST)).is_error
    assert fake_api.requests == []


async def test_product_detail_has_variants_and_stock(shop_api) -> None:
    result = await ToolRunner(shop_api).run("get_product", json.dumps({"slug": "/products/canvas-tote"}), GUEST)
    data = json.loads(result.content)
    assert data["options"] == {"Colour": ["Natural", "Navy"]}
    assert [v["inStock"] for v in data["variants"]] == [True, False]
    assert "images" not in data


async def test_unknown_product_is_a_helpful_error(shop_api) -> None:
    result = await ToolRunner(shop_api).run("get_product", json.dumps({"slug": "nope"}), GUEST)
    assert result.is_error and "search_products" in result.content


async def test_order_detail_leaves_out_personal_data(shop_api, fake_api) -> None:
    result = await ToolRunner(shop_api).run("get_order", json.dumps({"order_number": "ord-7kq29xhm"}), customer())
    assert not result.is_error
    assert fake_api.requests[0].headers["authorization"].startswith("Bearer ")
    text = result.content
    for secret in ("secret@example.com", "Secret Street", "Springfield", "12345", "555 0100", "Jo Doe"):
        assert secret not in text
    data = json.loads(text)
    assert data["total"] == "$54.98" and data["items"][0]["quantity"] == 2


async def test_someone_elses_order_looks_like_no_order(shop_api) -> None:
    result = await ToolRunner(shop_api).run("get_order", json.dumps({"order_number": "ORD-7KQ29XHM"}), customer("intruder"))
    assert result.is_error and "/orders/lookup" in result.content


async def test_my_orders_uses_the_users_token(shop_api, fake_api) -> None:
    result = await ToolRunner(shop_api).run("get_my_orders", "{}", customer())
    data = json.loads(result.content)
    assert data["orders"][0]["orderNumber"] == "ORD-7KQ29XHM"
    assert fake_api.requests[0].url.params["limit"] == "10"


async def test_api_down_becomes_an_error_result_not_an_exception(shop_api, fake_api) -> None:
    fake_api.fail_with = 503
    result = await ToolRunner(shop_api).run("get_product", json.dumps({"slug": "canvas-tote"}), GUEST)
    assert result.is_error and "not responding" in result.content
