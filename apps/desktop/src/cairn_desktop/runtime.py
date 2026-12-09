"""Windows desktop supervisor: one private database, API and ingestion worker."""

from __future__ import annotations

import argparse
import json
import logging
import os
import secrets
import socket
import subprocess
import sys
import threading
import time
from collections.abc import Generator, Mapping, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import IO, TYPE_CHECKING, Any, TypedDict, cast

from cairn_desktop.data import (
    SETTINGS_SECRET_KEYS,
    DataLock,
    backup_data,
    is_valid_settings,
    restore_data,
    validate_data_directory,
)

if TYPE_CHECKING:
    from cairn_api.knowledge.models import JobKind
    from cairn_api.knowledge.object_store import ObjectStore
    from cairn_api.settings import Settings
    from cairn_worker.runner import JobHandler, SessionFactory, WorkerRuntime
    from fastapi import FastAPI
    from pydantic_settings import BaseSettings, PydanticBaseSettingsSource

    from cairn_desktop.models import DesktopModels

logger = logging.getLogger(__name__)
def _creation_flags() -> int:
    return 0x08000000 if sys.platform == "win32" else 0


class DesktopSettingsFile(TypedDict):
    version: int
    databasePassword: str
    csrfSecret: str
    rateLimitSecret: str
    searchSecret: str
    objectSecret: str


def run_command(
    arguments: Sequence[str | Path],
    log: IO[str] | None,
    *,
    timeout: float = 90,
) -> None:
    result = subprocess.run(
        [str(value) for value in arguments],
        stdout=log,
        stderr=log,
        stdin=subprocess.DEVNULL,
        timeout=timeout,
        creationflags=_creation_flags(),
        check=False,
    )
    if result.returncode:
        raise RuntimeError(
            f"{Path(arguments[0]).name} failed ({result.returncode}); see runtime.log"
        )


