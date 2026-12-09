import hashlib
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from uuid import uuid4

import pytest
from cairn_api.knowledge.models import (
    EmbeddingProfile,
    EmbeddingProfileStatus,
    IngestionJob,
    IngestionJobAttempt,
    IngestionJobAttemptStatus,
    IngestionJobStatus,
    JobAttemptTrigger,
    JobKind,
    KnowledgeResource,
    KnowledgeResourceVersion,
    ResourceSourceType,
    ResourceVersionStatus,
)
from cairn_api.knowledge.source_models import KnowledgeSource, KnowledgeSourceSync
from cairn_api.projects.models import Project
from cairn_worker.feishu import FeishuDocumentSnapshot
from cairn_worker.feishu_outcomes import FeishuSyncFailure
from cairn_worker.feishu_sync import handle_feishu_source_sync
from cairn_worker.leases import ClaimedJob
from sqlalchemy.dialects import postgresql

NOW = datetime(2026, 8, 16, 12, tzinfo=UTC)
CONTENT = "Durable Feishu snapshot"
CONTENT_SHA256 = hashlib.sha256(CONTENT.encode("utf-8")).hexdigest()


class _FakeSession:
    def __init__(
        self,
        *,
        scalars_by_call: list[object | None],
        lists_by_call: list[list[object]],
    ) -> None:
        self.info: dict[str, object] = {}
        self._scalars = list(scalars_by_call)
        self._lists = list(lists_by_call)
        self.added: list[object] = []
        self.flushes = 0

    def scalar(self, _statement: object) -> object | None:
        assert self._scalars, "unexpected extra session.scalar() call"
        return self._scalars.pop(0)

    def scalars(self, _statement: object) -> list[object]:
        assert self._lists, "unexpected extra session.scalars() call"
        return self._lists.pop(0)

    def add(self, instance: object) -> None:
        self.added.append(instance)

    def flush(self) -> None:
        self.flushes += 1


class _FakeHeartbeat:
    def ensure_owned(self) -> None:
        return None


class _FakeResolver:
    def __init__(self, snapshot: FeishuDocumentSnapshot) -> None:
        self._snapshot = snapshot

    def create_client(self, *, org_id: object, credential_ref: str) -> "_FakeResolver":
        del org_id, credential_ref
        return self

    def read_document(self, document_id: str) -> FeishuDocumentSnapshot:
        assert document_id == self._snapshot.document_id
        return self._snapshot


class _UnusedStore:
    def put_object(self, **_kwargs: object) -> None:
        raise AssertionError("duplicate revision must not write a new object")

    def delete_object(self, **_kwargs: object) -> None:
        raise AssertionError("duplicate revision must not delete objects")


