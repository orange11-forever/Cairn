"""Short-lived device codes stay in memory and are bound to one browser and session."""

from __future__ import annotations

import hashlib
import hmac
import secrets
import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal
from uuid import UUID

from fastapi import Request, Response
from pydantic import SecretStr
from sqlalchemy.orm import Session

from cairn_api.auth.csrf import require_mutation_csrf
from cairn_api.auth.dependencies import get_audit_context, get_request_settings
from cairn_api.auth.oauth_claims import browser_cookie_name
from cairn_api.auth.oauth_providers import HttpOAuthProvider, ProviderIdentity
from cairn_api.auth.oauth_schemas import OAuthStartRequest
from cairn_api.auth.oauth_service import ATTEMPT_TTL, OAuthService, StartedAttempt
from cairn_api.auth.router import require_login_origin
from cairn_api.auth.security import digest_token
from cairn_api.auth.service import AuthService
from cairn_api.errors import ApiProblem
from cairn_api.workspace.github import DeviceCode, github_problem
from cairn_api.workspace.schemas import GitHubDeviceResult, GitHubDeviceStarted

if TYPE_CHECKING:
    from cairn_api.workspace.local import DesktopWorkspace

DEVICE_COOKIE = "cairn_github_device"


def _digest_cookie_value(value: str) -> bytes:
    if value.isascii():
        return digest_token(value)
    return hashlib.sha256(b"non-ascii:" + value.encode("utf-8")).digest()


def _cookie_digest(value: str | None) -> bytes | None:
    if not value:
        return None
    return _digest_cookie_value(value)


def _digest_matches(actual: bytes | None, expected: bytes | None) -> bool:
    if actual is None or expected is None:
        return actual is expected
    return hmac.compare_digest(actual, expected)


@dataclass
class DeviceAttempt:
    intent: Literal["login", "link", "repositories"]
    browser: str
    session_digest: bytes | None
    login_browser_digest: bytes | None
    user_id: UUID | None
    code: DeviceCode
    started: StartedAttempt | None
    expires_at: float
    next_poll: float
    interval: int
    result: GitHubDeviceResult | None = None


