import io
import socket
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Self

import pytest
from cairn_desktop import runtime


def _settings_values() -> runtime.DesktopSettingsFile:
    return {
        "version": 1,
        "databasePassword": "a" * 64,
        "csrfSecret": "b" * 64,
        "rateLimitSecret": "c" * 64,
        "searchSecret": "d" * 64,
        "objectSecret": "e" * 64,
    }


def test_prepare_database_enforces_scram_sha_256(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    import alembic.command
    import psycopg

    connect_calls: list[dict[str, object]] = []
    alembic_urls: list[str] = []

    class FakeCursor:
        def fetchone(self) -> tuple[int]:
            return (1,)

    class FakeConnection:
        def __enter__(self) -> Self:
            return self

        def __exit__(self, *_: object) -> None:
            return None

        def execute(self, _sql: str) -> FakeCursor:
            return FakeCursor()

    def fake_connect(**kwargs: object) -> FakeConnection:
        connect_calls.append(dict(kwargs))
        return FakeConnection()

    def fake_upgrade(config: Any, revision: str) -> None:
        assert revision == "head"
        alembic_urls.append(config.get_main_option("sqlalchemy.url"))

    monkeypatch.setattr(psycopg, "connect", fake_connect)
    monkeypatch.setattr(alembic.command, "upgrade", fake_upgrade)

    url = runtime.prepare_database(tmp_path / "bundle", _settings_values(), 54321)

    assert len(connect_calls) == 1
    assert connect_calls[0]["require_auth"] == "scram-sha-256"
    assert url.endswith("/cairn?require_auth=scram-sha-256")
    assert alembic_urls == [url]


def test_running_database_enforces_scram_and_bounded_pg_ctl_timeout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    import psycopg

    connect_calls: list[dict[str, object]] = []
    stop_calls: list[tuple[list[str], float]] = []

    class FakePostgres:
        pid = 4242

        def __init__(self) -> None:
            self.stopped = False
            self.killed = False
            self.waits: list[float] = []

        def poll(self) -> int | None:
            return 0 if self.stopped else None

        def kill(self) -> None:
            self.killed = True
            self.stopped = True

        def wait(self, timeout: float | None = None) -> int:
            if timeout is not None:
                self.waits.append(timeout)
            self.stopped = True
            return 0

    class FakeConnection:
        def __enter__(self) -> Self:
            return self

        def __exit__(self, *_: object) -> None:
            return None

    fake_proc = FakePostgres()
    monkeypatch.setattr(runtime, "initialize_database", lambda *args: None)
    monkeypatch.setattr(runtime.subprocess, "Popen", lambda *args, **kwargs: fake_proc)

    def fake_connect(**kwargs: object) -> FakeConnection:
        connect_calls.append(dict(kwargs))
        return FakeConnection()

    def fake_run_command(arguments: list[object], _log: object, *, timeout: float = 90) -> None:
        stop_calls.append(([str(arg) for arg in arguments], timeout))
        fake_proc.stopped = True

    monkeypatch.setattr(psycopg, "connect", fake_connect)
    monkeypatch.setattr(runtime, "run_command", fake_run_command)

    with runtime.running_database(tmp_path / "bundle", tmp_path / "data", _settings_values(), None):
        pass

    assert len(connect_calls) == 1
    assert connect_calls[0]["require_auth"] == "scram-sha-256"
    assert len(stop_calls) == 1
    args, timeout = stop_calls[0]
    assert "stop" in args
    assert timeout <= 25
    assert not fake_proc.killed


def test_running_database_preserves_startup_error_when_pg_ctl_stop_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    import psycopg

    class HungPostgres:
        pid = 5151

        def __init__(self) -> None:
            self.killed = False
            self.waited = False

        def poll(self) -> int | None:
            return -9 if self.killed else None

        def kill(self) -> None:
            self.killed = True

        def wait(self, timeout: float | None = None) -> int:
            del timeout
            self.waited = True
            return -9

    fake_proc = HungPostgres()
    monkeypatch.setattr(runtime, "initialize_database", lambda *args: None)
    monkeypatch.setattr(runtime.subprocess, "Popen", lambda *args, **kwargs: fake_proc)

    def fail_connect(**_kwargs: object) -> object:
        raise psycopg.OperationalError("connection refused")

    clock = iter([0.0, 100.0, 100.0])
    monkeypatch.setattr(runtime.time, "monotonic", lambda: next(clock, 100.0))
    monkeypatch.setattr(psycopg, "connect", fail_connect)

    def fail_pg_ctl(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("pg_ctl.exe failed (1); see runtime.log")

    monkeypatch.setattr(runtime, "run_command", fail_pg_ctl)

    with (
        pytest.raises(RuntimeError, match="Bundled PostgreSQL did not become ready"),
        runtime.running_database(tmp_path / "bundle", tmp_path / "data", _settings_values(), None),
    ):
        pass

    assert fake_proc.killed is True
    assert fake_proc.waited is True


def test_running_database_kills_postgres_and_raises_on_normal_shutdown_pg_ctl_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    import psycopg

    class StuckPostgres:
        pid = 6161

        def __init__(self) -> None:
            self.killed = False
            self.waited = False

        def poll(self) -> int | None:
            return -9 if self.killed else None

        def kill(self) -> None:
            self.killed = True

        def wait(self, timeout: float | None = None) -> int:
            del timeout
            self.waited = True
            return -9

    class FakeConnection:
        def __enter__(self) -> Self:
            return self

        def __exit__(self, *_: object) -> None:
            return None

    fake_proc = StuckPostgres()
    monkeypatch.setattr(runtime, "initialize_database", lambda *args: None)
    monkeypatch.setattr(runtime.subprocess, "Popen", lambda *args, **kwargs: fake_proc)
    monkeypatch.setattr(psycopg, "connect", lambda **_kwargs: FakeConnection())

    def fail_pg_ctl(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("pg_ctl.exe failed (1); see runtime.log")

    monkeypatch.setattr(runtime, "run_command", fail_pg_ctl)

    with (
        pytest.raises(RuntimeError, match="pg_ctl.exe failed"),
        runtime.running_database(tmp_path / "bundle", tmp_path / "data", _settings_values(), None),
    ):
        pass

    assert fake_proc.killed is True
    assert fake_proc.waited is True


@pytest.mark.parametrize("failing_step", ["load_workspace", "create_app", "worker_runtime"])
def test_prepare_app_disposes_databases_on_startup_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failing_step: str
):
    import cairn_api.app
    import cairn_api.db.session
    import cairn_worker.runner
    from cairn_desktop import embedding_binding, models, workspace

    class FakeTransaction:
        def __enter__(self) -> object:
            return object()

        def __exit__(self, *_: object) -> None:
            return None

    class FakeSessionFactory:
        def begin(self) -> FakeTransaction:
            return FakeTransaction()

    class FakeDatabase:
        def __init__(self, url: str) -> None:
            self.url = url
            self.disposed = False
            self.session_factory = FakeSessionFactory()
            created_dbs.append(self)

        def dispose(self) -> None:
            self.disposed = True

    created_dbs: list[FakeDatabase] = []

    class FakeApp:
        def __init__(self) -> None:
            self.state = SimpleNamespace()

        def include_router(self, _router: object) -> None:
            return None

        def get(self, *_args: object, **_kwargs: object):
            return lambda fn: fn

        def add_middleware(self, *_args: object, **_kwargs: object) -> None:
            return None

    monkeypatch.setattr(
        runtime,
        "prepare_database",
        lambda *_args: "postgresql+psycopg://cairn:pw@127.0.0.1:5432/cairn?require_auth=scram-sha-256",
    )
    monkeypatch.setattr(models, "load_models", lambda _data: models.DesktopModels())
    monkeypatch.setattr(cairn_api.db.session, "Database", FakeDatabase)
    monkeypatch.setattr(
        embedding_binding,
        "bind_embedding_profile",
        lambda _session, _emb: SimpleNamespace(provider_key="default", model="text-embedding-v4"),
    )
    monkeypatch.setattr(runtime, "build_desktop_handlers", lambda *_args: {})

    if failing_step == "load_workspace":
        monkeypatch.setattr(
            workspace,
            "load_workspace",
            lambda *_args: (_ for _ in ()).throw(RuntimeError("workspace boom")),
        )
    else:
        monkeypatch.setattr(workspace, "load_workspace", lambda *_args: object())

    if failing_step == "create_app":
        monkeypatch.setattr(
            cairn_api.app,
            "create_app",
            lambda **_kwargs: (_ for _ in ()).throw(RuntimeError("create_app boom")),
        )
    else:
        monkeypatch.setattr(cairn_api.app, "create_app", lambda **_kwargs: FakeApp())

    if failing_step == "worker_runtime":
        monkeypatch.setattr(
            cairn_worker.runner,
            "WorkerRuntime",
            lambda **_kwargs: (_ for _ in ()).throw(RuntimeError("worker boom")),
        )

    with pytest.raises(RuntimeError, match="boom"):
        runtime.prepare_app(
            tmp_path / "bundle",
            tmp_path / "data",
            _settings_values(),
            "http://127.0.0.1:50000",
            54321,
        )

    expected_count = 2 if failing_step == "worker_runtime" else 1
    assert len(created_dbs) == expected_count
    assert all(db.disposed is True for db in created_dbs)


@pytest.mark.parametrize("inject_body_error", [False, True])
def test_serve_app_runs_full_cleanup_when_worker_join_times_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, inject_body_error: bool
):
    import uvicorn

    release_worker = threading.Event()
    join_calls: list[tuple[str, float | None]] = []
    opened_sockets: list[socket.socket] = []

    real_reserve_port = runtime.reserve_port

    def tracking_reserve_port() -> socket.socket:
        sock = real_reserve_port()
        opened_sockets.append(sock)
        return sock

    class FakeWorkerDatabase:
        def __init__(self) -> None:
            self.disposed = False

        def dispose(self) -> None:
            self.disposed = True

    class FakeWorker:
        def __init__(self) -> None:
            self.closed = False
            self.database = FakeWorkerDatabase()

        def run_once(self) -> bool:
            release_worker.wait(5)
            return False

        def close(self) -> None:
            self.closed = True
            self.database.dispose()

    class FakeServer:
        def __init__(self, config: object) -> None:
            self.config = config
            self.started = False
            self.should_exit = False

        def run(self, sockets: list[socket.socket]) -> None:
            assert len(sockets) == 1
            self.started = True
            while not self.should_exit:
                time.sleep(0.01)

    class FakePostgres:
        pid = 7777

        def __init__(self) -> None:
            self.polls = 0

        def poll(self) -> int | None:
            self.polls += 1
            if inject_body_error and self.polls >= 1:
                return 1
            return None

    fake_worker = FakeWorker()
    fake_app = SimpleNamespace(
        state=SimpleNamespace(desktop_model_status={"corrupt": False}, database=None)
    )

    monkeypatch.setattr(runtime, "reserve_port", tracking_reserve_port)
    monkeypatch.setattr(
        runtime,
        "prepare_app",
        lambda *_args: (fake_app, fake_worker, "test-token"),
    )
    monkeypatch.setattr(uvicorn, "Server", FakeServer)
    block_stdin = threading.Event()
    if inject_body_error:

        class BlockingStdin:
            def readline(self) -> str:
                block_stdin.wait(5)
                return ""

        monkeypatch.setattr(runtime.sys, "stdin", BlockingStdin())
    else:
        monkeypatch.setattr(runtime.sys, "stdin", io.StringIO(""))

    real_join = threading.Thread.join

    def fast_join(self: threading.Thread, timeout: float | None = None) -> None:
        join_calls.append((self.name, timeout))
        if self.name == "cairn-worker":
            # Simulate worker_thread timing out without waiting 25 real seconds.
            return
        real_join(self, timeout=timeout)

    monkeypatch.setattr(threading.Thread, "join", fast_join)

    try:
        if inject_body_error:
            with pytest.raises(RuntimeError, match="exited unexpectedly"):
                runtime._serve_app(  # pyright: ignore[reportPrivateUsage]
                    tmp_path / "bundle",
                    tmp_path / "data",
                    _settings_values(),
                    None,
                    54321,
                    FakePostgres(),  # type: ignore[arg-type]
                )
        else:
            with pytest.raises(RuntimeError, match="Desktop service shutdown timed out"):
                runtime._serve_app(  # pyright: ignore[reportPrivateUsage]
                    tmp_path / "bundle",
                    tmp_path / "data",
                    _settings_values(),
                    None,
                    54321,
                    FakePostgres(),  # type: ignore[arg-type]
                )
    finally:
        release_worker.set()
        block_stdin.set()

    assert join_calls == [("cairn-worker", 25), ("cairn-api", 20)]
    assert fake_worker.closed is True
    assert fake_worker.database.disposed is True
    assert len(opened_sockets) == 1
    assert opened_sockets[0].fileno() == -1
