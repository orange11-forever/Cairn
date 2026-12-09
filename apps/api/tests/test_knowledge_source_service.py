from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock
from uuid import UUID, uuid4

import pytest
from cairn_api.auth.schemas import IdentityContextResponse, UserResponse
from cairn_api.authorization import repository as authorization_repository
from cairn_api.authorization.types import MembershipRole, ProjectPermission
from cairn_api.errors import ApiProblem
from cairn_api.knowledge import source_service as source_service_module
from cairn_api.knowledge.source_service import KnowledgeSourceService
from cairn_api.organizations.schemas import MembershipResponse, OrganizationResponse
from sqlalchemy.orm import Session


def _identity(role: MembershipRole = MembershipRole.ADMIN) -> IdentityContextResponse:
    return IdentityContextResponse(
        user=UserResponse(id=uuid4(), email="admin@example.com", display_name="Admin"),
        organization=OrganizationResponse(id=uuid4(), slug="org", name="Org"),
        membership=MembershipResponse(id=uuid4(), role=role),
        csrf_token="csrf",
    )


def _sync_row(
    *,
    org_id: UUID,
    project_id: UUID,
    source_id: UUID,
    resource_id: UUID | None = None,
    resource_version_id: UUID | None = None,
) -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid4(),
        org_id=org_id,
        project_id=project_id,
        source_id=source_id,
        created_at=datetime(2026, 8, 21, 9, 0, tzinfo=UTC),
        resource_id=resource_id,
        resource_version_id=resource_version_id,
        trigger="manual",
        failure_code=None,
    )


def _job_row(sync_id: UUID, *, status: str = "completed") -> SimpleNamespace:
    return SimpleNamespace(
        target_id=sync_id,
        status=status,
        attempt=1,
        completed_at=datetime(2026, 8, 21, 9, 1, tzinfo=UTC),
        last_error_code=None,
        next_attempt_at=None,
    )


def test_list_syncs_batches_version_lookups_without_n_plus_one_session_get(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = MagicMock(spec=Session)
    identity = _identity(MembershipRole.OWNER)
    project_id, source_id = uuid4(), uuid4()
    version_ready_id, version_failed_id = uuid4(), uuid4()
    sync_1 = _sync_row(
        org_id=identity.organization.id,
        project_id=project_id,
        source_id=source_id,
        resource_id=uuid4(),
        resource_version_id=version_ready_id,
    )
    sync_2 = _sync_row(
        org_id=identity.organization.id,
        project_id=project_id,
        source_id=source_id,
        resource_id=uuid4(),
        resource_version_id=version_failed_id,
    )
    sync_3 = _sync_row(
        org_id=identity.organization.id,
        project_id=project_id,
        source_id=source_id,
    )
    jobs = [_job_row(sync_1.id), _job_row(sync_2.id), _job_row(sync_3.id, status="queued")]
    versions = [
        SimpleNamespace(id=version_ready_id, status="ready"),
        SimpleNamespace(id=version_failed_id, status="failed"),
    ]
    session.scalars.side_effect = [jobs, versions]

    service = KnowledgeSourceService(session)
    monkeypatch.setattr(service, "_require_administrator", Mock())
    monkeypatch.setattr(service, "_find", Mock(return_value=SimpleNamespace(id=source_id)))
    monkeypatch.setattr(
        source_service_module,
        "page_by_timestamp",
        Mock(return_value=([sync_1, sync_2, sync_3], None)),
    )

    page = service.list_syncs(
        identity=identity,
        project_id=project_id,
        source_id=source_id,
        cursor=None,
        limit=20,
    )

    assert [item.resource_status for item in page.items] == ["ready", "failed", None]
    assert session.get.call_count == 0
    assert session.scalars.call_count == 2


def test_list_syncs_skips_orphaned_sync_missing_job_without_key_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = MagicMock(spec=Session)
    identity = _identity(MembershipRole.ADMIN)
    project_id, source_id = uuid4(), uuid4()
    valid_sync = _sync_row(
        org_id=identity.organization.id, project_id=project_id, source_id=source_id
    )
    orphaned_sync = _sync_row(
        org_id=identity.organization.id, project_id=project_id, source_id=source_id
    )
    session.scalars.side_effect = [[_job_row(valid_sync.id)]]
    warning = Mock()

    service = KnowledgeSourceService(session)
    monkeypatch.setattr(service, "_require_administrator", Mock())
    monkeypatch.setattr(service, "_find", Mock(return_value=SimpleNamespace(id=source_id)))
    monkeypatch.setattr(
        source_service_module,
        "page_by_timestamp",
        Mock(return_value=([valid_sync, orphaned_sync], None)),
    )
    monkeypatch.setattr(source_service_module.logger, "warning", warning)

    page = service.list_syncs(
        identity=identity,
        project_id=project_id,
        source_id=source_id,
        cursor=None,
        limit=20,
    )

    assert [item.id for item in page.items] == [valid_sync.id]
    warning.assert_called_once()
    assert orphaned_sync.id in warning.call_args.args
    assert session.get.call_count == 0


def test_require_administrator_for_update_uses_authorization_policy_and_rechecks_role(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = MagicMock(spec=Session)
    identity = _identity(MembershipRole.ADMIN)
    project_id = uuid4()
    policy = MagicMock()
    monkeypatch.setattr(source_service_module, "AuthorizationPolicy", Mock(return_value=policy))
    get_role = Mock(return_value=MembershipRole.ADMIN)
    monkeypatch.setattr(
        authorization_repository,
        "get_current_membership_role",
        get_role,
    )

    service = KnowledgeSourceService(session)
    service._require_administrator(identity, project_id, for_update=True)  # pyright: ignore[reportPrivateUsage]

    policy.require_project.assert_called_once_with(
        identity,
        project_id,
        ProjectPermission.MANAGE,
        for_update=True,
    )
    get_role.assert_called_once_with(
        session,
        org_id=identity.organization.id,
        membership_id=identity.membership.id,
        user_id=identity.user.id,
        for_update=True,
    )

    # Non-admin role fails closed with 404 after re-checking under lock.
    get_role.reset_mock()
    get_role.return_value = MembershipRole.MEMBER
    with pytest.raises(ApiProblem) as denied:
        service._require_administrator(identity, project_id, for_update=True)  # pyright: ignore[reportPrivateUsage]
    assert denied.value.status_code == 404
    assert get_role.call_count == 1

    # Missing project fails closed via AuthorizationPolicy before querying membership role.
    get_role.reset_mock()
    policy.require_project.side_effect = ApiProblem(status_code=404, code="not_found", message="missing")
    with pytest.raises(ApiProblem) as missing:
        service._require_administrator(identity, project_id, for_update=True)  # pyright: ignore[reportPrivateUsage]
    assert missing.value.status_code == 404
    assert get_role.call_count == 0
