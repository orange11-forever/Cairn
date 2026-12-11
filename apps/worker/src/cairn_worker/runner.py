import json
import logging
import os
import re
import signal
import socket
import sys
from collections.abc import Callable, Generator, Mapping
from contextlib import contextmanager, suppress
from datetime import UTC, datetime, timedelta
from http.client import HTTPException
from threading import Event, Lock, Thread, current_thread, main_thread
from types import FrameType
from typing import Any, Protocol, Self
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from cairn_api.db.errors import DATABASE_UNAVAILABLE_ERRORS
from cairn_api.db.metadata import load_model_metadata
from cairn_api.db.session import Database
from cairn_api.knowledge.models import EmbeddingProfile, EmbeddingProfileStatus, JobKind
from cairn_api.knowledge.object_store import Boto3ObjectStore, ObjectStore
from cairn_api.settings import Settings
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from cairn_worker.embedding import (
    OpenAIEmbeddingClient,
    load_embedding_response,
    parse_embedding_response,
)
from cairn_worker.errors import WorkerFailure
from cairn_worker.feishu_outcomes import FeishuSyncFailure, persist_feishu_failure
from cairn_worker.feishu_schedule import schedule_due_sources
from cairn_worker.leases import (
    HEARTBEAT_INTERVAL,
    ClaimedJob,
    claim_next_job,
    ensure_claim_finalized,
    fail_job,
    renew_lease,
)

load_model_metadata()

REQUIRED_JOB_KINDS = frozenset({JobKind.EXPAND_ARCHIVE, JobKind.INDEX_RESOURCE_VERSION})
_WORKER_ID_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\Z")
_POLL_INTERVAL_SECONDS = 1.0
_MAX_ERROR_BACKOFF_SECONDS = 30.0
_TRANSIENT_DATABASE_ERRORS: tuple[type[Exception], ...] = (
    *DATABASE_UNAVAILABLE_ERRORS,
    SQLAlchemyError,
)
logger = logging.getLogger(__name__)
_WORKER_LOG_HANDLER_MARKER = "_cairn_worker_handler"

SessionFactory = Callable[[], Any]


def configure_worker_logging(level: str) -> logging.Logger:
    worker_logger = logging.getLogger("cairn_worker")
    for existing in list(worker_logger.handlers):
        if getattr(existing, _WORKER_LOG_HANDLER_MARKER, False):
            worker_logger.removeHandler(existing)
            existing.close()
    handler = logging.StreamHandler(sys.stderr)
    setattr(handler, _WORKER_LOG_HANDLER_MARKER, True)
    handler.setFormatter(
        logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s")
    )
    worker_logger.addHandler(handler)
    worker_logger.setLevel(level)
    worker_logger.disabled = False
    return worker_logger


class _RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        del args, kwargs


@contextmanager
def _transaction(
    session_factory: SessionFactory,
    *,
    claim: ClaimedJob | None = None,
) -> Generator[Any]:
    session = session_factory()
    try:
        with session.begin():
            yield session
    except BaseException:
        session_info = getattr(session, "info", {})
        callbacks = session_info.pop("cairn_rollback_cleanup", [])
        for callback in callbacks:
            try:
                callback()
            except Exception as cleanup_error:  # noqa: BLE001 -- cleanup is best-effort.
                logger.warning(
                    "Rollback cleanup callback failed job_id=%s attempt_id=%s job_kind=%s error_type=%s",
                    claim.job_id if claim is not None else "-",
                    claim.attempt_id if claim is not None else "-",
                    claim.job_kind.value if claim is not None else "-",
                    type(cleanup_error).__name__,
                    extra={
                        "job_id": str(claim.job_id) if claim is not None else None,
                        "attempt_id": str(claim.attempt_id) if claim is not None else None,
                        "job_kind": claim.job_kind.value if claim is not None else None,
                        "error_type": type(cleanup_error).__name__,
                    },
                )
        raise
    finally:
        close = getattr(session, "close", None)
        if callable(close):
            close()