def _build_fixture(
    *,
    version_status: ResourceVersionStatus,
    version_error_code: str | None = None,
    existing_index_jobs: list[IngestionJob] | None = None,
) -> tuple[
    ClaimedJob,
    _FakeSession,
    KnowledgeSource,
    KnowledgeSourceSync,
    KnowledgeResourceVersion,
    IngestionJob,
    _FakeResolver,
]:
    org_id, project_id, source_id, sync_id = uuid4(), uuid4(), uuid4(), uuid4()
    resource_id, version_id, sync_job_id, attempt_id = uuid4(), uuid4(), uuid4(), uuid4()
    claim = ClaimedJob(
        job_id=sync_job_id,
        attempt_id=attempt_id,
        org_id=org_id,
        project_id=project_id,
        job_kind=JobKind.SYNC_FEISHU_SOURCE,
        target_id=sync_id,
        lease_owner="sync-worker:1",
        lease_expires_at=NOW + timedelta(minutes=5),
    )
    sync_job = IngestionJob(
        id=sync_job_id,
        org_id=org_id,
        project_id=project_id,
        job_kind=JobKind.SYNC_FEISHU_SOURCE,
        target_id=sync_id,
        profile_version="feishu-sync-v1",
        status=IngestionJobStatus.RUNNING,
        attempt=1,
        max_attempts=5,
        next_attempt_at=NOW,
        lease_owner=claim.lease_owner,
        lease_expires_at=claim.lease_expires_at,
        heartbeat_at=NOW,
    )
    attempt = IngestionJobAttempt(
        id=attempt_id,
        org_id=org_id,
        project_id=project_id,
        job_id=sync_job_id,
        ordinal=1,
        trigger=JobAttemptTrigger.AUTOMATIC,
        status=IngestionJobAttemptStatus.RUNNING,
        queued_at=NOW,
        started_at=NOW,
    )
    project = Project(id=project_id, org_id=org_id, name="Feishu Project")
    source = KnowledgeSource(
        id=source_id,
        org_id=org_id,
        project_id=project_id,
        provider="feishu",
        name="Handbook",
        external_id="DocSync1",
        credential_ref="cred_ref",
        access_policy="project_members",
        status="configured",
        generation=1,
    )
    sync = KnowledgeSourceSync(
        id=sync_id,
        org_id=org_id,
        project_id=project_id,
        source_id=source_id,
        source_generation=1,
        requested_by=uuid4(),
    )
    resource = KnowledgeResource(
        id=resource_id,
        org_id=org_id,
        project_id=project_id,
        title="Handbook",
        source_type=ResourceSourceType.FEISHU,
        source_id=str(source_id),
        external_id="DocSync1",
    )
    version = KnowledgeResourceVersion(
        id=version_id,
        org_id=org_id,
        project_id=project_id,
        resource_id=resource_id,
        source_type=ResourceSourceType.FEISHU,
        source_id=str(source_id),
        external_id="DocSync1",
        source_version="12",
        object_key=f"orgs/{org_id}/projects/{project_id}/sources/{source_id}/versions/{version_id}.txt",
        media_type="text/plain",
        size_bytes=len(CONTENT),
        sha256=CONTENT_SHA256,
        parser_profile="default-v1",
        chunking_profile="default-v1",
        status=version_status,
        error_code=version_error_code,
        processing_started_at=NOW - timedelta(minutes=1)
        if version_status != ResourceVersionStatus.QUEUED
        else None,
        ready_at=NOW if version_status == ResourceVersionStatus.READY else None,
    )
    profile = EmbeddingProfile(
        id=uuid4(),
        org_id=org_id,
        provider_key="default",
        model="text-embedding-v4",
        dimensions=1024,
        distance_metric="cosine",
        chunking_config={"maxCodepoints": 1800, "overlapCodepoints": 180},
        index_config={"strategy": "exact", "candidateLimit": 50},
        version="default-v1",
        status=EmbeddingProfileStatus.ACTIVE,
    )
    scalars_by_call: list[object | None] = [
        # _trusted_target: job, attempt, sync, source
        sync_job,
        attempt,
        sync,
        source,
        # pre-read deleted check: resource
        resource,
        # unlocked pre-upload check: job, attempt, project, resource, source, sync, _active_profile
        sync_job,
        attempt,
        project,
        resource,
        source,
        sync,
        profile,
        # post-upload locked publish: job, attempt, project, resource, source, sync, _active_profile
        sync_job,
        attempt,
        project,
        resource,
        source,
        sync,
        profile,
    ]
    lists_by_call: list[list[object]] = [[version], [version]]
    if version_status == ResourceVersionStatus.FAILED:
        scalars_by_call.append(version)  # locked_version
        lists_by_call.append(list(existing_index_jobs or []))
    # finish_job: job, attempt
    scalars_by_call.extend([sync_job, attempt])

    snapshot = FeishuDocumentSnapshot(
        document_id="DocSync1",
        revision_id=12,
        title="Handbook",
        content=CONTENT,
        content_sha256=CONTENT_SHA256,
    )
    session = _FakeSession(scalars_by_call=scalars_by_call, lists_by_call=lists_by_call)
    return claim, session, source, sync, version, sync_job, _FakeResolver(snapshot)


