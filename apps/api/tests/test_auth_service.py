from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from cairn_api.auth.models import User
from cairn_api.auth.rate_limit_repository import BucketKey, BucketState
from cairn_api.auth.repository import MembershipRecord
from cairn_api.auth.security import DUMMY_PASSWORD_HASH
from cairn_api.auth.service import AuthService, RequestAuditContext
from cairn_api.errors import ApiProblem
from cairn_api.organizations.models import Membership, Organization
from cairn_api.settings import Settings
from sqlalchemy.orm import Session

AUDIT = RequestAuditContext(trace_id="req-login", ip="198.51.100.7", user_agent="test")
NOW = datetime(2026, 8, 5, tzinfo=UTC)


def test_restore_rejects_non_ascii_session_tokens_as_invalid() -> None:
    session = MagicMock(spec=Session)
    service = AuthService(
        session,
        Settings(_env_file=None),  # pyright: ignore[reportCallIssue]
    )

    with pytest.raises(ApiProblem) as raised:
        service.restore(
            session_token="\N{LATIN SMALL LETTER E WITH ACUTE}",
            audit=RequestAuditContext(trace_id="req-cookie", ip=None, user_agent=None),
        )

    assert raised.value.status_code == 401
    assert raised.value.code == "session_invalid"
    session.begin.assert_not_called()


def test_blocked_login_skips_user_and_password_lookup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from cairn_api.auth import rate_limit_repository, service

    session = MagicMock(spec=Session)
    blocked = BucketState("email", b"e" * 32, 5, NOW, NOW + timedelta(minutes=10))
    monkeypatch.setattr(
        rate_limit_repository.RateLimitRepository,
        "lock_buckets",
        MagicMock(return_value={BucketKey("email", b"e" * 32): blocked}),
    )
    user_lookup = session.scalar
    password_check = MagicMock()
    monkeypatch.setattr(service, "verify_password", password_check)
    monkeypatch.setattr(service, "add_audit_log", MagicMock())

    with pytest.raises(ApiProblem) as raised:
        AuthService(session, Settings(_env_file=None)).login(  # pyright: ignore[reportCallIssue]
            email="blocked@example.com",
            password="wrong",
            audit=AUDIT,
            client_ip="198.51.100.7",
            now=lambda: NOW,
        )

    assert raised.value.status_code == 429
    assert raised.value.headers == {"Retry-After": "600"}
    user_lookup.assert_not_called()
    password_check.assert_not_called()


def test_unknown_user_uses_dummy_hash_and_records_both_failure_buckets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from cairn_api.auth import rate_limit_repository, service

    session = MagicMock(spec=Session)
    monkeypatch.setattr(rate_limit_repository.RateLimitRepository, "lock_buckets", MagicMock(return_value={}))
    session.scalar.return_value = None
    password_check = MagicMock(return_value=False)
    monkeypatch.setattr(service, "verify_password", password_check)
    recorded: list[BucketKey] = []

    def record_failure(_session: Session, key: BucketKey, *, now: datetime) -> BucketState:
        recorded.append(key)
        return BucketState(key.bucket_type, key.key_digest, 1, now, None)

    monkeypatch.setattr(rate_limit_repository.RateLimitRepository, "record_failure", record_failure)
    monkeypatch.setattr(service, "add_audit_log", MagicMock())

    with pytest.raises(ApiProblem) as raised:
        AuthService(session, Settings(_env_file=None)).login(  # pyright: ignore[reportCallIssue]
            email="unknown@example.com",
            password="wrong",
            audit=AUDIT,
            client_ip="198.51.100.7",
            now=lambda: NOW,
        )

    assert raised.value.code == "invalid_credentials"
    password_check.assert_called_once_with("wrong", DUMMY_PASSWORD_HASH)
    assert [key.bucket_type for key in recorded] == ["email", "ip"]


def test_successful_login_clears_email_bucket_only(monkeypatch: pytest.MonkeyPatch) -> None:
    from cairn_api.auth import rate_limit_repository, service

    session = MagicMock(spec=Session)
    user = User(
        id=uuid4(),
        email="user@example.com",
        normalized_email="user@example.com",
        password_hash="digest",
        is_active=True,
    )
    organization = Organization(id=uuid4(), slug="test-org", name="Test Org")
    membership = Membership(id=uuid4(), org_id=organization.id, user_id=user.id, role="owner")
    monkeypatch.setattr(rate_limit_repository.RateLimitRepository, "lock_buckets", MagicMock(return_value={}))
    session.scalar.return_value = user
    monkeypatch.setattr(service, "verify_password", MagicMock(return_value=True))
    monkeypatch.setattr(
        service,
        "get_memberships_for_user",
        MagicMock(return_value=[MembershipRecord(membership, organization)]),
    )
    clear_email = MagicMock()
    monkeypatch.setattr(rate_limit_repository.RateLimitRepository, "clear_email_bucket", clear_email)
    monkeypatch.setattr(service, "add_audit_log", MagicMock())

    result = AuthService(session, Settings(_env_file=None)).login(  # pyright: ignore[reportCallIssue]
        email="user@example.com",
        password="correct",
        audit=AUDIT,
        client_ip="198.51.100.7",
        now=lambda: NOW,
    )

    assert result.identity.user.email == "user@example.com"
    clear_email.assert_called_once()
    assert clear_email.call_args.args[1] != b""


