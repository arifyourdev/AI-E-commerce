"""The bot's tools (BOT-2). All read-only; each is one call to the Node API.

| Tool            | API call                        | Who gets it          |
|-----------------|---------------------------------|----------------------|
| search_products | GET /products?q&category&…      | everyone             |
| get_product     | GET /products/:slug             | everyone             |
| get_my_orders   | GET /orders (with the user JWT) | signed-in customers  |
| get_order       | GET /orders/:number (with JWT)  | signed-in customers  |

The tool list depends on who is asking: a guest's model is never told the
order tools exist, so it cannot call them (architecture §6.3).

Results are TRIMMED before they go to the model provider: names, prices,
stock flags, order status, items and totals, but never an email, shipping
address, phone number or payment detail (architecture §6.3, privacy). Every
argument is validated here before any API call, whatever the model sends.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from .api_client import ApiUnavailableError, ShopApi
from .auth import Viewer

log = logging.getLogger("chat.tools")

ORDER_NUMBER_RE = re.compile(r"^ORD-[0-9A-Z]{8}$")
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
SEARCH_LIMIT = 8
ORDERS_LIMIT = 10
DESCRIPTION_MAX_CHARS = 800


@dataclass(frozen=True, slots=True)
class ToolContext:
    viewer: Viewer
    request_id: str


# --- argument models (validated whatever the model sends) ----------------------


class _Args(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class SearchProductsArgs(_Args):
    query: str | None = Field(default=None, max_length=100)
    category: str | None = Field(default=None, max_length=120)
    min_price_dollars: float | None = Field(default=None, ge=0, le=100_000)
    max_price_dollars: float | None = Field(default=None, ge=0, le=100_000)
    sort: Literal["relevance", "newest", "price_asc", "price_desc", "name"] | None = None

    @field_validator("query")
    @classmethod
    def _query(cls, v: str | None) -> str | None:
        return v if v and len(v) >= 2 else None  # the API needs 2+ characters

    @field_validator("category")
    @classmethod
    def _category(cls, v: str | None) -> str | None:
        if not v:
            return None
        v = v.lower()
        if not SLUG_RE.match(v):
            raise ValueError("category must be a category slug such as 'bags'")
        return v


class GetProductArgs(_Args):
    slug: str = Field(min_length=1, max_length=200)

    @field_validator("slug")
    @classmethod
    def _slug(cls, v: str) -> str:
        v = v.lower().removeprefix("/products/")
        if not SLUG_RE.match(v):
            raise ValueError("slug must look like 'canvas-tote'")
        return v


class NoArgs(_Args):
    pass


class GetOrderArgs(_Args):
    order_number: str = Field(min_length=1, max_length=20)

    @field_validator("order_number")
    @classmethod
    def _number(cls, v: str) -> str:
        v = v.upper()
        if not ORDER_NUMBER_RE.match(v):
            raise ValueError("order_number must look like ORD-7KQ29XHM")
        return v


# --- definitions sent to the model (strict JSON schema) --------------------------


def _function(name: str, description: str, properties: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "strict": True,
            "parameters": {
                "type": "object",
                "properties": properties,
                "required": list(properties),
                "additionalProperties": False,
            },
        },
    }


SEARCH_PRODUCTS = _function(
    "search_products",
    "Search the shop's catalog. Returns up to 8 products with price range and whether any variant is in stock. "
    "Use get_product for sizes, colours, per-variant stock and the description. Pass null for unused filters.",
    {
        "query": {"type": ["string", "null"], "description": "Words in the product name, e.g. 'tote' or 'jacket'. At least 2 characters."},
        "category": {"type": ["string", "null"], "description": "Category slug: apparel, kitchen or bags (or a sub-category slug)."},
        "min_price_dollars": {"type": ["number", "null"]},
        "max_price_dollars": {"type": ["number", "null"]},
        "sort": {"type": ["string", "null"], "enum": ["relevance", "newest", "price_asc", "price_desc", "name", None]},
    },
)
GET_PRODUCT = _function(
    "get_product",
    "Full details of one product by its slug: description, options (e.g. sizes, colours) and each variant's price and stock.",
    {"slug": {"type": "string", "description": "The product slug from search_products, e.g. 'canvas-tote'."}},
)
GET_MY_ORDERS = _function(
    "get_my_orders",
    "The signed-in customer's 10 most recent orders: number, status, date, item count and total.",
    {},
)
GET_ORDER = _function(
    "get_order",
    "One of the signed-in customer's orders by order number: status, items, totals and status dates.",
    {"order_number": {"type": "string", "description": "Order number like ORD-7KQ29XHM."}},
)

GUEST_TOOLS = [SEARCH_PRODUCTS, GET_PRODUCT]
CUSTOMER_TOOLS = [SEARCH_PRODUCTS, GET_PRODUCT, GET_MY_ORDERS, GET_ORDER]


def tools_for(viewer: Viewer) -> list[dict[str, Any]]:
    return CUSTOMER_TOOLS if viewer.signed_in else GUEST_TOOLS


# --- helpers ----------------------------------------------------------------------


def money(cents: int | None, currency: str = "USD") -> str | None:
    if cents is None:
        return None
    return f"${cents / 100:,.2f}" if currency == "USD" else f"{cents / 100:,.2f} {currency}"


def _price_range(pr: dict[str, Any] | None) -> str | None:
    if not pr:
        return None
    lo, hi = money(pr.get("minCents")), money(pr.get("maxCents"))
    return lo if lo == hi else f"{lo} – {hi}"


def _product_summary(p: dict[str, Any]) -> dict[str, Any]:
    return {
        "name": p.get("name"),
        "slug": p.get("slug"),
        "url": f"/products/{p.get('slug')}",
        "category": (p.get("category") or {}).get("name"),
        "price": _price_range(p.get("priceRange")),
        "inStock": p.get("inStock"),
    }


def _product_detail(p: dict[str, Any]) -> dict[str, Any]:
    description = (p.get("description") or "").strip()
    if len(description) > DESCRIPTION_MAX_CHARS:
        description = description[:DESCRIPTION_MAX_CHARS].rstrip() + "…"
    return {
        "name": p.get("name"),
        "slug": p.get("slug"),
        "url": f"/products/{p.get('slug')}",
        "category": (p.get("category") or {}).get("name"),
        "description": description,
        "price": _price_range(p.get("priceRange")),
        "options": {o.get("name"): o.get("values") for o in p.get("options") or []},
        "variants": [
            {
                "options": v.get("options"),
                "price": money(v.get("priceCents")),
                "compareAtPrice": money(v.get("compareAtPriceCents")),
                "inStock": v.get("inStock"),
                "lowStock": v.get("lowStock"),
            }
            for v in p.get("variants") or []
        ],
    }


def _order_summary(o: dict[str, Any]) -> dict[str, Any]:
    currency = o.get("currency", "USD")
    return {
        "orderNumber": o.get("orderNumber"),
        "status": o.get("status"),
        "placedAt": o.get("createdAt"),
        "itemCount": o.get("itemCount"),
        "total": money(o.get("totalCents"), currency),
        "url": f"/orders/{o.get('orderNumber')}",
    }


def _order_detail(o: dict[str, Any]) -> dict[str, Any]:
    """Status, items and totals only: email, shipping address and phone are left out on purpose."""
    currency = o.get("currency", "USD")
    return {
        "orderNumber": o.get("orderNumber"),
        "status": o.get("status"),
        "placedAt": o.get("createdAt"),
        "items": [
            {
                "product": i.get("productName"),
                "variant": i.get("variantLabel") or None,
                "quantity": i.get("quantity"),
                "lineTotal": money(i.get("lineTotalCents"), currency),
            }
            for i in o.get("items") or []
        ],
        "subtotal": money(o.get("subtotalCents"), currency),
        "shipping": money(o.get("shippingCents"), currency),
        "tax": money(o.get("taxCents"), currency),
        "total": money(o.get("totalCents"), currency),
        "reservedUntil": o.get("reservationExpiresAt"),
        "paidAt": o.get("paidAt"),
        "shippedAt": o.get("fulfilledAt"),
        "deliveredAt": o.get("deliveredAt"),
        "cancelledAt": o.get("cancelledAt"),
        "refundedAt": o.get("refundedAt"),
        "url": f"/orders/{o.get('orderNumber')}",
    }


# --- running a tool -----------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class ToolResult:
    content: str
    is_error: bool = False


def _ok(data: Any) -> ToolResult:
    return ToolResult(json.dumps(data, ensure_ascii=False, separators=(",", ":")))


def _error(message: str) -> ToolResult:
    return ToolResult(json.dumps({"error": message}), is_error=True)


class ToolRunner:
    def __init__(self, api: ShopApi):
        self._api = api

    async def run(self, name: str, raw_arguments: str, ctx: ToolContext) -> ToolResult:
        allowed = {t["function"]["name"] for t in tools_for(ctx.viewer)}
        if name not in allowed:
            # Never trust the model to respect the list it was given.
            return _error(f"Unknown tool '{name}'.")
        try:
            args = json.loads(raw_arguments or "{}")
            if not isinstance(args, dict):
                raise ValueError("arguments must be a JSON object")
        except ValueError:
            return _error("The tool arguments were not valid JSON. Send a JSON object that matches the schema.")
        try:
            if name == "search_products":
                return await self._search(SearchProductsArgs.model_validate(args), ctx)
            if name == "get_product":
                return await self._product(GetProductArgs.model_validate(args), ctx)
            if name == "get_my_orders":
                NoArgs.model_validate(args)
                return await self._my_orders(ctx)
            if name == "get_order":
                return await self._order(GetOrderArgs.model_validate(args), ctx)
        except ValidationError as e:
            issues = "; ".join(f"{'.'.join(str(p) for p in err['loc']) or 'arguments'}: {err['msg']}" for err in e.errors())
            return _error(f"Invalid arguments: {issues}")
        except ApiUnavailableError as e:
            log.warning("tool %s: API unavailable: %s", name, e)
            return _error("The shop's data service is not responding right now. Apologise and suggest trying again shortly.")
        return _error(f"Unknown tool '{name}'.")

    async def run_all(self, calls: list[tuple[str, str]], ctx: ToolContext) -> list[ToolResult]:
        """Runs a turn's tool calls concurrently, keeping their order."""
        return list(await asyncio.gather(*(self.run(name, arguments, ctx) for name, arguments in calls)))

    async def _search(self, a: SearchProductsArgs, ctx: ToolContext) -> ToolResult:
        lo = round(a.min_price_dollars * 100) if a.min_price_dollars is not None else None
        hi = round(a.max_price_dollars * 100) if a.max_price_dollars is not None else None
        if lo is not None and hi is not None and lo > hi:
            lo, hi = hi, lo
        sort = a.sort if (a.sort != "relevance" or a.query) else None
        res = await self._api.get(
            "/products",
            params={"q": a.query, "category": a.category, "minPrice": lo, "maxPrice": hi, "sort": sort, "limit": SEARCH_LIMIT},
            request_id=ctx.request_id,
        )
        if res.status == 400:
            return _error("The search filters were not accepted. Try fewer or simpler filters.")
        if res.status != 200 or not isinstance(res.body, dict):
            return _error("The search failed.")
        items = [_product_summary(p) for p in res.body.get("items", [])]
        return _ok({"results": items, "moreAvailable": bool(res.body.get("hasMore"))})

    async def _product(self, a: GetProductArgs, ctx: ToolContext) -> ToolResult:
        res = await self._api.get(f"/products/{a.slug}", request_id=ctx.request_id)
        if res.status == 404:
            return _error(f"No product with slug '{a.slug}'. Use search_products to find the right slug.")
        if res.status != 200 or not isinstance(res.body, dict):
            return _error("Could not load that product.")
        return _ok(_product_detail(res.body["product"]))

    async def _my_orders(self, ctx: ToolContext) -> ToolResult:
        res = await self._api.get("/orders", params={"limit": ORDERS_LIMIT}, access_token=ctx.viewer.access_token, request_id=ctx.request_id)
        if res.status == 401:
            return _error("The customer's sign-in has expired. Ask them to refresh the page and ask again.")
        if res.status != 200 or not isinstance(res.body, dict):
            return _error("Could not load the customer's orders.")
        return _ok({"orders": [_order_summary(o) for o in res.body.get("items", [])], "moreAvailable": bool(res.body.get("hasMore"))})

    async def _order(self, a: GetOrderArgs, ctx: ToolContext) -> ToolResult:
        res = await self._api.get(f"/orders/{a.order_number}", access_token=ctx.viewer.access_token, request_id=ctx.request_id)
        if res.status == 401:
            return _error("The customer's sign-in has expired. Ask them to refresh the page and ask again.")
        if res.status == 404:
            # The API answers 404 for someone else's order too, so this reveals nothing.
            return _error(f"No order {a.order_number} on this customer's account. Orders placed as a guest are found on the order lookup page (/orders/lookup).")
        if res.status != 200 or not isinstance(res.body, dict):
            return _error("Could not load that order.")
        return _ok(_order_detail(res.body["order"]))