def test_duplicate_revision_requeues_failed_version_and_existing_failed_index_job() -> None:
    """Break caught: re-syncing an unchanged revision must not leave a FAILED version stuck."""
    failed_index_job = IngestionJob(
        id=uuid4(),
        org_id=uuid4(),
        project_id=uuid4(),
        job_kind=JobKind.INDEX_RESOURCE_VERSION,
        target_id=uuid4(),
        profile_version="default-v1",
        status=IngestionJobStatus.FAILED,
        attempt=5,
        max_attempts=5,
        next_attempt_at=NOW - timedelta(minutes=10),
        last_error_code="embedding_unavailable",
        completed_at=NOW - timedelta(minutes=5),
    )
    claim, session, source, sync, version, sync_job, resolver = _build_fixture(
        version_status=ResourceVersionStatus.FAILED,
        version_error_code="embedding_unavailable",
        existing_index_jobs=[failed_index_job],
    )
    failed_index_job.org_id = claim.org_id
    failed_index_job.project_id = claim.project_id
    failed_index_job.target_id = version.id

    handle_feishu_source_sync(
        session,
        claim,
        _FakeHeartbeat(),
        object_store=_UnusedStore(),
        resolver=resolver,  # type: ignore[arg-type]
        now=lambda: NOW,
    )

    assert version.status == ResourceVersionStatus.QUEUED
    assert version.error_code is None
    assert version.processing_started_at is None
    assert version.ready_at is None
    assert failed_index_job.status == IngestionJobStatus.QUEUED
    assert failed_index_job.attempt == 0
    assert failed_index_job.next_attempt_at == NOW
    assert failed_index_job.last_error_code is None
    assert failed_index_job.completed_at is None
    assert not any(isinstance(item, IngestionJob) for item in session.added)
    assert sync_job.status == IngestionJobStatus.COMPLETED
    assert sync.resource_version_id == version.id
    assert source.access_state == "available"


def test_duplicate_revision_requeues_failed_version_by_creating_missing_index_job() -> None:
    """Break caught: a FAILED version with no job for the active profile gets a new index job."""
    claim, session, _source, _sync, version, sync_job, resolver = _build_fixture(
        version_status=ResourceVersionStatus.FAILED,
        version_error_code="parser_failed",
        existing_index_jobs=[],
    )

    handle_feishu_source_sync(
        session,
        claim,
        _FakeHeartbeat(),
        object_store=_UnusedStore(),
        resolver=resolver,  # type: ignore[arg-type]
        now=lambda: NOW,
    )

    assert version.status == ResourceVersionStatus.QUEUED
    assert version.error_code is None
    queued_jobs = [item for item in session.added if isinstance(item, IngestionJob)]
    assert len(queued_jobs) == 1
    assert queued_jobs[0].job_kind == JobKind.INDEX_RESOURCE_VERSION
    assert queued_jobs[0].target_id == version.id
    assert queued_jobs[0].profile_version == "default-v1"
    assert queued_jobs[0].next_attempt_at == NOW
    assert sync_job.status == IngestionJobStatus.COMPLETED


@pytest.mark.parametrize("active_status", [IngestionJobStatus.QUEUED, IngestionJobStatus.RUNNING])
def test_duplicate_revision_does_not_clobber_active_index_job(
    active_status: IngestionJobStatus,
) -> None:
    """Break caught: re-sync must not reset or duplicate an already active indexing job."""
    active_job = IngestionJob(
        id=uuid4(),
        org_id=uuid4(),
        project_id=uuid4(),
        job_kind=JobKind.INDEX_RESOURCE_VERSION,
        target_id=uuid4(),
        profile_version="default-v1",
        status=active_status,
        attempt=1 if active_status == IngestionJobStatus.RUNNING else 0,
        max_attempts=5,
        next_attempt_at=NOW,
        lease_owner="index:1" if active_status == IngestionJobStatus.RUNNING else None,
        lease_expires_at=NOW + timedelta(minutes=5)
        if active_status == IngestionJobStatus.RUNNING
        else None,
        heartbeat_at=NOW if active_status == IngestionJobStatus.RUNNING else None,
    )
    claim, session, _source, _sync, version, sync_job, resolver = _build_fixture(
        version_status=ResourceVersionStatus.FAILED,
        version_error_code="parser_failed",
        existing_index_jobs=[active_job],
    )
    active_job.org_id = claim.org_id
    active_job.project_id = claim.project_id
    active_job.target_id = version.id

    handle_feishu_source_sync(
        session,
        claim,
        _FakeHeartbeat(),
        object_store=_UnusedStore(),
        resolver=resolver,  # type: ignore[arg-type]
        now=lambda: NOW,
    )

    assert active_job.status == active_status
    assert version.status == ResourceVersionStatus.FAILED
    assert not any(isinstance(item, IngestionJob) for item in session.added)
    assert sync_job.status == IngestionJobStatus.COMPLETED