def test_get_current_identity_validates_read_only_without_audit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace
    from unittest.mock import Mock

    from cairn_api.auth.dependencies import get_current_identity
    from fastapi import Request

    settings = Settings(_env_file=None)  # pyright: ignore[reportCallIssue]
    session = MagicMock(spec=Session)
    restore_calls: list[dict[str, object]] = []
    expected = Mock()

    def fake_restore(
        _self: AuthService, *, session_token: str | None, audit: object
    ) -> object:
        restore_calls.append({"session_token": session_token, "audit": audit})
        return expected

    monkeypatch.setattr(AuthService, "restore", fake_restore)
    request = Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/v1/projects",
            "headers": [(b"cookie", f"{settings.session_cookie_name}=tok-123".encode())],
            "app": SimpleNamespace(state=SimpleNamespace(settings=settings)),
        }
    )

    result = get_current_identity(request, session)

    assert result is expected
    assert restore_calls == [{"session_token": "tok-123", "audit": None}]


def test_coding_router_authorize_validates_read_only_without_audit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace
    from typing import Any, cast
    from unittest.mock import Mock
    from uuid import uuid4

    from cairn_api.auth.schemas import IdentityContextResponse, UserResponse
    from cairn_api.authorization.policy import AuthorizationPolicy
    from cairn_api.authorization.types import MembershipRole
    from cairn_api.knowledge import assistant_repository
    from cairn_api.knowledge.answer_models import AnswerModelOption, ConfiguredAnswerModel
    from cairn_api.organizations.schemas import MembershipResponse, OrganizationResponse
    from cairn_api.workspace import coding_router
    from cairn_api.workspace.coding_schemas import CodingStart
    from fastapi import Request

    settings = Settings(_env_file=None)  # pyright: ignore[reportCallIssue]
    project_id = uuid4()
    identity = IdentityContextResponse(
        user=UserResponse(id=uuid4(), email="dev@example.com", display_name="Dev"),
        organization=OrganizationResponse(id=uuid4(), slug="org", name="Org"),
        membership=MembershipResponse(id=uuid4(), role=MembershipRole.OWNER),
        csrf_token="csrf",
    )
    restore_audits: list[object] = []

    def fake_restore(_self: AuthService, *, session_token: str | None, audit: object) -> IdentityContextResponse:
        assert session_token == "tok-coding"
        restore_audits.append(audit)
        return identity

    captured_authorize: list[Any] = []

    class FakeRunner:
        def start(self, *_args: object, **kwargs: object) -> object:
            captured_authorize.append(kwargs["authorize"])
            return SimpleNamespace(ok=True)

    session = MagicMock(spec=Session)
    worker_session = MagicMock(spec=Session)
    worker_session.__enter__.return_value = worker_session
    database = SimpleNamespace(session_factory=lambda: worker_session)
    request = Request(
        {
            "type": "http",
            "method": "POST",
            "path": f"/api/v1/desktop/projects/{project_id}/coding-runs",
            "headers": [(b"cookie", f"{settings.session_cookie_name}=tok-coding".encode())],
            "app": SimpleNamespace(state=SimpleNamespace(settings=settings, database=database)),
        }
    )
    assistant = SimpleNamespace(id=None, name="岑宁", model_id="m1")
    provider = SimpleNamespace(coding_step=Mock(return_value=None))
    models = {
        "m1": ConfiguredAnswerModel(
            info=AnswerModelOption(id="m1", name="Model", model="m", protocol="openai-responses"),
            provider=cast(Any, provider),
        )
    }

    monkeypatch.setattr(AuthService, "restore", fake_restore)
    monkeypatch.setattr(AuthorizationPolicy, "require_project", Mock())
    monkeypatch.setattr(assistant_repository, "guidance", Mock(return_value=(assistant, None)))
    monkeypatch.setattr(coding_router, "runner", Mock(return_value=FakeRunner()))

    coding_router.start_run(
        project_id,
        CodingStart.model_validate(
            {
                "task": "Fix bug",
                "workspaceId": "a" * 64,
                "assistantRevision": 0,
                "allowWrites": True,
            }
        ),
        request,
        identity,
        session,
        cast(Any, SimpleNamespace()),
        models,
    )
    assert len(captured_authorize) == 1
    captured_authorize[0]()
    assert restore_audits == [None]


def test_oauth_identities_reads_without_for_update_locks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from datetime import UTC, datetime, timedelta
    from unittest.mock import Mock
    from uuid import uuid4

    from cairn_api.auth import oauth_service
    from cairn_api.auth.models import AuthSession, User
    from cairn_api.auth.oauth_service import OAuthService
    from cairn_api.auth.repository import SessionRecord
    from cairn_api.auth.security import derive_csrf_token, digest_token
    from cairn_api.organizations.models import Membership, Organization

    settings = Settings(_env_file=None)  # pyright: ignore[reportCallIssue]
    token = "valid-session-token"
    csrf = derive_csrf_token(token, settings.csrf_secret.encode("utf-8"))
    now = datetime.now(UTC)
    org = Organization(id=uuid4(), slug="org", name="Org")
    user = User(id=uuid4(), email="u@example.com", is_active=True, password_hash="hashed")
    membership = Membership(id=uuid4(), org_id=org.id, user_id=user.id, role="member")
    auth_session = AuthSession(
        id=uuid4(),
        org_id=org.id,
        user_id=user.id,
        token_digest=digest_token(token),
        csrf_digest=digest_token(csrf),
        expires_at=now + timedelta(hours=1),
        created_at=now,
    )
    record = SessionRecord(auth_session, user, membership, org)
    session = MagicMock(spec=Session)
    session.scalars.return_value.all.return_value = []
    monkeypatch.setattr(oauth_service, "get_session_record", Mock(return_value=record))

    response = OAuthService(session, settings).identities(token)

    assert response.password_available is True
    assert response.identities == []
    session.scalar.assert_not_called()