class Heartbeat(Protocol):
    def __enter__(self) -> Self: ...

    def ensure_owned(self) -> None: ...

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc_value: BaseException | None,
        traceback: object,
    ) -> None: ...


JobHandler = Callable[[Any, ClaimedJob, Heartbeat], None]
HeartbeatFactory = Callable[..., Heartbeat]
Now = Callable[[], datetime]


def validate_worker_id(worker_id: str) -> str:
    if _WORKER_ID_PATTERN.fullmatch(worker_id) is None:
        raise ValueError("worker_id must be 1-128 safe owner characters")
    return worker_id


def ensure_complete_handlers(handlers: Mapping[JobKind, JobHandler]) -> None:
    missing = REQUIRED_JOB_KINDS.difference(handlers)
    if missing:
        names = ", ".join(sorted(kind.value for kind in missing))
        raise ValueError(f"missing worker handlers: {names}")


class HeartbeatController:
    def __init__(
        self,
        session_factory: SessionFactory,
        claim: ClaimedJob,
        now: Now,
        *,
        interval: timedelta = HEARTBEAT_INTERVAL,
    ) -> None:
        if interval <= timedelta(0):
            raise ValueError("heartbeat interval must be positive")
        self._session_factory = session_factory
        self._claim = claim
        self._now = now
        self._interval_seconds = interval.total_seconds()
        self._stop = Event()
        self._failure_lock = Lock()
        self._failure: WorkerFailure | None = None
        self._thread = Thread(
            target=self._heartbeat_loop,
            name=f"cairn-heartbeat-{claim.job_id}",
            daemon=True,
        )

    def __enter__(self) -> Self:
        self._thread.start()
        return self

    def _set_failure(self, failure: WorkerFailure) -> None:
        with self._failure_lock:
            if self._failure is None:
                self._failure = failure
        self._stop.set()

    def _heartbeat_loop(self) -> None:
        while not self._stop.wait(self._interval_seconds):
            try:
                with _transaction(self._session_factory) as session:
                    owned = renew_lease(
                        session,
                        job_id=self._claim.job_id,
                        worker_id=self._claim.lease_owner,
                        now=self._now(),
                    )
            except Exception as error:  # noqa: BLE001 -- infrastructure failures must stop publication.
                logger.warning(
                    "Worker heartbeat renewal failed job_id=%s attempt_id=%s job_kind=%s error_code=%s error_type=%s",
                    self._claim.job_id,
                    self._claim.attempt_id,
                    self._claim.job_kind.value,
                    "database_unavailable",
                    type(error).__name__,
                    extra={
                        "job_id": str(self._claim.job_id),
                        "attempt_id": str(self._claim.attempt_id),
                        "job_kind": self._claim.job_kind.value,
                        "error_code": "database_unavailable",
                        "error_type": type(error).__name__,
                    },
                )
                self._set_failure(
                    WorkerFailure(
                        "database_unavailable",
                        "heartbeat database operation failed",
                        retryable=True,
                    )
                )
                return
            if not owned:
                logger.warning(
                    "Worker heartbeat lost lease job_id=%s attempt_id=%s job_kind=%s error_code=%s",
                    self._claim.job_id,
                    self._claim.attempt_id,
                    self._claim.job_kind.value,
                    "lease_lost",
                    extra={
                        "job_id": str(self._claim.job_id),
                        "attempt_id": str(self._claim.attempt_id),
                        "job_kind": self._claim.job_kind.value,
                        "error_code": "lease_lost",
                    },
                )
                self._set_failure(
                    WorkerFailure(
                        "lease_lost", "worker no longer owns the job lease", retryable=True
                    )
                )
                return

    def ensure_owned(self) -> None:
        with self._failure_lock:
            failure = self._failure
        if failure is not None:
            raise failure

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc_value: BaseException | None,
        traceback: object,
    ) -> None:
        del exc_type, exc_value, traceback
        self._stop.set()
        self._thread.join(timeout=5)