@pytest.mark.parametrize(
    "status",
    [
        ResourceVersionStatus.READY,
        ResourceVersionStatus.QUEUED,
        ResourceVersionStatus.PROCESSING,
    ],
)
def test_duplicate_revision_preserves_ready_and_in_progress_versions(
    status: ResourceVersionStatus,
) -> None:
    """Break caught: non-failed duplicate revisions must not be mutated or re-queued."""
    claim, session, _source, sync, version, sync_job, resolver = _build_fixture(
        version_status=status,
    )

    handle_feishu_source_sync(
        session,
        claim,
        _FakeHeartbeat(),
        object_store=_UnusedStore(),
        resolver=resolver,  # type: ignore[arg-type]
        now=lambda: NOW,
    )

    assert version.status == status
    assert not any(isinstance(item, IngestionJob) for item in session.added)
    assert sync.resource_version_id == version.id
    assert sync_job.status == IngestionJobStatus.COMPLETED


def test_soft_deleted_resource_fails_fast_before_feishu_read() -> None:
    """Break caught: soft-deleted Feishu resources must not trigger outbound Feishu HTTPS calls."""
    org_id, project_id, source_id, sync_id = uuid4(), uuid4(), uuid4(), uuid4()
    resource_id, sync_job_id, attempt_id = uuid4(), uuid4(), uuid4()
    claim = ClaimedJob(
        job_id=sync_job_id,
        attempt_id=attempt_id,
        org_id=org_id,
        project_id=project_id,
        job_kind=JobKind.SYNC_FEISHU_SOURCE,
        target_id=sync_id,
        lease_owner="sync-worker:1",
        lease_expires_at=NOW + timedelta(minutes=5),
    )
    sync_job = IngestionJob(
        id=sync_job_id,
        org_id=org_id,
        project_id=project_id,
        job_kind=JobKind.SYNC_FEISHU_SOURCE,
        target_id=sync_id,
        profile_version="feishu-sync-v1",
        status=IngestionJobStatus.RUNNING,
        attempt=1,
        max_attempts=5,
        next_attempt_at=NOW,
        lease_owner=claim.lease_owner,
        lease_expires_at=claim.lease_expires_at,
        heartbeat_at=NOW,
    )
    attempt = IngestionJobAttempt(
        id=attempt_id,
        org_id=org_id,
        project_id=project_id,
        job_id=sync_job_id,
        ordinal=1,
        trigger=JobAttemptTrigger.AUTOMATIC,
        status=IngestionJobAttemptStatus.RUNNING,
        queued_at=NOW,
        started_at=NOW,
    )
    source = KnowledgeSource(
        id=source_id,
        org_id=org_id,
        project_id=project_id,
        provider="feishu",
        name="Handbook",
        external_id="DocDeleted1",
        credential_ref="cred_ref",
        access_policy="project_members",
        status="configured",
        generation=2,
    )
    sync = KnowledgeSourceSync(
        id=sync_id,
        org_id=org_id,
        project_id=project_id,
        source_id=source_id,
        source_generation=2,
        requested_by=uuid4(),
    )
    deleted_resource = KnowledgeResource(
        id=resource_id,
        org_id=org_id,
        project_id=project_id,
        title="Handbook",
        source_type=ResourceSourceType.FEISHU,
        source_id=str(source_id),
        external_id="DocDeleted1",
        deleted_at=NOW - timedelta(minutes=1),
    )
    session = _FakeSession(
        scalars_by_call=[sync_job, attempt, sync, source, deleted_resource],
        lists_by_call=[],
    )

    class _ForbiddenResolver:
        def create_client(self, **_kwargs: object) -> object:
            raise AssertionError("soft-deleted resource must fail before Feishu HTTPS calls")

    with pytest.raises(FeishuSyncFailure) as raised:
        handle_feishu_source_sync(
            session,
            claim,
            _FakeHeartbeat(),
            object_store=_UnusedStore(),
            resolver=_ForbiddenResolver(),  # type: ignore[arg-type]
            now=lambda: NOW,
        )

    assert raised.value.failure_code == "feishu_resource_deleted"
    assert raised.value.retryable is False
    assert raised.value.checked is False
    assert raised.value.source_id == source_id
    assert raised.value.generation == 2


