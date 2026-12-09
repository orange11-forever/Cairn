import logging
from datetime import UTC, datetime, timedelta
from io import BytesIO
from tempfile import SpooledTemporaryFile as RealSpooledTemporaryFile
from typing import Any, Self, cast
from uuid import uuid4
from zipfile import ZipFile

import cairn_worker.archive as archive_module
import pytest
from cairn_api.audit.models import AuditLog
from cairn_api.knowledge import repository
from cairn_api.knowledge.media import MediaDescriptor, SupportedMediaType
from cairn_api.knowledge.models import (
    EmbeddingProfile,
    EmbeddingProfileStatus,
    IngestionItem,
    IngestionItemStatus,
    IngestionJob,
    IngestionJobAttempt,
    IngestionJobAttemptStatus,
    IngestionJobStatus,
    JobAttemptTrigger,
    JobKind,
    KnowledgeResource,
    KnowledgeResourceVersion,
    UploadSession,
)
from cairn_api.projects.models import OutboxEvent
from cairn_worker.archive import WorkerContext, build_archive_handler, inspect_archive
from cairn_worker.leases import ClaimedJob
from cairn_worker.runner import REQUIRED_JOB_KINDS, run_once


def test_runner_adapter_binds_the_existing_transaction_heartbeat_clock_and_object_store(
    monkeypatch: Any,
) -> None:
    """Break caught: archive work must use the runner-owned lease and dependencies."""
    now = datetime(2026, 8, 14, 8, tzinfo=UTC)
    claim = ClaimedJob(
        job_id=uuid4(),
        attempt_id=uuid4(),
        org_id=uuid4(),
        project_id=uuid4(),
        job_kind=JobKind.EXPAND_ARCHIVE,
        target_id=uuid4(),
        lease_owner="archive-a:1",
        lease_expires_at=now + timedelta(minutes=5),
    )
    session = object()
    heartbeat = object()
    object_store = object()
    session_factory = object()
    observed: list[tuple[ClaimedJob, WorkerContext]] = []

    def handle(actual_claim: ClaimedJob, context: WorkerContext) -> None:
        observed.append((actual_claim, context))

    monkeypatch.setattr("cairn_worker.archive.handle_expand_archive", handle)
    adapter = build_archive_handler(
        object_store=object_store,
        session_factory=session_factory,
        now=lambda: now,
    )

    adapter(session, claim, heartbeat)

    assert len(observed) == 1
    actual_claim, context = observed[0]
    assert actual_claim is claim
    assert context.session is session
    assert context.session_factory is session_factory
    assert context.heartbeat is heartbeat
    assert context.object_store is object_store
    assert context.now() == now


class _Transaction:
    def __enter__(self) -> None:
        return None

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc_value: BaseException | None,
        traceback: object,
    ) -> None:
        del exc_type, exc_value, traceback


class _LeaseSession:
    def __init__(self, records: list[object] | None = None) -> None:
        self.info: dict[str, object] = {}
        self.records = list(records or [])
        self.added: list[object] = []

    def begin(self) -> _Transaction:
        return _Transaction()

    def scalar(self, _statement: object) -> object | None:
        return self.records.pop(0) if self.records else None

    def add(self, value: object) -> None:
        self.added.append(value)

    def flush(self) -> None:
        return None

    def close(self) -> None:
        return None


class _NoopHeartbeat:
    def __init__(self, *_args: object) -> None:
        return None

    def __enter__(self) -> Self:
        return self

    def ensure_owned(self) -> None:
        return None

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc_value: BaseException | None,
        traceback: object,
    ) -> None:
        del exc_type, exc_value, traceback