def run_once(
    *,
    session_factory: SessionFactory,
    worker_id: str,
    handlers: Mapping[JobKind, JobHandler],
    now: Now | None = None,
    heartbeat_factory: HeartbeatFactory = HeartbeatController,
    indexing_enabled: bool = True,
) -> bool:
    ensure_complete_handlers(handlers)
    owner = validate_worker_id(worker_id)
    current_time = now or (lambda: datetime.now(UTC))
    claimable_job_kinds = frozenset(
        kind for kind in handlers if indexing_enabled or kind != JobKind.INDEX_RESOURCE_VERSION
    )
    with _transaction(session_factory) as session:
        claim = claim_next_job(
            session,
            worker_id=owner,
            now=current_time(),
            job_kinds=claimable_job_kinds,
        )
    if claim is None:
        return False

    try:
        with (
            heartbeat_factory(session_factory, claim, current_time) as heartbeat,
            _transaction(session_factory, claim=claim) as session,
        ):
            handlers[claim.job_kind](session, claim, heartbeat)
            heartbeat.ensure_owned()
            ensure_claim_finalized(session, claim=claim, now=current_time())
    except WorkerFailure as failure:
        if failure.code == "lease_lost":
            raise
        with _transaction(session_factory, claim=claim) as session:
            failed_at = current_time()
            changed = fail_job(session, claim=claim, failure=failure, now=failed_at)
            if changed and isinstance(failure, FeishuSyncFailure):
                persist_feishu_failure(session, claim=claim, failure=failure, now=failed_at)
    except Exception as error:  # noqa: BLE001 -- persist a bounded fact for unexpected handler failures.
        logger.error(
            "Unexpected worker handler failure job_id=%s attempt_id=%s job_kind=%s error_code=%s error_type=%s",
            claim.job_id,
            claim.attempt_id,
            claim.job_kind.value,
            "parser_failed",
            type(error).__name__,
            extra={
                "job_id": str(claim.job_id),
                "attempt_id": str(claim.attempt_id),
                "job_kind": claim.job_kind.value,
                "error_code": "parser_failed",
                "error_type": type(error).__name__,
            },
        )
        failure = WorkerFailure(
            "parser_failed",
            "unexpected worker handler failure",
            retryable=True,
        )
        with _transaction(session_factory, claim=claim) as session:
            fail_job(session, claim=claim, failure=failure, now=current_time())
    return True


def _validate_profile(profile: EmbeddingProfile, settings: Settings) -> None:
    chunking = profile.chunking_config
    index = profile.index_config
    maximum = chunking.get("maxCodepoints")
    overlap = chunking.get("overlapCodepoints")
    candidate_limit = index.get("candidateLimit")
    if (
        profile.provider_key not in {"default", settings.embedding_provider_key}
        or profile.model != settings.embedding_model
        or isinstance(profile.dimensions, bool)
        or profile.dimensions != settings.embedding_dimensions
        or profile.distance_metric != "cosine"
        or isinstance(maximum, bool)
        or not isinstance(maximum, int)
        or maximum <= 0
        or isinstance(overlap, bool)
        or not isinstance(overlap, int)
        or overlap < 0
        or overlap >= maximum
        or index.get("strategy") != "exact"
        or isinstance(candidate_limit, bool)
        or not isinstance(candidate_limit, int)
        or candidate_limit <= 0
    ):
        raise RuntimeError("active embedding profile is incompatible with worker settings")


