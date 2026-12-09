import json
from urllib.parse import parse_qs

import httpx
import pytest
from cairn_api.errors import ApiProblem


def test_device_login_and_repository_grants_request_separate_scopes() -> None:
    from cairn_api.workspace.github import GitHubClient

    scopes: list[list[str]] = []

    def upstream(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://github.com/login/device/code"
        scopes.append(parse_qs(request.content.decode(), keep_blank_values=True)["scope"])
        return httpx.Response(
            200,
            json={
                "device_code": "secret-device",
                "user_code": "ABCD-EFGH",
                "verification_uri": "https://github.com/login/device",
                "interval": 5,
                "expires_in": 900,
            },
        )

    client = GitHubClient("cairn-test", transport=httpx.MockTransport(upstream))
    login = client.start(repositories=False)
    repos = client.start(repositories=True)
    assert login.user_code == repos.user_code == "ABCD-EFGH"
    assert scopes == [[""], ["repo"]]


def test_device_poll_pending_slow_down_and_access_denied_are_distinct() -> None:
    from cairn_api.workspace.github import GitHubClient

    replies = iter(
        [{"error": "authorization_pending"}, {"error": "slow_down"}, {"error": "access_denied"}]
    )
    client = GitHubClient(
        "cairn-test",
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json=next(replies))),
    )
    assert client.poll("secret-device") == "pending"
    assert client.poll("secret-device") == "slow_down"
    with pytest.raises(ApiProblem) as failure:
        client.poll("secret-device")
    assert failure.value.code == "github_authorization_denied"


@pytest.mark.parametrize(
    "response",
    [
        {
            "device_code": "secret",
            "user_code": "ABCD-EFGH",
            "verification_uri": "https://evil.test/",
            "interval": 5,
            "expires_in": 900,
        },
        {"access_token": "secret", "token_type": "mac", "scope": "repo"},
    ],
)
def test_invalid_upstream_cannot_redirect_users_or_expose_tokens(
    response: dict[str, object],
) -> None:
    from cairn_api.workspace.github import GitHubClient

    client = GitHubClient(
        "cairn-test", transport=httpx.MockTransport(lambda _: httpx.Response(200, json=response))
    )
    with pytest.raises(ApiProblem) as failure:
        if "device_code" in response:
            client.start(repositories=False)
        else:
            client.poll("secret-device")
    assert failure.value.code == "github_invalid_response"
    assert "secret" not in str(failure.value)


def test_repository_listing_keeps_permission_and_pagination_and_ignores_upstream_urls() -> None:
    from cairn_api.workspace.github import GitHubClient

    def upstream(request: httpx.Request) -> httpx.Response:
        assert request.url.params["page"] == "2"
        assert request.headers["Authorization"] == "Bearer secret-token"
        return httpx.Response(
            200,
            json=[
                {
                    "id": 42,
                    "full_name": "octo/project",
                    "private": True,
                    "default_branch": "main",
                    "permissions": {"pull": True, "push": False},
                    "clone_url": "https://evil.test/token",
                    "html_url": "https://evil.test/",
                }
            ],
        )

    page = GitHubClient("cairn-test", transport=httpx.MockTransport(upstream)).repositories(
        "secret-token", 2
    )
    assert page.items[0].full_name == "octo/project"
    assert page.items[0].can_push is False
    assert page.items[0].url == "https://github.com/octo/project"
    assert page.next_page is None
    assert "secret-token" not in page.model_dump_json()


@pytest.mark.parametrize(
    "status,code",
    [
        (401, "github_credentials_invalid"),
        (403, "github_permission_denied"),
        (404, "github_repository_unavailable"),
        (429, "github_rate_limited"),
        (500, "github_unavailable"),
    ],
)
def test_upstream_errors_preserve_actionable_category_without_response_body(
    status: int, code: str
) -> None:
    from cairn_api.workspace.github import GitHubClient

    client = GitHubClient(
        "cairn-test",
        transport=httpx.MockTransport(
            lambda _: httpx.Response(status, text=json.dumps({"token": "never-echo"}))
        ),
    )
    with pytest.raises(ApiProblem) as failure:
        client.repository("secret-token", 42)
    assert failure.value.code == code
    assert "never-echo" not in str(failure.value)