def test_new_revision_uploads_object_before_acquiring_for_update_locks() -> None:
    """Break caught: S3 put_object must complete before FOR UPDATE locks stall heartbeats/writes."""
    org_id, project_id, source_id, sync_id = uuid4(), uuid4(), uuid4(), uuid4()
    sync_job_id, attempt_id = uuid4(), uuid4()
    claim = ClaimedJob(
        job_id=sync_job_id,
        attempt_id=attempt_id,
        org_id=org_id,
        project_id=project_id,
        job_kind=JobKind.SYNC_FEISHU_SOURCE,
        target_id=sync_id,
        lease_owner="sync-worker:1",
        lease_expires_at=NOW + timedelta(minutes=5),
    )
    sync_job = IngestionJob(
        id=sync_job_id,
        org_id=org_id,
        project_id=project_id,
        job_kind=JobKind.SYNC_FEISHU_SOURCE,
        target_id=sync_id,
        profile_version="feishu-sync-v1",
        status=IngestionJobStatus.RUNNING,
        attempt=1,
        max_attempts=5,
        next_attempt_at=NOW,
        lease_owner=claim.lease_owner,
        lease_expires_at=claim.lease_expires_at,
        heartbeat_at=NOW,
    )
    attempt = IngestionJobAttempt(
        id=attempt_id,
        org_id=org_id,
        project_id=project_id,
        job_id=sync_job_id,
        ordinal=1,
        trigger=JobAttemptTrigger.AUTOMATIC,
        status=IngestionJobAttemptStatus.RUNNING,
        queued_at=NOW,
        started_at=NOW,
    )
    project = Project(id=project_id, org_id=org_id, name="Feishu Project")
    source = KnowledgeSource(
        id=source_id,
        org_id=org_id,
        project_id=project_id,
        provider="feishu",
        name="Handbook",
        external_id="DocSyncNew",
        credential_ref="cred_ref",
        access_policy="project_members",
        status="configured",
        generation=1,
    )
    sync = KnowledgeSourceSync(
        id=sync_id,
        org_id=org_id,
        project_id=project_id,
        source_id=source_id,
        source_generation=1,
        requested_by=uuid4(),
    )
    profile = EmbeddingProfile(
        id=uuid4(),
        org_id=org_id,
        provider_key="default",
        model="text-embedding-v4",
        dimensions=1024,
        distance_metric="cosine",
        chunking_config={"maxCodepoints": 1800, "overlapCodepoints": 180},
        index_config={"strategy": "exact", "candidateLimit": 50},
        version="default-v1",
        status=EmbeddingProfileStatus.ACTIVE,
    )
    events: list[str] = []

    class _RecordingSession(_FakeSession):
        def scalar(self, statement: Any) -> object | None:
            sql = str(statement.compile(dialect=postgresql.dialect()))
            if "FOR UPDATE" in sql:
                events.append("for_update")
            return super().scalar(statement)

        def flush(self) -> None:
            for item in self.added:
                if isinstance(item, KnowledgeResource) and getattr(item, "id", None) is None:
                    item.id = uuid4()
            super().flush()

    class _RecordingStore:
        def __init__(self) -> None:
            self.uploaded: list[str] = []
            self.deleted: list[str] = []

        def put_object(self, *, object_key: str, source: Any, **_kwargs: object) -> None:
            events.append("put_object")
            self.uploaded.append(object_key)
            assert source.read() == CONTENT.encode("utf-8")

        def delete_object(self, *, object_key: str) -> None:
            self.deleted.append(object_key)

    session = _RecordingSession(
        scalars_by_call=[
            # _trusted_target
            sync_job,
            attempt,
            sync,
            source,
            # pre-read resource check
            None,
            # unlocked preflight
            sync_job,
            attempt,
            project,
            None,
            source,
            sync,
            profile,
            # locked publish
            sync_job,
            attempt,
            project,
            None,
            source,
            sync,
            profile,
            # finish_job
            sync_job,
            attempt,
        ],
        lists_by_call=[],
    )
    store = _RecordingStore()
    snapshot = FeishuDocumentSnapshot(
        document_id="DocSyncNew",
        revision_id=1,
        title="Handbook",
        content=CONTENT,
        content_sha256=CONTENT_SHA256,
    )

    handle_feishu_source_sync(
        session,
        claim,
        _FakeHeartbeat(),
        object_store=store,
        resolver=_FakeResolver(snapshot),  # type: ignore[arg-type]
        now=lambda: NOW,
    )

    assert "put_object" in events
    assert "for_update" in events
    assert events.index("put_object") < events.index("for_update")
    assert len(store.uploaded) == 1
    callbacks = cast(list[Callable[[], None]], session.info["cairn_rollback_cleanup"])
    assert len(callbacks) == 1
    callbacks[0]()
    assert store.deleted == store.uploaded
