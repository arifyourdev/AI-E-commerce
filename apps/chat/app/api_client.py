"""Calls to the Node API for the bot's tools (BOT-2, requirements A16).

The chat service has NO database credentials and no special API key. It is
trusted no more than a browser (architecture §12, trust boundary 3): each call
carries the user's own access token (or none, for guests), so the API applies
exactly the authorization it applies to the storefront. The bot can therefore
never read another user's orders. Cookies are never forwarded.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import httpx


@dataclass(frozen=True, slots=True)
class ApiResponse:
    status: int
    body: Any
    #: The API's error code, e.g. "ORDER_NOT_FOUND", when status >= 400.
    error_code: str | None = None


class ApiUnavailableError(Exception):
    """The API could not be reached or answered with a 5xx."""


class ShopApi:
    def __init__(self, client: httpx.AsyncClient):
        self._client = client

    async def get(self, path: str, *, params: dict[str, Any] | None = None, access_token: str | None = None, request_id: str | None = None) -> ApiResponse:
        headers = {"Accept": "application/json"}
        if access_token:
            headers["Authorization"] = f"Bearer {access_token}"
        if request_id:
            headers["X-Request-Id"] = request_id
        clean = {k: v for k, v in (params or {}).items() if v is not None}
        try:
            res = await self._client.get(f"/api/v1{path}", params=clean, headers=headers)
        except httpx.HTTPError as e:
            raise ApiUnavailableError(str(e)) from e
        if res.status_code >= 500:
            raise ApiUnavailableError(f"API answered HTTP {res.status_code}")
        try:
            body = res.json()
        except ValueError:
            body = None
        code = None
        if res.status_code >= 400 and isinstance(body, dict):
            code = (body.get("error") or {}).get("code")
        return ApiResponse(res.status_code, body, code)


def create_api_http_client(base_url: str, timeout_seconds: float) -> httpx.AsyncClient:
    return httpx.AsyncClient(base_url=base_url, timeout=timeout_seconds, follow_redirects=False)