def _device_request(
    *,
    cookie_header: bytes | None = None,
    origin: str = "http://localhost:5500",
) -> object:
    from types import SimpleNamespace

    from cairn_api.settings import Settings
    from fastapi import Request

    settings = Settings(app_url=origin, _env_file=None)  # pyright: ignore[reportCallIssue]
    headers: list[tuple[bytes, bytes]] = [(b"origin", origin.encode("ascii"))]
    if cookie_header is not None:
        headers.append((b"cookie", cookie_header))
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/v1/desktop/github/device",
            "headers": headers,
            "client": ("127.0.0.1", 50000),
            "app": SimpleNamespace(state=SimpleNamespace(settings=settings)),
        }
    )


def test_device_start_handles_non_ascii_cookies_without_unicode_encode_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import threading
    from types import SimpleNamespace
    from typing import cast
    from unittest.mock import MagicMock

    from cairn_api.auth.oauth_service import OAuthService
    from cairn_api.workspace.device import DeviceAuthorizations
    from cairn_api.workspace.local import DesktopWorkspace
    from fastapi import Request, Response
    from sqlalchemy.orm import Session

    devices = DeviceAuthorizations()
    workspace = cast(
        DesktopWorkspace,
        SimpleNamespace(lock=threading.Lock(), github=SimpleNamespace(client_id="cairn-test")),
    )
    session = MagicMock(spec=Session)

    def fake_oauth_start(
        _self: OAuthService,
        *,
        session_token: str | None,
        login_browser: str | None = None,
        **_kwargs: object,
    ) -> object:
        if session_token:
            raise ApiProblem(status_code=409, code="session_changed", message="session changed")
        if login_browser is None or not login_browser.isascii():
            raise ApiProblem(status_code=409, code="session_changed", message="login reset")
        raise AssertionError("unexpected call")

    monkeypatch.setattr(OAuthService, "start", fake_oauth_start)

    for cookie_header in (b"cairn_session=\xe9", b"cairn_session_browser=\xe9"):
        request = cast(Request, _device_request(cookie_header=cookie_header))
        with pytest.raises(ApiProblem) as failure:
            devices.start(workspace, "login", request, Response(), session)
        assert failure.value.status_code == 409
        assert failure.value.code == "session_changed"


def test_device_attempt_rejects_non_ascii_session_browser_and_device_cookies_cleanly() -> None:
    import time
    from typing import cast
    from unittest.mock import MagicMock

    from cairn_api.auth.security import digest_token
    from cairn_api.workspace.device import DEVICE_COOKIE, DeviceAttempt, DeviceAuthorizations
    from cairn_api.workspace.github import DeviceCode
    from fastapi import Request
    from pydantic import SecretStr
    from sqlalchemy.orm import Session

    devices = DeviceAuthorizations()
    attempt_id = "attempt-non-ascii"
    devices.attempts[attempt_id] = DeviceAttempt(
        intent="login",
        browser="valid-device-browser",
        session_digest=None,
        login_browser_digest=digest_token("valid-login-browser"),
        user_id=None,
        code=DeviceCode(
            device_code=SecretStr("secret-device"),
            user_code="ABCD-EFGH",
            verification_uri="https://github.com/login/device",
            interval=5,
            expires_in=900,
        ),
        started=None,
        expires_at=time.monotonic() + 300,
        next_poll=0.0,
        interval=5,
    )
    session = MagicMock(spec=Session)

    bad_device_req = cast(
        Request, _device_request(cookie_header=f"{DEVICE_COOKIE}=".encode() + b"\xe9")
    )
    with pytest.raises(ApiProblem) as bad_device:
        devices._attempt(attempt_id, bad_device_req, session)  # pyright: ignore[reportPrivateUsage]
    assert bad_device.value.status_code == 400
    assert bad_device.value.code == "github_authorization_expired"

    bad_session_req = cast(
        Request,
        _device_request(
            cookie_header=(
                f"{DEVICE_COOKIE}=valid-device-browser; "
                "cairn_session_browser=valid-login-browser; "
                "cairn_session="
            ).encode()
            + b"\xe9"
        ),
    )
    with pytest.raises(ApiProblem) as bad_session:
        devices._attempt(attempt_id, bad_session_req, session)  # pyright: ignore[reportPrivateUsage]
    assert bad_session.value.status_code == 409
    assert bad_session.value.code == "session_changed"

    bad_login_browser_req = cast(
        Request,
        _device_request(
            cookie_header=(
                f"{DEVICE_COOKIE}=valid-device-browser; cairn_session_browser="
            ).encode()
            + b"\xe9"
        ),
    )
    with pytest.raises(ApiProblem) as bad_login_browser:
        devices._attempt(attempt_id, bad_login_browser_req, session)  # pyright: ignore[reportPrivateUsage]
    assert bad_login_browser.value.status_code == 409
    assert bad_login_browser.value.code == "session_changed"