def protect_directory(directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    # Limit this app-owned directory to its current user, SYSTEM and administrators.
    import csv

    identity = subprocess.check_output(
        ["whoami", "/user", "/fo", "csv", "/nh"],
        creationflags=_creation_flags(),
        text=True,
    )
    sid = next(csv.reader([identity.strip()]))[1]
    subprocess.run(
        [
            "icacls",
            str(directory),
            "/inheritance:r",
            "/grant:r",
            f"*{sid}:(OI)(CI)F",
            "*S-1-5-18:(OI)(CI)F",
            "*S-1-5-32-544:(OI)(CI)F",
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        creationflags=_creation_flags(),
    )


def load_settings(directory: Path) -> DesktopSettingsFile:
    path = directory / "settings.json"
    if not path.exists():
        if (directory / "postgres" / "PG_VERSION").exists():
            raise RuntimeError("Existing database has no settings.json; restore a complete backup")
        generated: dict[str, object] = {
            "version": 1,
            **{name: secrets.token_hex(32) for name in SETTINGS_SECRET_KEYS},
        }
        with path.open("x", encoding="utf-8") as output:
            json.dump(generated, output)
            output.flush()
            os.fsync(output.fileno())
    values: object = json.loads(path.read_text(encoding="utf-8"))
    if not is_valid_settings(values):
        raise RuntimeError("Invalid desktop settings.json; no data has been reset")
    return cast(DesktopSettingsFile, values)


def reserve_port() -> socket.socket:
    handle = socket.socket()
    if sys.platform == "win32":
        handle.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    handle.bind(("127.0.0.1", 0))
    return handle


def initialize_database(
    bundle: Path,
    data: Path,
    values: DesktopSettingsFile,
    log: IO[str] | None,
) -> None:
    cluster = data / "postgres"
    if (cluster / "PG_VERSION").exists():
        if (cluster / "PG_VERSION").read_text().strip() != "18":
            raise RuntimeError("Database major version differs from this PostgreSQL 18 bundle")
        return
    if cluster.exists():
        raise RuntimeError("Incomplete database directory; move it aside or restore a backup")
    password_file = data / ".initdb-password"
    try:
        password_file.write_text(values["databasePassword"], encoding="utf-8")
        run_command(
            [
                bundle / "postgres/bin/initdb.exe",
                "-D",
                cluster,
                "--username=cairn",
                "--auth=scram-sha-256",
                "--encoding=UTF8",
                "--no-locale",
                f"--pwfile={password_file}",
            ],
            log,
        )
    finally:
        password_file.unlink(missing_ok=True)


def prepare_database(bundle: Path, values: DesktopSettingsFile, pg_port: int) -> str:
    import psycopg
    from alembic import command
    from alembic.config import Config

    password = values["databasePassword"]
    with psycopg.connect(
        host="127.0.0.1",
        port=pg_port,
        user="cairn",
        password=password,
        dbname="postgres",
        require_auth="scram-sha-256",
        autocommit=True,
    ) as connection:
        if not connection.execute("SELECT 1 FROM pg_database WHERE datname = 'cairn'").fetchone():
            connection.execute("CREATE DATABASE cairn")
    url = (
        f"postgresql+psycopg://cairn:{password}@127.0.0.1:{pg_port}/cairn"
        "?require_auth=scram-sha-256"
    )
    migrations = Config()
    migrations.set_main_option("script_location", str(bundle / "migrations"))
    migrations.set_main_option("sqlalchemy.url", url)
    command.upgrade(migrations, "head")
    return url


def build_desktop_settings(
    values: Mapping[str, object],
    origin: str,
    url: str,
    models: DesktopModels,
    provider_key: str,
    embedding_model: str,
) -> Settings:
    from cairn_api.settings import AnswerModelSettings, Settings
    from pydantic import AnyHttpUrl, SecretStr
    from pydantic_settings import SettingsConfigDict

    class DesktopSettings(Settings):
        model_config = SettingsConfigDict(
            env_file=None,
            extra="ignore",
            populate_by_name=True,
            hide_input_in_errors=True,
        )

        @classmethod
        def settings_customise_sources(
            cls,
            settings_cls: type[BaseSettings],
            init_settings: PydanticBaseSettingsSource,
            env_settings: PydanticBaseSettingsSource,
            dotenv_settings: PydanticBaseSettingsSource,
            file_secret_settings: PydanticBaseSettingsSource,
        ) -> tuple[PydanticBaseSettingsSource, ...]:
            return (init_settings,)

    embedding = models.embedding
    ordered_answers = sorted(
        models.answer_models,
        key=lambda item: item.id != models.default_model_id,
    )
    return DesktopSettings(
        database_url=url,
        app_url=AnyHttpUrl(origin),
        cors_origins=[origin],
        csrf_secret=str(values["csrfSecret"]),
        auth_rate_limit_secret=str(values["rateLimitSecret"]),
        search_audit_secret=SecretStr(str(values["searchSecret"])),
        answer_models=[
            AnswerModelSettings(
                id=item.id,
                name=item.name,
                model=item.model,
                protocol=item.protocol,
                base_url=item.base_url,
                api_key=item.api_key,
            )
            for item in ordered_answers
        ],
        embedding_base_url=embedding.base_url if embedding else AnyHttpUrl("http://127.0.0.1:9/v1"),
        embedding_model=embedding_model,
        embedding_provider_key=provider_key,
        embedding_api_key=embedding.api_key
        if embedding
        else SecretStr("desktop-indexing-paused"),
        embedding_dimensions=1024,
    )


class PausedEmbeddingClient:
    dimensions: int = 1024

    def __init__(self, provider_key: str, model: str) -> None:
        self.provider_key = provider_key
        self.model = model

    def embed_query(self, query: str) -> list[float]:
        del query
        from cairn_api.knowledge.search_service import EmbeddingUnavailable

        raise EmbeddingUnavailable()


def build_desktop_handlers(
    store: ObjectStore,
    session_factory: SessionFactory,
    settings: Settings,
) -> dict[JobKind, JobHandler]:
    from cairn_api.knowledge.models import JobKind
    from cairn_worker.feishu_credentials import FeishuCredentialResolver
    from cairn_worker.feishu_sync import build_feishu_sync_handler
    from cairn_worker.runner import build_runtime_handlers

    handlers = build_runtime_handlers(
        object_store=store, session_factory=session_factory, settings=settings
    )
    # The desktop has no source-credential settings. Never inherit server-only
    # environment credentials when a restored source job is encountered.
    handlers[JobKind.SYNC_FEISHU_SOURCE] = build_feishu_sync_handler(
        object_store=store, resolver=FeishuCredentialResolver.from_environment({})
    )
    return handlers


def prepare_app(
    bundle: Path,
    data: Path,
    values: DesktopSettingsFile,
    origin: str,
    pg_port: int,
) -> tuple[FastAPI, WorkerRuntime, str]:
    from cairn_api.app import create_app
    from cairn_api.db.session import Database
    from cairn_worker.runner import WorkerRuntime
    from fastapi import HTTPException
    from starlette.responses import FileResponse

    from cairn_desktop.embedding_binding import bind_embedding_profile
    from cairn_desktop.http import DesktopAccess
    from cairn_desktop.models import load_models, public_status
    from cairn_desktop.object_store import LocalObjectStore
    from cairn_desktop.workspace import load_workspace

    url = prepare_database(bundle, values, pg_port)
    models = load_models(data)
    database = Database(url)
    worker_database: Database | None = None
    worker: WorkerRuntime | None = None
    try:
        with database.session_factory.begin() as session:
            profile = bind_embedding_profile(session, models.embedding)
            provider_key, embedding_model = profile.provider_key, profile.model
        settings = build_desktop_settings(
            values, origin, url, models, provider_key, embedding_model
        )
        store = LocalObjectStore(data / "objects", origin, bytes.fromhex(values["objectSecret"]))
        app = create_app(
            settings=settings,
            database=database,
            object_store=store,
            embedding_client=None
            if models.embedding
            else PausedEmbeddingClient(provider_key, embedding_model),
            desktop_workspace=load_workspace(bundle, data),
        )
        app.state.desktop_model_status = public_status(models)
        app.include_router(store.router())
        worker_database = Database(url)
        worker = WorkerRuntime(
            settings=settings,
            database=worker_database,
            object_store=store,
            handlers=build_desktop_handlers(store, worker_database.session_factory, settings),
            worker_id=f"desktop:{os.getpid()}",
            indexing_enabled=models.embedding is not None,
        )
        web = (bundle / "web").resolve()

        @app.get("/{path:path}", include_in_schema=False)
        def frontend(path: str) -> FileResponse:  # pyright: ignore[reportUnusedFunction]
            target = (web / path).resolve()
            if not target.is_relative_to(web) or path.startswith(("api/", "desktop/")):
                raise HTTPException(404)
            if not target.is_file():
                if Path(path).suffix:
                    raise HTTPException(404)
                target = web / "index.html"
            return FileResponse(target, headers={"Cache-Control": "no-store"})

        token = secrets.token_hex(32)
        app.add_middleware(DesktopAccess, origin=origin, token=token)
        return app, worker, token
    except BaseException:
        try:
            if worker is not None:
                worker.close()
            elif worker_database is not None:
                worker_database.dispose()
        finally:
            database.dispose()
        raise


@contextmanager
def running_database(
    bundle: Path,
    data: Path,
    values: DesktopSettingsFile,
    log: IO[str] | None,
) -> Generator[tuple[int, subprocess.Popen[bytes]]]:
    import psycopg

    initialize_database(bundle, data, values, log)
    cluster = data / "postgres"
    with reserve_port() as port_socket:
        pg_port = int(port_socket.getsockname()[1])
    postgres: subprocess.Popen[bytes] | None = None
    try:
        postgres = subprocess.Popen(
            [
                str(bundle / "postgres/bin/postgres.exe"),
                "-D",
                str(cluster),
                "-h",
                "127.0.0.1",
                "-p",
                str(pg_port),
                "-c",
                "unix_socket_directories=",
            ],
            stdout=log,
            stderr=log,
            stdin=subprocess.DEVNULL,
            creationflags=_creation_flags(),
        )
        deadline = time.monotonic() + 45
        while True:
            if postgres.poll() is not None:
                raise RuntimeError("Bundled PostgreSQL exited during startup; see runtime.log")
            try:
                with psycopg.connect(
                    host="127.0.0.1",
                    port=pg_port,
                    user="cairn",
                    password=values["databasePassword"],
                    dbname="postgres",
                    require_auth="scram-sha-256",
                    connect_timeout=2,
                ):
                    break
            except psycopg.OperationalError:
                if time.monotonic() >= deadline:
                    raise RuntimeError(
                        "Bundled PostgreSQL did not become ready; see runtime.log"
                    ) from None
                time.sleep(0.1)
        yield pg_port, postgres
    finally:
        if postgres is not None and postgres.poll() is None:
            active_exception = sys.exc_info()[0] is not None
            try:
                run_command(
                    [
                        bundle / "postgres/bin/pg_ctl.exe",
                        "-D",
                        cluster,
                        "stop",
                        "-m",
                        "fast",
                        "-w",
                        "-t",
                        "20",
                    ],
                    log,
                    timeout=25,
                )
                postgres.wait(timeout=5)
            except Exception:
                logger.exception("Failed to stop bundled PostgreSQL cleanly; terminating process")
                if postgres.poll() is None:
                    try:
                        postgres.kill()
                    except OSError:
                        pass
                    try:
                        postgres.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        logger.error("Timed out waiting for terminated PostgreSQL process")
                if not active_exception:
                    raise


def serve(bundle: Path, data: Path, log: IO[str] | None) -> None:
    values = load_settings(data)
    with running_database(bundle, data, values, log) as (pg_port, postgres):
        _serve_app(bundle, data, values, log, pg_port, postgres)


def check_model_binding(
    bundle: Path,
    data: Path,
    models: DesktopModels,
    log: IO[str] | None,
) -> None:
    from cairn_api.db.session import Database

    from cairn_desktop.embedding_binding import bind_embedding_profile

    values = load_settings(data)
    with running_database(bundle, data, values, log) as (pg_port, _postgres):
        url = prepare_database(bundle, values, pg_port)
        database = Database(url)
        try:
            with database.session_factory.begin() as session:
                bind_embedding_profile(session, models.embedding, apply=False)
        finally:
            database.dispose()


def configure_model_settings(
    bundle: Path,
    data: Path,
    payload: object,
    log: IO[str] | None,
) -> dict[str, object]:
    from cairn_desktop.models import prepare_model_update, public_status, save_models

    candidate = prepare_model_update(data, payload)
    if candidate.embedding is not None:
        check_model_binding(bundle, data, candidate, log)
    save_models(data, candidate)
    return public_status(candidate)


def _serve_app(
    bundle: Path,
    data: Path,
    values: DesktopSettingsFile,
    log: IO[str] | None,
    pg_port: int,
    postgres: subprocess.Popen[bytes],
) -> None:
    del log
    import uvicorn

    api_socket = reserve_port()
    api_socket.listen(128)
    api_port = int(api_socket.getsockname()[1])
    origin = f"http://127.0.0.1:{api_port}"
    app: FastAPI | None = None
    worker: WorkerRuntime | None = None
    api_thread: threading.Thread | None = None
    worker_thread: threading.Thread | None = None
    stop = threading.Event()
    failures: list[BaseException] = []
    server: uvicorn.Server | None = None
    try:
        app, worker, token = prepare_app(bundle, data, values, origin, pg_port)
        server = uvicorn.Server(
            uvicorn.Config(
                app,
                access_log=False,
                log_level="warning",
                proxy_headers=False,
                timeout_graceful_shutdown=15,
            )
        )
        running_server = server
        running_worker = worker

        def run_api() -> None:
            try:
                running_server.run(sockets=[api_socket])
            except (Exception, SystemExit) as error:
                logger.exception("Desktop API stopped")
                failures.append(error)
                stop.set()

        def run_worker() -> None:
            try:
                while not stop.is_set():
                    if not running_worker.run_once():
                        stop.wait(0.5)
            except Exception as error:
                logger.exception("Desktop worker stopped")
                failures.append(error)
                stop.set()

        api_thread = threading.Thread(target=run_api, name="cairn-api", daemon=True)
        api_thread.start()
        deadline = time.monotonic() + 30
        while not server.started:
            if not api_thread.is_alive() or time.monotonic() > deadline:
                raise RuntimeError("Desktop API did not become ready")
            time.sleep(0.05)
        worker_thread = threading.Thread(target=run_worker, name="cairn-worker", daemon=True)
        worker_thread.start()
        print(
            json.dumps(
                {
                    "origin": origin,
                    "token": token,
                    "cookie": f"cairn_desktop_{api_port}",
                    "pid": os.getpid(),
                    "postgresPid": postgres.pid,
                    "postgresPort": pg_port,
                    "modelStatus": app.state.desktop_model_status,
                }
            ),
            flush=True,
        )

        def read_commands() -> None:
            # EOF means the native shell disappeared, so never leave services running.
            sys.stdin.readline()
            stop.set()

        threading.Thread(target=read_commands, daemon=True).start()
        while not stop.wait(0.25):
            if (
                postgres.poll() is not None
                or not api_thread.is_alive()
                or not worker_thread.is_alive()
            ):
                raise RuntimeError("A desktop service exited unexpectedly; see runtime.log")
        if failures:
            raise RuntimeError("A desktop service failed; see runtime.log") from failures[0]
    finally:
        active_exception = sys.exc_info()[0] is not None
        stop.set()
        if server is not None:
            server.should_exit = True
        timed_out: list[str] = []
        try:
            for thread, timeout in ((worker_thread, 25), (api_thread, 20)):
                if thread is not None:
                    thread.join(timeout=timeout)
                    if thread.is_alive():
                        timed_out.append(thread.name)
        finally:
            try:
                if worker is not None:
                    worker.close()
            finally:
                try:
                    if app is not None and (
                        api_thread is None
                        or api_thread.is_alive()
                        or not (server and server.started)
                    ):
                        app_db: Any = getattr(getattr(app, "state", None), "database", None)
                        if app_db is not None:
                            app_db.dispose()
                finally:
                    api_socket.close()
        if timed_out:
            if active_exception:
                logger.error(
                    "Desktop service shutdown timed out (%s) while handling another error",
                    ", ".join(timed_out),
                )
            else:
                raise RuntimeError(
                    "Desktop service shutdown timed out; restart will recover the database"
                )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "command",
        choices=["serve", "backup", "restore", "model-status", "model-configure", "model-test"],
    )
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--archive", type=Path)
    args = parser.parse_args()
    if sys.platform != "win32":
        parser.error("The current desktop feasibility bundle supports Windows only")
    from cairn_desktop.windows import contain_process_tree

    job = contain_process_tree()
    assert job
    command_name = cast(str, args.command)
    bundle_path = cast(Path, args.bundle)
    data_path = cast(Path, args.data)
    archive_path = cast(Path | None, args.archive)
    if command_name == "restore":
        if archive_path is None:
            parser.error("restore requires --archive")
        restore_data(archive_path, data_path)
        protect_directory(data_path)
        print("Restored to " + str(data_path))
        return 0
    validate_data_directory(data_path)
    protect_directory(data_path)
    from cairn_desktop.models import ModelSettingsError

    with DataLock(data_path):
        (data_path / "logs").mkdir(exist_ok=True)
        with (data_path / "logs/runtime.log").open("a", encoding="utf-8", buffering=1) as log:
            logging.basicConfig(stream=log, level=logging.INFO)
            try:
                if command_name == "model-status":
                    from cairn_desktop.models import model_status

                    load_settings(data_path)
                    print(json.dumps(model_status(data_path)), flush=True)
                elif command_name in {"model-configure", "model-test"}:
                    load_settings(data_path)
                    from cairn_desktop.models import MAX_MODEL_FILE_BYTES

                    raw = sys.stdin.buffer.read(MAX_MODEL_FILE_BYTES + 1)
                    if len(raw) > MAX_MODEL_FILE_BYTES:
                        raise ModelSettingsError("模型配置输入过大。")
                    try:
                        payload: object = json.loads(raw)
                    except (ValueError, UnicodeError):
                        raise ModelSettingsError("模型配置不是有效JSON。") from None
                    if command_name == "model-test":
                        from cairn_desktop.model_probe import probe_model_settings

                        result = probe_model_settings(data_path, payload)
                    else:
                        result = configure_model_settings(bundle_path, data_path, payload, log)
                    print(json.dumps(result), flush=True)
                elif command_name == "backup":
                    if archive_path is None:
                        parser.error("backup requires --archive")
                    control = subprocess.check_output(
                        [
                            str(bundle_path / "postgres/bin/pg_controldata.exe"),
                            str(data_path / "postgres"),
                        ],
                        creationflags=_creation_flags(),
                        env={**os.environ, "LC_MESSAGES": "C", "LANG": "C"},
                        text=True,
                    )
                    if not any(
                        line.startswith("Database cluster state:")
                        and line.split(":", 1)[1].strip() == "shut down"
                        for line in control.splitlines()
                    ):
                        raise RuntimeError(
                            "Database must shut down cleanly before backup; start and close Cairn first"
                        )
                    backup_data(data_path, archive_path)
                    print("Backup saved to " + str(archive_path))
                else:
                    serve(bundle_path, data_path, log)
            except ModelSettingsError as error:
                logger.exception("Desktop model settings failed")
                print(
                    f"{error}\n详细日志：{data_path / 'logs/runtime.log'}",
                    file=sys.stderr,
                    flush=True,
                )
                return 1
            except Exception:
                logger.exception("Desktop runtime failed")
                raise
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
