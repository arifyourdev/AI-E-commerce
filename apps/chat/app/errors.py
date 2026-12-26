"""The API's error format, shared with the Node API (architecture §9):

    { "error": { "code", "message", "details"?, "requestId" } }
"""

from __future__ import annotations

from typing import Any


class AppError(Exception):
    """An error reported on purpose. Anything else is a bug and becomes a 500."""

    def __init__(self, status: int, code: str, message: str, details: Any = None, headers: dict[str, str] | None = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details
        self.headers = headers or {}


class UnauthorizedError(AppError):
    def __init__(self, code: str = "UNAUTHORIZED", message: str = "Authentication is required."):
        super().__init__(401, code, message)


class ForbiddenError(AppError):
    def __init__(self, message: str = "You do not have permission to do this."):
        super().__init__(403, "FORBIDDEN", message)


class RateLimitedError(AppError):
    def __init__(self, retry_after_seconds: int):
        super().__init__(
            429,
            "RATE_LIMITED",
            "You are sending messages too quickly. Please wait a little and try again.",
            {"retryAfterSeconds": retry_after_seconds},
            {"Retry-After": str(retry_after_seconds)},
        )


class RequestInProgressError(AppError):
    def __init__(self) -> None:
        super().__init__(409, "REQUEST_IN_PROGRESS", "The assistant is still answering your previous message.")


class ServiceUnavailableError(AppError):
    def __init__(self, code: str = "DEPENDENCY_UNAVAILABLE", message: str = "The assistant is temporarily unavailable."):
        super().__init__(503, code, message)


def error_body(code: str, message: str, request_id: str, details: Any = None) -> dict[str, Any]:
    error: dict[str, Any] = {"code": code, "message": message, "requestId": request_id}
    if details is not None:
        error["details"] = details
    return {"error": error}
