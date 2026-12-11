from datetime import UTC, datetime, timedelta
from typing import Any, cast
from uuid import uuid4

from cairn_api.knowledge.models import (
    IngestionJob,
    IngestionJobAttempt,
    IngestionJobAttemptStatus,
    IngestionJobStatus,
    JobAttemptTrigger,
    JobKind,
)
from cairn_api.knowledge.source_models import KnowledgeSourceSync
from cairn_api.projects.models import Project
from cairn_worker.errors import WorkerFailure
from cairn_worker.leases import ClaimedJob, claim_next_job, fail_job, finish_job

NOW = datetime(2026, 8, 16, 12, tzinfo=UTC)


class _FakeSession:
    def __init__(self, scalars_by_call: list[object | None]) -> None:
        self._scalars = list(scalars_by_call)
        self.added: list[object] = []
        self.flushes = 0

    def scalar(self, _statement: object) -> object | None:
        assert self._scalars, "unexpected extra session.scalar() call"
        return self._scalars.pop(0)

    def add(self, instance: object) -> None:
        self.added.append(instance)

    def flush(self) -> None:
        self.flushes += 1


def test_expired_lease_exhaustion_sets_feishu_source_sync_failure_code() -> None:
    """Break caught: expired-lease exhaustion must not leave sync history with failure_code=None."""
    org_id, project_id, source_id, sync_id = uuid4(), uuid4(), uuid4(), uuid4()
    job_id, attempt_id = uuid4(), uuid4()
    job = IngestionJob(
        id=job_id,
        org_id=org_id,
        project_id=project_id,
        job_kind=JobKind.SYNC_FEISHU_SOURCE,
        target_id=sync_id,
        profile_version="feishu-sync-v1",
        status=IngestionJobStatus.RUNNING,
        attempt=5,
        max_attempts=5,
        next_attempt_at=NOW - timedelta(minutes=10),
        lease_owner="stale-worker:1",
        lease_expires_at=NOW - timedelta(seconds=1),
        heartbeat_at=NOW - timedelta(minutes=6),
    )
    attempt = IngestionJobAttempt(
        id=attempt_id,
        org_id=org_id,
        project_id=project_id,
        job_id=job_id,
        ordinal=5,
        trigger=JobAttemptTrigger.AUTOMATIC,
        status=IngestionJobAttemptStatus.RUNNING,
        queued_at=NOW - timedelta(minutes=6),
        started_at=NOW - timedelta(minutes=6),
    )
    project = Project(id=project_id, org_id=org_id, name="Feishu Project")
    sync = KnowledgeSourceSync(
        id=sync_id,
        org_id=org_id,
        project_id=project_id,
        source_id=source_id,
        source_generation=1,
        failure_code=None,
    )
    session = _FakeSession([job, attempt, project, sync])

    claimed = claim_next_job(
        cast(Any, session),
        worker_id="reclaimer:1",
        now=NOW,
        job_kinds={JobKind.SYNC_FEISHU_SOURCE},
    )

    assert claimed is None
    assert job.status == IngestionJobStatus.FAILED
    assert job.last_error_code == "ingestion_retry_exhausted"
    assert job.completed_at == NOW
    assert attempt.status == IngestionJobAttemptStatus.FAILED
    assert attempt.error_code == "lease_lost"
    assert sync.failure_code == "ingestion_retry_exhausted"


def test_expired_lease_exhaustion_preserves_existing_specific_sync_failure_code() -> None:
    """Break caught: retry exhaustion after an earlier upstream failure keeps its failure_code."""
    org_id, project_id, source_id, sync_id = uuid4(), uuid4(), uuid4(), uuid4()
    job_id, attempt_id = uuid4(), uuid4()
    job = IngestionJob(
        id=job_id,
        org_id=org_id,
        project_id=project_id,
        job_kind=JobKind.SYNC_FEISHU_SOURCE,
        target_id=sync_id,
        profile_version="feishu-sync-v1",
        status=IngestionJobStatus.RUNNING,
        attempt=2,
        max_attempts=2,
        next_attempt_at=NOW - timedelta(minutes=10),
        lease_owner="stale-worker:1",
        lease_expires_at=NOW - timedelta(seconds=1),
        heartbeat_at=NOW - timedelta(minutes=6),
    )
    attempt = IngestionJobAttempt(
        id=attempt_id,
        org_id=org_id,
        project_id=project_id,
        job_id=job_id,
        ordinal=2,
        trigger=JobAttemptTrigger.AUTOMATIC,
        status=IngestionJobAttemptStatus.RUNNING,
        queued_at=NOW - timedelta(minutes=6),
        started_at=NOW - timedelta(minutes=6),
    )
    project = Project(id=project_id, org_id=org_id, name="Feishu Project")
    sync = KnowledgeSourceSync(
        id=sync_id,
        org_id=org_id,
        project_id=project_id,
        source_id=source_id,
        source_generation=1,
        failure_code="feishu_unavailable",
    )
    session = _FakeSession([job, attempt, project, sync])

    claimed = claim_next_job(
        cast(Any, session),
        worker_id="reclaimer:1",
        now=NOW,
        job_kinds={JobKind.SYNC_FEISHU_SOURCE},
    )

    assert claimed is None
    assert job.status == IngestionJobStatus.FAILED
    assert job.last_error_code == "ingestion_retry_exhausted"
    assert sync.failure_code == "feishu_unavailable"


