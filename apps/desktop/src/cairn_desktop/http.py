"""The native shell's capability is required even for loopback requests."""

import hmac
from typing import cast
from urllib.parse import urlsplit

from cairn_api.errors import error_response
from cairn_api.middleware import new_request_id
from starlette.datastructures import Headers
from starlette.requests import Request
from starlette.types import ASGIApp, Message, Receive, Scope, Send


class DesktopAccess:
    def __init__(self, app: ASGIApp, *, origin: str, token: str) -> None:
        self.app = app
        self.origin = origin
        self.host = urlsplit(origin).netloc
        self.cookie = f"cairn_desktop_{urlsplit(origin).port}"
        self.token = token

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            await self.app(scope, receive, send)
            return
        if scope["type"] != "http":
            await send({"type": "websocket.close", "code": 1008})
            return
        headers = Headers(scope=scope)
        supplied = headers.get("x-cairn-desktop") or Request(scope).cookies.get(self.cookie, "")
        authorized = (
            headers.get("host") == self.host
            and headers.get("origin", self.origin) == self.origin
            and headers.get("sec-fetch-site") != "cross-site"
            and hmac.compare_digest(supplied.encode(), self.token.encode())
        )
        if not authorized:
            raw_state = scope.get("state")
            raw_request_id = (
                cast(dict[object, object], raw_state).get("request_id")
                if isinstance(raw_state, dict)
                else None
            )
            trace_id = (
                raw_request_id
                if isinstance(raw_request_id, str) and raw_request_id
                else new_request_id()
            )
            response = error_response(
                status_code=403,
                code="desktop_access_denied",
                message="仅允许本机 Cairn 应用访问",
                trace_id=trace_id,
            )
            response.headers.update(
                {
                    "Cache-Control": "no-store",
                    "Referrer-Policy": "no-referrer",
                    "X-Content-Type-Options": "nosniff",
                }
            )
            await response(scope, receive, send)
            return

        async def secured_send(message: Message) -> None:
            if message["type"] == "http.response.start":
                existing_headers = list(
                    cast(list[tuple[bytes, bytes]], message.get("headers", []))
                )
                message["headers"] = [
                    *existing_headers,
                    (b"referrer-policy", b"no-referrer"),
                    (b"x-content-type-options", b"nosniff"),
                ]
            await send(message)

        await self.app(scope, receive, secured_send)