class DeviceAuthorizations:
    def __init__(self) -> None:
        self.attempts: dict[str, DeviceAttempt] = {}
        self.last_start: dict[bytes, float] = {}
        self._starting: set[bytes] = set()
        self._polling: set[str] = set()

    def start(
        self,
        workspace: DesktopWorkspace,
        intent: Literal["login", "link", "repositories"],
        request: Request,
        response: Response,
        session: Session,
    ) -> GitHubDeviceStarted:
        settings = get_request_settings(request)
        require_login_origin(request, settings)
        github = workspace.github
        if github is None:
            raise github_problem(
                "provider_not_configured",
                "此安装包尚未配置 Cairn GitHub 授权应用，请联系发布方",
                503,
            )
        token = request.cookies.get(settings.session_cookie_name)
        login_browser = request.cookies.get(browser_cookie_name(settings.session_cookie_name))
        user_id = None
        if intent != "login":
            require_mutation_csrf(request)
            identity = AuthService(session, settings).restore(
                session_token=token, audit=None
            )
            user_id = identity.user.id
        now = time.monotonic()
        rate_key = _digest_cookie_value(token or login_browser or "anonymous")
        with workspace.lock:
            self.attempts = {
                key: value for key, value in self.attempts.items() if value.expires_at > now
            }
            self.last_start = {
                key: value for key, value in self.last_start.items() if value + 15 > now
            }
            if (
                rate_key in self.last_start
                or rate_key in self._starting
                or len(self.attempts) + len(self._starting) >= 64
            ):
                raise github_problem("github_rate_limited", "授权请求过于频繁，请稍后再试", 429)
            self._starting.add(rate_key)
        try:
            started = None
            if intent != "repositories":
                started = OAuthService(session, settings).start(
                    provider="github",
                    adapter=HttpOAuthProvider("github", github.client_id, ""),
                    payload=OAuthStartRequest(intent=intent),
                    session_token=token,
                    audit=get_audit_context(request),
                    login_browser=login_browser,
                )
            code = github.start(repositories=intent == "repositories")
            lifetime = min(code.expires_in, ATTEMPT_TTL)
            browser, attempt_id = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
            previous = request.cookies.get(DEVICE_COOKIE)
            completed_at = time.monotonic()
            with workspace.lock:
                self.attempts = {
                    key: value for key, value in self.attempts.items() if value.browser != previous
                }
                self.attempts[attempt_id] = DeviceAttempt(
                    intent,
                    browser,
                    _cookie_digest(token),
                    _cookie_digest(login_browser),
                    user_id,
                    code,
                    started,
                    completed_at + lifetime,
                    completed_at + code.interval,
                    code.interval,
                )
                self.last_start[rate_key] = completed_at
        finally:
            with workspace.lock:
                self._starting.discard(rate_key)
        response.set_cookie(
            DEVICE_COOKIE,
            browser,
            max_age=lifetime,
            path="/api/v1/desktop/github",
            httponly=True,
            secure=settings.session_cookie_secure,
            samesite="strict",
        )
        return GitHubDeviceStarted(
            attempt_id=attempt_id,
            user_code=code.user_code,
            expires_in=lifetime,
            interval=code.interval,
        )

    def _attempt(self, attempt_id: str, request: Request, session: Session) -> DeviceAttempt:
        settings = get_request_settings(request)
        require_login_origin(request, settings)
        attempt = self.attempts.get(attempt_id)
        browser = request.cookies.get(DEVICE_COOKIE, "")
        if (
            attempt is None
            or attempt.expires_at <= time.monotonic()
            or not browser.isascii()
            or not hmac.compare_digest(attempt.browser, browser)
        ):
            raise github_problem(
                "github_authorization_expired", "授权请求无效或已过期，请重新发起", 400
            )
        token = request.cookies.get(settings.session_cookie_name)
        if not _digest_matches(_cookie_digest(token), attempt.session_digest):
            raise github_problem(
                "session_changed", "当前登录状态已改变，请重新发起 GitHub 授权", 409
            )
        if attempt.intent != "login":
            require_mutation_csrf(request)
            identity = AuthService(session, settings).restore(
                session_token=token, audit=None
            )
            if identity.user.id != attempt.user_id:
                raise github_problem("session_changed", "当前登录状态已改变，请重新授权", 409)
        elif not _digest_matches(
            _cookie_digest(request.cookies.get(browser_cookie_name(settings.session_cookie_name))),
            attempt.login_browser_digest,
        ):
            raise github_problem("session_changed", "登录页面已重置，请重新发起 GitHub 授权", 409)
        return attempt

    def poll(
        self, workspace: DesktopWorkspace, attempt_id: str, request: Request, session: Session
    ) -> GitHubDeviceResult:
        with workspace.lock:
            attempt = self._attempt(attempt_id, request, session)
            if attempt.result:
                return attempt.result
            now = time.monotonic()
            if now < attempt.next_poll or attempt_id in self._polling:
                return GitHubDeviceResult(status="pending", interval=attempt.interval)
            github = workspace.github
            assert github is not None
            device_code = attempt.code.device_code.get_secret_value()
            intent = attempt.intent
            user_id = attempt.user_id
            started = attempt.started
            self._polling.add(attempt_id)
        try:
            result = github.poll(device_code)
            if isinstance(result, str):
                with workspace.lock:
                    current = self.attempts.get(attempt_id)
                    if current is None or current is not attempt:
                        raise github_problem(
                            "github_authorization_expired", "授权请求无效或已过期，请重新发起", 400
                        )
                    if result == "slow_down":
                        current.interval += 5
                    current.next_poll = time.monotonic() + current.interval
                    return GitHubDeviceResult(status="pending", interval=current.interval)
            account = github.account(result.access_token.get_secret_value())
            settings = get_request_settings(request)
            if intent == "repositories":
                assert user_id is not None
                with workspace.lock:
                    if self.attempts.get(attempt_id) is not attempt:
                        raise github_problem(
                            "github_authorization_expired", "授权请求无效或已过期，请重新发起", 400
                        )
                    if attempt.result:
                        return attempt.result
                    workspace.connect(user_id, account, result)
                    attempt.result = GitHubDeviceResult(status="connected", account=account)
                    # Erase provider verification material after its one successful use.
                    attempt.code = attempt.code.model_copy(update={"device_code": SecretStr("")})
                    return attempt.result
            with workspace.lock:
                if self.attempts.get(attempt_id) is not attempt:
                    raise github_problem(
                        "github_authorization_expired", "授权请求无效或已过期，请重新发起", 400
                    )
                if attempt.result:
                    return attempt.result
            assert started is not None
            service = OAuthService(session, settings)
            login_browser = request.cookies.get(
                browser_cookie_name(settings.session_cookie_name)
            )
            consumed = service.consume(
                provider="github",
                client_id=github.client_id,
                state=started.state,
                browser=started.browser,
                login_browser=login_browser,
            )
            token = request.cookies.get(settings.session_cookie_name)
            service.validate_callback_session(consumed, token)
            service.finish(
                provider="github",
                adapter=HttpOAuthProvider("github", github.client_id, ""),
                attempt=consumed,
                remote=ProviderIdentity(str(account.id), account.login),
                session_token=token,
                audit=get_audit_context(request),
                login_browser=login_browser,
            )
            outcome: Literal["linked", "login_ready"] = (
                "linked" if intent == "link" else "login_ready"
            )
            with workspace.lock:
                attempt.result = GitHubDeviceResult(status=outcome, account=account)
                # Erase provider verification material after its one successful use.
                attempt.code = attempt.code.model_copy(update={"device_code": SecretStr("")})
                return attempt.result
        except ApiProblem:
            with workspace.lock:
                self.attempts.pop(attempt_id, None)
            raise
        finally:
            with workspace.lock:
                self._polling.discard(attempt_id)

    def cancel(
        self, workspace: DesktopWorkspace, attempt_id: str, request: Request, session: Session
    ) -> None:
        with workspace.lock:
            attempt = self._attempt(attempt_id, request, session)
            if attempt.result is not None:
                raise github_problem(
                    "github_authorization_completed",
                    "授权已完成，请刷新状态；如需移除仓库授权，请清除本机仓库授权",
                    409,
                )
            self.attempts.pop(attempt_id, None)