def test_device_start_and_poll_do_not_hold_workspace_lock_during_github_http(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import threading
    import time
    from types import SimpleNamespace
    from typing import cast
    from unittest.mock import MagicMock, Mock
    from uuid import uuid4

    from cairn_api.auth.schemas import IdentityContextResponse, UserResponse
    from cairn_api.auth.security import digest_token
    from cairn_api.auth.service import AuthService
    from cairn_api.authorization.types import MembershipRole
    from cairn_api.organizations.schemas import MembershipResponse, OrganizationResponse
    from cairn_api.workspace.device import DEVICE_COOKIE, DeviceAuthorizations
    from cairn_api.workspace.github import DeviceCode, GitHubToken
    from cairn_api.workspace.local import DesktopWorkspace
    from cairn_api.workspace.schemas import GitHubAccount
    from fastapi import Request, Response
    from pydantic import SecretStr
    from sqlalchemy.orm import Session

    lock = threading.Lock()
    lock_free_during_calls: list[tuple[str, bool]] = []
    connected: list[tuple[object, object, object]] = []

    def check_lock_free(stage: str) -> None:
        acquired = lock.acquire(blocking=False)
        if acquired:
            lock.release()
        lock_free_during_calls.append((stage, acquired))

    class FakeGitHub:
        client_id = "cairn-test"

        def start(self, *, repositories: bool) -> DeviceCode:
            assert repositories is True
            check_lock_free("start")
            return DeviceCode(
                device_code=SecretStr("secret-device"),
                user_code="ABCD-EFGH",
                verification_uri="https://github.com/login/device",
                interval=5,
                expires_in=300,
            )

        def poll(self, _device_code: str) -> GitHubToken:
            check_lock_free("poll")
            return GitHubToken(
                access_token=SecretStr("gho_secret"), token_type="bearer", scope="repo"
            )

        def account(self, _token: str) -> GitHubAccount:
            check_lock_free("account")
            return GitHubAccount(id=7, login="octocat")

    def fake_connect(user_id: object, account: object, token: object) -> None:
        connected.append((user_id, account, token))

    workspace = cast(
        DesktopWorkspace,
        SimpleNamespace(
            lock=lock,
            github=FakeGitHub(),
            connect=fake_connect,
        ),
    )
    user_id = uuid4()
    identity = IdentityContextResponse(
        user=UserResponse(id=user_id, email="dev@example.com", display_name="Dev"),
        organization=OrganizationResponse(id=uuid4(), slug="org", name="Org"),
        membership=MembershipResponse(id=uuid4(), role=MembershipRole.OWNER),
        csrf_token="csrf",
    )
    monkeypatch.setattr("cairn_api.workspace.device.require_mutation_csrf", Mock())
    monkeypatch.setattr(AuthService, "restore", Mock(return_value=identity))

    devices = DeviceAuthorizations()
    session = MagicMock(spec=Session)
    start_req = cast(Request, _device_request(cookie_header=b"cairn_session=tok-1"))
    started = devices.start(workspace, "repositories", start_req, Response(), session)

    attempt = devices.attempts[started.attempt_id]
    attempt.next_poll = time.monotonic() - 1
    assert attempt.session_digest == digest_token("tok-1")
    poll_req = cast(
        Request,
        _device_request(
            cookie_header=f"{DEVICE_COOKIE}={attempt.browser}; cairn_session=tok-1".encode()
        ),
    )
    polled = devices.poll(workspace, started.attempt_id, poll_req, session)

    assert polled.status == "connected"
    assert len(connected) == 1
    assert lock_free_during_calls == [("start", True), ("poll", True), ("account", True)]