def check_embedding_ready(settings: Settings) -> None:
    endpoint = f"{str(settings.embedding_base_url).rstrip('/')}/embeddings"
    payload = json.dumps(
        {
            "input": ["cairn readiness probe"],
            "model": settings.embedding_model,
            "dimensions": settings.embedding_dimensions,
        }
    ).encode("utf-8")
    request = Request(
        endpoint,
        data=payload,
        headers={
            "Authorization": f"Bearer {settings.embedding_api_key.get_secret_value()}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        opener = build_opener(_RejectRedirects())
        with opener.open(request, timeout=settings.embedding_timeout_seconds) as response:
            body = load_embedding_response(response)
    except WorkerFailure:
        raise RuntimeError("embedding provider returned an invalid readiness response") from None
    except HTTPError as error:
        with suppress(Exception):
            error.close()
        raise RuntimeError("embedding provider is not ready") from None
    except (HTTPException, URLError, OSError, TimeoutError, ValueError, TypeError):
        raise RuntimeError("embedding provider is not ready") from None
    try:
        parse_embedding_response(
            body,
            expected_count=1,
            dimensions=settings.embedding_dimensions,
        )
    except WorkerFailure:
        raise RuntimeError("embedding provider returned an invalid readiness response") from None


class Runtime:
    def preflight(self) -> None:
        raise NotImplementedError

    def run_once(self) -> bool:
        raise NotImplementedError

    def serve(self) -> None:
        raise NotImplementedError

    def close(self) -> None:
        return None


class WorkerRuntime(Runtime):
    def __init__(
        self,
        *,
        settings: Settings,
        database: Database,
        object_store: ObjectStore,
        handlers: Mapping[JobKind, JobHandler],
        worker_id: str,
        embedding_readiness: Callable[[Settings], None] = check_embedding_ready,
        indexing_enabled: bool = True,
    ) -> None:
        self._settings = settings
        self._database = database
        self._object_store = object_store
        self._handlers = dict(handlers)
        self._worker_id = validate_worker_id(worker_id)
        self._embedding_readiness = embedding_readiness
        self._indexing_enabled = indexing_enabled
        self._stop = Event()

    def preflight(self) -> None:
        ensure_complete_handlers(self._handlers)
        self._database.check_ready()
        self._object_store.check_ready()
        if not self._indexing_enabled:
            return
        with self._database.session_factory() as session:
            profiles = list(
                session.scalars(
                    select(EmbeddingProfile).where(
                        EmbeddingProfile.status == EmbeddingProfileStatus.ACTIVE
                    )
                )
            )
        if not profiles or not any(profile.org_id is None for profile in profiles):
            raise RuntimeError("a global active embedding profile is required")
        for profile in profiles:
            _validate_profile(profile, self._settings)
        self._embedding_readiness(self._settings)

    def run_once(self) -> bool:
        schedule_due_sources(self._database.session_factory, datetime.now(UTC))
        return run_once(
            session_factory=self._database.session_factory,
            worker_id=self._worker_id,
            handlers=self._handlers,
            indexing_enabled=self._indexing_enabled,
        )

    def _request_stop(self, _signum: int, _frame: FrameType | None) -> None:
        self._stop.set()

    def serve(self) -> None:
        previous_handlers: dict[signal.Signals, Any] = {}
        signals = (signal.SIGINT, signal.SIGTERM)
        if current_thread() is main_thread():
            for current_signal in signals:
                previous_handlers[current_signal] = signal.signal(
                    current_signal, self._request_stop
                )
        consecutive_db_errors = 0
        try:
            while not self._stop.is_set():
                try:
                    did_work = self.run_once()
                except WorkerFailure as failure:
                    if failure.code != "lease_lost":
                        raise
                    consecutive_db_errors = 0
                    logger.warning(
                        "Worker lost job lease; continuing poll loop",
                        extra={"worker_id": self._worker_id, "error_code": failure.code},
                    )
                    self._stop.wait(_POLL_INTERVAL_SECONDS)
                    continue
                except _TRANSIENT_DATABASE_ERRORS as error:
                    consecutive_db_errors += 1
                    delay = min(
                        _POLL_INTERVAL_SECONDS * (2 ** (consecutive_db_errors - 1)),
                        _MAX_ERROR_BACKOFF_SECONDS,
                    )
                    logger.warning(
                        "Transient worker database error (%s); backing off %.1fs",
                        type(error).__name__,
                        delay,
                        extra={"worker_id": self._worker_id},
                    )
                    self._stop.wait(delay)
                    continue
                consecutive_db_errors = 0
                if not did_work:
                    self._stop.wait(_POLL_INTERVAL_SECONDS)
        finally:
            for current_signal, previous in previous_handlers.items():
                signal.signal(current_signal, previous)

    def close(self) -> None:
        try:
            self._object_store.close()
        finally:
            self._database.dispose()


HANDLERS: dict[JobKind, JobHandler] = {}


def register_handler(job_kind: JobKind, handler: JobHandler) -> None:
    if job_kind in HANDLERS:
        raise ValueError(f"worker handler already registered: {job_kind.value}")
    HANDLERS[job_kind] = handler


def build_runtime_handlers(
    *,
    object_store: ObjectStore,
    session_factory: SessionFactory,
    settings: Settings | None = None,
) -> dict[JobKind, JobHandler]:
    from cairn_worker.archive import build_archive_handler
    from cairn_worker.feishu_sync import build_feishu_sync_handler
    from cairn_worker.indexing import build_index_handler

    configured = settings or Settings()
    handlers = dict(HANDLERS)
    if JobKind.INDEX_RESOURCE_VERSION not in handlers:
        handlers[JobKind.INDEX_RESOURCE_VERSION] = build_index_handler(
            object_store, OpenAIEmbeddingClient.from_settings(configured)
        )
    handlers.setdefault(
        JobKind.SYNC_FEISHU_SOURCE,
        build_feishu_sync_handler(object_store=object_store),
    )
    handlers.setdefault(
        JobKind.EXPAND_ARCHIVE,
        build_archive_handler(
            object_store=object_store,
            session_factory=session_factory,
        ),
    )
    ensure_complete_handlers(handlers)
    return handlers


def build_runtime() -> WorkerRuntime:
    settings = Settings()
    configure_worker_logging(settings.log_level)
    database = Database(settings.database_url)
    try:
        object_store = Boto3ObjectStore.from_settings(settings)
    except Exception:
        database.dispose()
        raise
    handlers = build_runtime_handlers(
        settings=settings,
        object_store=object_store,
        session_factory=database.session_factory,
    )
    return WorkerRuntime(
        settings=settings,
        database=database,
        object_store=object_store,
        handlers=handlers,
        worker_id=f"{socket.gethostname()}:{os.getpid()}",
    )


def main(argv: list[str] | None = None, *, runtime: Runtime | None = None) -> int:
    arguments = list(sys.argv[1:] if argv is None else argv)
    if arguments not in (["serve"], ["--once"], ["preflight"]):
        print("Usage: cairn-worker [serve|--once|preflight]", file=sys.stderr)
        return 2
    owns_runtime = runtime is None
    current_runtime = runtime
    try:
        current_runtime = current_runtime or build_runtime()
        runtime_settings = getattr(current_runtime, "_settings", None)
        if isinstance(runtime_settings, Settings):
            configure_worker_logging(runtime_settings.log_level)
        current_runtime.preflight()
        if arguments == ["serve"]:
            current_runtime.serve()
        elif arguments == ["--once"]:
            current_runtime.run_once()
        return 0
    except Exception as error:  # noqa: BLE001 -- CLI converts configuration/infrastructure failure to exit 1.
        logger.error(
            "Worker startup failed error_type=%s",
            type(error).__name__,
            extra={"error_type": type(error).__name__},
        )
        print("worker startup failed", file=sys.stderr)
        return 1
    finally:
        if owns_runtime and current_runtime is not None:
            current_runtime.close()


__all__ = [
    "HANDLERS",
    "REQUIRED_JOB_KINDS",
    "HeartbeatController",
    "Runtime",
    "WorkerRuntime",
    "build_runtime",
    "build_runtime_handlers",
    "check_embedding_ready",
    "configure_worker_logging",
    "ensure_complete_handlers",
    "main",
    "register_handler",
    "run_once",
    "validate_worker_id",
]