def test_malformed_archive_is_terminal_through_runner_lease_classification(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: corrupt ZIP bytes must fail once without child publication or retry."""
    now = datetime(2026, 8, 14, 8, tzinfo=UTC)
    claim = ClaimedJob(
        job_id=uuid4(),
        attempt_id=uuid4(),
        org_id=uuid4(),
        project_id=uuid4(),
        job_kind=JobKind.EXPAND_ARCHIVE,
        target_id=uuid4(),
        lease_owner="archive-a:1",
        lease_expires_at=now + timedelta(minutes=5),
    )
    job = IngestionJob(
        id=claim.job_id,
        org_id=claim.org_id,
        project_id=claim.project_id,
        job_kind=claim.job_kind,
        target_id=claim.target_id,
        status=IngestionJobStatus.RUNNING,
        attempt=1,
        max_attempts=5,
        next_attempt_at=now,
        lease_owner=claim.lease_owner,
        lease_expires_at=claim.lease_expires_at,
        heartbeat_at=now,
    )
    attempt = IngestionJobAttempt(
        id=claim.attempt_id,
        org_id=claim.org_id,
        project_id=claim.project_id,
        job_id=claim.job_id,
        ordinal=1,
        trigger=JobAttemptTrigger.AUTOMATIC,
        status=IngestionJobAttemptStatus.RUNNING,
        queued_at=now,
        started_at=now,
    )
    item = IngestionItem(
        id=claim.target_id,
        org_id=claim.org_id,
        project_id=claim.project_id,
        batch_id=uuid4(),
        normalized_path="corrupt.zip",
        media_type="application/zip",
        size_bytes=9,
        sha256="a" * 64,
        status=IngestionItemStatus.PROCESSING,
    )
    claim_session = _LeaseSession()
    handler_session = _LeaseSession()
    failure_session = _LeaseSession([job, attempt, item])
    sessions = iter([claim_session, handler_session, failure_session])

    def claimed(*_args: object, **_kwargs: object) -> ClaimedJob:
        return claim

    def refresh_batch(*_args: object, **_kwargs: object) -> None:
        return None

    monkeypatch.setattr("cairn_worker.runner.claim_next_job", claimed)
    monkeypatch.setattr(
        "cairn_worker.leases.repository.refresh_batch_summary",
        refresh_batch,
    )

    def malformed_handler(*_args: object) -> None:
        inspect_archive(BytesIO(b"not a zip"))

    def pending_index_handler(*_args: object) -> None:
        raise AssertionError("wrong handler")

    assert run_once(
        session_factory=lambda: next(sessions),
        worker_id=claim.lease_owner,
        handlers={
            JobKind.EXPAND_ARCHIVE: malformed_handler,
            JobKind.INDEX_RESOURCE_VERSION: pending_index_handler,
        },
        now=lambda: now,
        heartbeat_factory=_NoopHeartbeat,
    )

    assert job.status == IngestionJobStatus.FAILED
    assert job.last_error_code == "parser_failed"
    assert attempt.status == IngestionJobAttemptStatus.FAILED
    assert attempt.error_code == "parser_failed"
    assert item.status == IngestionItemStatus.FAILED
    assert item.error_code == "parser_failed"
    assert not any(isinstance(fact, IngestionJobAttempt) for fact in failure_session.added)
    assert not any(
        isinstance(fact, (KnowledgeResource, KnowledgeResourceVersion))
        for fact in claim_session.added + handler_session.added + failure_session.added
    )
    assert sum(isinstance(fact, AuditLog) for fact in failure_session.added) == 1
    assert sum(isinstance(fact, OutboxEvent) for fact in failure_session.added) == 1
    assert set(REQUIRED_JOB_KINDS) == {
        JobKind.EXPAND_ARCHIVE,
        JobKind.INDEX_RESOURCE_VERSION,
    }


class _FailingEntrySpool:
    def __init__(self, operation: str) -> None:
        self._operation = operation
        self._source = RealSpooledTemporaryFile(  # noqa: SIM115 -- close() owns cleanup.
            max_size=1024, mode="w+b"
        )

    def write(self, payload: bytes) -> int:
        if self._operation == "write":
            raise OSError("/private/spool/write-secret")
        return self._source.write(payload)

    def seek(self, offset: int, whence: int = 0) -> int:
        if self._operation == "seek":
            raise OSError("/private/spool/seek-secret")
        return self._source.seek(offset, whence)

    def read(self, size: int = -1) -> bytes:
        if self._operation == "read":
            raise OSError("/private/spool/read-secret")
        return self._source.read(size)

    def tell(self) -> int:
        return self._source.tell()

    def seekable(self) -> bool:
        return True

    def readable(self) -> bool:
        return True

    def writable(self) -> bool:
        return True

    def close(self) -> None:
        self._source.close()


def _opc_payload() -> bytes:
    target = BytesIO()
    with ZipFile(target, "w") as archive:
        archive.writestr("[Content_Types].xml", b"types")
        archive.writestr("word/document.xml", b"document")
    return target.getvalue()


def _outer_archive(name: str, payload: bytes) -> bytes:
    target = BytesIO()
    with ZipFile(target, "w") as archive:
        archive.writestr(name, payload)
    return target.getvalue()


@pytest.mark.parametrize("operation", ["write", "seek", "read"])
def test_entry_spool_io_failure_is_a_bounded_retry_through_run_once(
    monkeypatch: pytest.MonkeyPatch,
    operation: str,
) -> None:
    """Break caught: local spool outages must retry without publishing terminal facts."""
    now = datetime(2026, 8, 14, 11, tzinfo=UTC)
    claim = ClaimedJob(
        job_id=uuid4(),
        attempt_id=uuid4(),
        org_id=uuid4(),
        project_id=uuid4(),
        job_kind=JobKind.EXPAND_ARCHIVE,
        target_id=uuid4(),
        lease_owner="archive-a:1",
        lease_expires_at=now + timedelta(minutes=5),
    )
    job = IngestionJob(
        id=claim.job_id,
        org_id=claim.org_id,
        project_id=claim.project_id,
        job_kind=claim.job_kind,
        target_id=claim.target_id,
        status=IngestionJobStatus.RUNNING,
        attempt=1,
        max_attempts=5,
        next_attempt_at=now,
        lease_owner=claim.lease_owner,
        lease_expires_at=claim.lease_expires_at,
        heartbeat_at=now,
    )
    attempt = IngestionJobAttempt(
        id=claim.attempt_id,
        org_id=claim.org_id,
        project_id=claim.project_id,
        job_id=claim.job_id,
        ordinal=1,
        trigger=JobAttemptTrigger.AUTOMATIC,
        status=IngestionJobAttemptStatus.RUNNING,
        queued_at=now,
        started_at=now,
    )
    claim_session = _LeaseSession()
    handler_session = _LeaseSession()
    failure_session = _LeaseSession([job, attempt])
    sessions = iter([claim_session, handler_session, failure_session])
    factory_calls = 0

    def spool_factory(*_args: object, **_kwargs: object) -> object:
        nonlocal factory_calls
        factory_calls += 1
        if factory_calls == 1:
            return RealSpooledTemporaryFile(max_size=1024, mode="w+b")
        return _FailingEntrySpool(operation)

    monkeypatch.setattr(archive_module, "SpooledTemporaryFile", spool_factory)

    def claimed(*_args: object, **_kwargs: object) -> ClaimedJob:
        return claim

    monkeypatch.setattr("cairn_worker.runner.claim_next_job", claimed)
    payload = _outer_archive(
        "report.docx" if operation == "read" else "report.txt",
        _opc_payload() if operation == "read" else b"safe text",
    )

    def failing_handler(*_args: object) -> None:
        inspect_archive(BytesIO(payload))

    assert run_once(
        session_factory=lambda: next(sessions),
        worker_id=claim.lease_owner,
        handlers={kind: failing_handler for kind in REQUIRED_JOB_KINDS},
        now=lambda: now,
        heartbeat_factory=_NoopHeartbeat,
    )

    assert job.status == IngestionJobStatus.QUEUED
    assert job.last_error_code == "parser_failed"
    assert attempt.status == IngestionJobAttemptStatus.FAILED
    assert (attempt.error_code, attempt.safe_detail) == (
        "parser_failed",
        "worker handler or parser failed",
    )
    assert "/private/" not in (attempt.safe_detail or "")
    assert not any(isinstance(fact, (AuditLog, OutboxEvent)) for fact in failure_session.added)
    assert not any(
        isinstance(fact, (KnowledgeResource, KnowledgeResourceVersion, IngestionItem))
        for session in (claim_session, handler_session, failure_session)
        for fact in session.added
    )


def test_archive_rollback_cleanup_failure_logs_structured_warning_without_secret(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Break caught: best-effort archive rollback cleanup failures must emit safe diagnostics."""
    now = datetime(2026, 8, 14, 12, tzinfo=UTC)
    claim = ClaimedJob(
        job_id=uuid4(),
        attempt_id=uuid4(),
        org_id=uuid4(),
        project_id=uuid4(),
        job_kind=JobKind.EXPAND_ARCHIVE,
        target_id=uuid4(),
        lease_owner="archive-a:1",
        lease_expires_at=now + timedelta(minutes=5),
    )
    job = IngestionJob(
        id=claim.job_id,
        org_id=claim.org_id,
        project_id=claim.project_id,
        job_kind=claim.job_kind,
        target_id=claim.target_id,
        status=IngestionJobStatus.RUNNING,
        attempt=1,
        max_attempts=5,
        next_attempt_at=now,
        lease_owner=claim.lease_owner,
        lease_expires_at=claim.lease_expires_at,
        heartbeat_at=now,
    )
    attempt = IngestionJobAttempt(
        id=claim.attempt_id,
        org_id=claim.org_id,
        project_id=claim.project_id,
        job_id=claim.job_id,
        ordinal=1,
        trigger=JobAttemptTrigger.AUTOMATIC,
        status=IngestionJobAttemptStatus.RUNNING,
        queued_at=now,
        started_at=now,
    )

    class _ContextSession(_LeaseSession):
        def __enter__(self) -> Self:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

    class _FailingStore:
        def delete_object(self, *, object_key: str) -> None:
            del object_key
            raise RuntimeError("s3-credentials-secret")

    with caplog.at_level(logging.WARNING, logger="cairn_worker.archive"):
        archive_module._cleanup_object(  # pyright: ignore[reportPrivateUsage]
            cast(Any, lambda: _ContextSession([job, attempt, 0])),
            cast(Any, _FailingStore()),
            "orgs/o/projects/p/uploads/u/zip-entries/secret-key",
            claim,
            now,
        )

    messages = "\n".join(record.getMessage() for record in caplog.records)
    assert str(claim.job_id) in messages
    assert str(claim.attempt_id) in messages
    assert "RuntimeError" in messages
    assert "s3-credentials-secret" not in messages
    assert "secret-key" not in messages


@pytest.mark.parametrize(
    ("org_profile_version", "global_profile_version", "expected_chunking", "expected_job_profile"),
    [
        ("org-custom-v2", None, "org-custom-v2", "org-custom-v2"),
        (None, "global-custom-v3", "global-custom-v3", "global-custom-v3"),
        (None, None, repository.CHUNKING_PROFILE, repository.INGESTION_PROFILE_VERSION),
    ],
    ids=("active-org-profile", "active-global-profile", "fallback-without-profile"),
)
def test_archive_publish_propagates_active_embedding_profile_version_or_falls_back(
    monkeypatch: pytest.MonkeyPatch,
    org_profile_version: str | None,
    global_profile_version: str | None,
    expected_chunking: str,
    expected_job_profile: str,
) -> None:
    """Break caught: archive expansion must use the org's active EmbeddingProfile.version."""
    now = datetime(2026, 8, 14, 13, tzinfo=UTC)
    org_id, project_id, batch_id = uuid4(), uuid4(), uuid4()
    parent_id, upload_id, job_id, attempt_id = uuid4(), uuid4(), uuid4(), uuid4()
    claim = ClaimedJob(
        job_id=job_id,
        attempt_id=attempt_id,
        org_id=org_id,
        project_id=project_id,
        job_kind=JobKind.EXPAND_ARCHIVE,
        target_id=parent_id,
        lease_owner="archive-a:1",
        lease_expires_at=now + timedelta(minutes=5),
    )
    archive_job = IngestionJob(
        id=job_id,
        org_id=org_id,
        project_id=project_id,
        job_kind=JobKind.EXPAND_ARCHIVE,
        target_id=parent_id,
        status=IngestionJobStatus.RUNNING,
        attempt=1,
        max_attempts=5,
        next_attempt_at=now,
        lease_owner=claim.lease_owner,
        lease_expires_at=claim.lease_expires_at,
        heartbeat_at=now,
    )
    attempt = IngestionJobAttempt(
        id=attempt_id,
        org_id=org_id,
        project_id=project_id,
        job_id=job_id,
        ordinal=1,
        trigger=JobAttemptTrigger.AUTOMATIC,
        status=IngestionJobAttemptStatus.RUNNING,
        queued_at=now,
        started_at=now,
    )
    parent = IngestionItem(
        id=parent_id,
        org_id=org_id,
        project_id=project_id,
        batch_id=batch_id,
        normalized_path="bundle.zip",
        media_type="application/zip",
        size_bytes=64,
        sha256="a" * 64,
        status=IngestionItemStatus.PROCESSING,
    )
    upload = UploadSession(
        id=upload_id,
        org_id=org_id,
        project_id=project_id,
        batch_id=batch_id,
        item_id=parent_id,
        original_file_name="bundle.zip",
        declared_media_type="application/zip",
        size_bytes=64,
        sha256="a" * 64,
        object_key=f"orgs/{org_id}/projects/{project_id}/uploads/{upload_id}/source",
        expires_at=now + timedelta(hours=1),
        completed_at=now,
    )

    def _make_profile(owner_org_id: Any, version: str) -> EmbeddingProfile:
        return EmbeddingProfile(
            id=uuid4(),
            org_id=owner_org_id,
            provider_key="default",
            model="text-embedding-v4",
            dimensions=1024,
            distance_metric="cosine",
            chunking_config={"maxCodepoints": 1800, "overlapCodepoints": 180},
            index_config={"strategy": "exact", "candidateLimit": 50},
            version=version,
            status=EmbeddingProfileStatus.ACTIVE,
        )

    class _ExecuteResult:
        def __init__(self, row: tuple[UploadSession, IngestionItem]) -> None:
            self._row = row

        def one_or_none(self) -> tuple[UploadSession, IngestionItem]:
            return self._row

    class _PublishSession(_LeaseSession):
        def execute(self, _statement: object) -> _ExecuteResult:
            return _ExecuteResult((upload, parent))

        def scalars(self, _statement: object) -> list[object]:
            return []

        def flush(self) -> None:
            for item in self.added:
                if getattr(item, "id", None) is None and isinstance(
                    item, (KnowledgeResource, KnowledgeResourceVersion, IngestionItem)
                ):
                    item.id = uuid4()

    scalars: list[object | None] = [archive_job]
    if org_profile_version is not None:
        scalars.append(_make_profile(org_id, org_profile_version))
    elif global_profile_version is not None:
        scalars.extend([None, _make_profile(None, global_profile_version)])
    else:
        scalars.extend([None, None])
    scalars.extend([None, None, None, archive_job, attempt])
    session = _PublishSession(scalars)

    def _noop_refresh(*_args: object, **_kwargs: object) -> None:
        return None

    monkeypatch.setattr(
        "cairn_worker.archive.repository.refresh_batch_summary",
        _noop_refresh,
    )

    prepared = [
        archive_module._PreparedEntry(  # pyright: ignore[reportPrivateUsage]
            plan=archive_module.ArchiveEntryPlan(
                zip_name="docs/notes.txt",
                normalized_path="docs/notes.txt",
                media=MediaDescriptor(
                    extension=".txt",
                    media_type=SupportedMediaType.TEXT,
                    is_archive=False,
                    max_bytes=10 * 1024 * 1024,
                ),
                error_code=None,
            ),
            size_bytes=12,
            sha256="b" * 64,
            source=None,
            object_key=f"orgs/{org_id}/projects/{project_id}/uploads/{upload_id}/zip-entries/1",
        )
    ]

    archive_module._publish(  # pyright: ignore[reportPrivateUsage]
        claim,
        WorkerContext(
            session=session,
            session_factory=lambda: session,
            heartbeat=_NoopHeartbeat(),
            object_store=object(),
            now=lambda: now,
        ),
        prepared,
    )

    versions = [item for item in session.added if isinstance(item, KnowledgeResourceVersion)]
    jobs = [item for item in session.added if isinstance(item, IngestionJob)]
    assert len(versions) == 1
    assert len(jobs) == 1
    assert versions[0].chunking_profile == expected_chunking
    assert jobs[0].profile_version == expected_job_profile