def test_claim_clamps_started_at_and_reclaimed_completed_at_under_clock_skew() -> None:
    """Break caught: minor clock skew across hosts must not violate attempt order constraints."""
    org_id, project_id, target_id = uuid4(), uuid4(), uuid4()
    job_id, queued_attempt_id = uuid4(), uuid4()
    future_queued_at = NOW + timedelta(milliseconds=250)
    queued_job = IngestionJob(
        id=job_id,
        org_id=org_id,
        project_id=project_id,
        job_kind=JobKind.EXPAND_ARCHIVE,
        target_id=target_id,
        status=IngestionJobStatus.QUEUED,
        attempt=0,
        max_attempts=5,
        next_attempt_at=NOW - timedelta(seconds=1),
    )
    queued_attempt = IngestionJobAttempt(
        id=queued_attempt_id,
        org_id=org_id,
        project_id=project_id,
        job_id=job_id,
        ordinal=1,
        trigger=JobAttemptTrigger.MANUAL,
        status=IngestionJobAttemptStatus.QUEUED,
        queued_at=future_queued_at,
    )
    claim_session = _FakeSession([queued_job, queued_attempt])

    claimed = claim_next_job(
        cast(Any, claim_session),
        worker_id="skewed-worker:1",
        now=NOW,
    )

    assert claimed is not None
    assert queued_attempt.started_at == future_queued_at
    assert queued_attempt.started_at is not None
    assert queued_attempt.started_at >= queued_attempt.queued_at

    # Reclaiming an expired running attempt whose started_at is ahead of `now`.
    reclaim_job_id, abandoned_id, next_attempt_id = uuid4(), uuid4(), uuid4()
    future_started_at = NOW + timedelta(milliseconds=500)
    expired_job = IngestionJob(
        id=reclaim_job_id,
        org_id=org_id,
        project_id=project_id,
        job_kind=JobKind.EXPAND_ARCHIVE,
        target_id=target_id,
        status=IngestionJobStatus.RUNNING,
        attempt=1,
        max_attempts=5,
        next_attempt_at=NOW - timedelta(minutes=10),
        lease_owner="ahead-worker:1",
        lease_expires_at=NOW - timedelta(seconds=1),
        heartbeat_at=NOW - timedelta(minutes=6),
    )
    abandoned = IngestionJobAttempt(
        id=abandoned_id,
        org_id=org_id,
        project_id=project_id,
        job_id=reclaim_job_id,
        ordinal=1,
        trigger=JobAttemptTrigger.AUTOMATIC,
        status=IngestionJobAttemptStatus.RUNNING,
        queued_at=future_started_at,
        started_at=future_started_at,
    )
    replacement = IngestionJobAttempt(
        id=next_attempt_id,
        org_id=org_id,
        project_id=project_id,
        job_id=reclaim_job_id,
        ordinal=2,
        trigger=JobAttemptTrigger.AUTOMATIC,
        status=IngestionJobAttemptStatus.QUEUED,
        queued_at=NOW,
    )
    reclaim_session = _FakeSession([expired_job, abandoned, replacement])

    reclaimed = claim_next_job(
        cast(Any, reclaim_session),
        worker_id="reclaimer:1",
        now=NOW,
    )

    assert reclaimed is not None
    assert abandoned.completed_at == future_started_at
    assert abandoned.completed_at is not None and abandoned.started_at is not None
    assert abandoned.completed_at >= abandoned.started_at


def test_finish_and_fail_job_clamp_completed_at_to_attempt_started_at() -> None:
    """Break caught: completing/failing slightly before started_at must satisfy completion_order."""
    org_id, project_id, target_id = uuid4(), uuid4(), uuid4()
    future_started_at = NOW + timedelta(milliseconds=300)

    def _running_pair() -> tuple[ClaimedJob, IngestionJob, IngestionJobAttempt]:
        job_id, attempt_id = uuid4(), uuid4()
        claim = ClaimedJob(
            job_id=job_id,
            attempt_id=attempt_id,
            org_id=org_id,
            project_id=project_id,
            job_kind=JobKind.EXPAND_ARCHIVE,
            target_id=target_id,
            lease_owner="worker-a:1",
            lease_expires_at=NOW + timedelta(minutes=5),
        )
        job = IngestionJob(
            id=job_id,
            org_id=org_id,
            project_id=project_id,
            job_kind=JobKind.EXPAND_ARCHIVE,
            target_id=target_id,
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
            job_id=job_id,
            ordinal=1,
            trigger=JobAttemptTrigger.AUTOMATIC,
            status=IngestionJobAttemptStatus.RUNNING,
            queued_at=future_started_at,
            started_at=future_started_at,
        )
        return claim, job, attempt

    finish_claim, finish_job_row, finish_attempt = _running_pair()
    finish_job(
        cast(Any, _FakeSession([finish_job_row, finish_attempt])),
        claim=finish_claim,
        now=NOW,
    )
    assert finish_attempt.completed_at == future_started_at
    assert finish_job_row.completed_at == future_started_at

    fail_claim, fail_job_row, fail_attempt = _running_pair()
    changed = fail_job(
        cast(Any, _FakeSession([fail_job_row, fail_attempt])),
        claim=fail_claim,
        failure=WorkerFailure("object_store_unavailable", "", retryable=True),
        now=NOW,
    )
    assert changed is True
    assert fail_attempt.completed_at == future_started_at
    assert fail_attempt.completed_at is not None and fail_attempt.started_at is not None
    assert fail_attempt.completed_at >= fail_attempt.started_at
