from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from cairn_api.db.session import Database, get_db
from sqlalchemy.sql.elements import TextClause


def test_database_check_ready_executes_select_one() -> None:
    connection = MagicMock()
    connection_context = MagicMock()
    connection_context.__enter__.return_value = connection
    engine = MagicMock()
    engine.connect.return_value = connection_context
    database = Database.__new__(Database)
    database.engine = engine

    database.check_ready()

    statement = connection.execute.call_args.args[0]
    assert isinstance(statement, TextClause)
    assert str(statement) == "SELECT 1"


def test_database_dispose_releases_engine() -> None:
    database = Database.__new__(Database)
    database.engine = MagicMock()

    database.dispose()

    database.engine.dispose.assert_called_once_with()


def test_get_db_closes_the_request_session() -> None:
    session = MagicMock()
    session_context = MagicMock()
    session_context.__enter__.return_value = session
    database = SimpleNamespace(session_factory=MagicMock(return_value=session_context))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(database=database)))

    dependency = get_db(request)  # type: ignore[arg-type]
    assert next(dependency) is session

    try:
        next(dependency)
    except StopIteration:
        pass
    else:
        raise AssertionError("database dependency must yield exactly one session")
    session_context.__exit__.assert_called_once_with(None, None, None)


def test_database_configures_expanded_connection_pool(monkeypatch: pytest.MonkeyPatch) -> None:
    from cairn_api.db import session as session_module

    captured: dict[str, object] = {}

    def fake_create_engine(url: str, **kwargs: object) -> MagicMock:
        captured["url"] = url
        captured.update(kwargs)
        return MagicMock()

    monkeypatch.setattr(session_module, "create_engine", fake_create_engine)
    Database("postgresql+psycopg://user:pass@localhost/cairn")

    assert captured["pool_pre_ping"] is True
    assert captured["pool_size"] == 20
    assert captured["max_overflow"] == 20


def test_migration_0025_defines_sharded_lock_and_indexes() -> None:
    import importlib.util
    from pathlib import Path

    from alembic.config import Config
    from alembic.script import ScriptDirectory

    api_dir = Path(__file__).resolve().parents[1]
    config = Config(str(api_dir / "alembic.ini"))
    config.set_main_option("script_location", str(api_dir / "migrations"))
    script = ScriptDirectory.from_config(config)
    rev = script.get_revision("0025_concurrency_and_indexes")
    assert rev is not None and rev.down_revision == "0024_assistant_avatar"

    migration_path = api_dir / "migrations" / "versions" / "0025_concurrency_and_indexes.py"
    source = migration_path.read_text(encoding="utf-8")
    assert "pg_advisory_xact_lock(1128352082, hashtext(NEW.org_id::text))" in source
    assert "SET search_path = pg_catalog, public" in source
    for index_name in (
        "ix_task_dependencies_org_project",
        "ix_project_operations_org_owner_id",
        "ix_project_operations_details_gin",
        "ix_knowledge_imported_skills_scope",
        "ix_knowledge_assistant_settings_scope",
        "ix_upload_sessions_cleanup_expires",
        "ix_upload_sessions_orphans",
        "ix_auth_sessions_expires_at",
        "ix_auth_sessions_revoked_at",
        "ix_tasks_org_project_stage",
        "ix_tasks_org_project_milestone",
        "ix_tasks_org_assignee",
    ):
        assert index_name in source
    spec = importlib.util.spec_from_file_location("m0025", migration_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert callable(module.upgrade) and callable(module.downgrade)


def test_migration_0026_is_single_head_and_defines_hnsw_partial_expression_index() -> None:
    import importlib.util
    from pathlib import Path

    from alembic.config import Config
    from alembic.script import ScriptDirectory

    api_dir = Path(__file__).resolve().parents[1]
    config = Config(str(api_dir / "alembic.ini"))
    config.set_main_option("script_location", str(api_dir / "migrations"))
    script = ScriptDirectory.from_config(config)
    assert script.get_heads() == ["0026_pgvector_hnsw_index"]
    rev = script.get_revision("0026_pgvector_hnsw_index")
    assert rev is not None and rev.down_revision == "0025_concurrency_and_indexes"

    migration_path = api_dir / "migrations" / "versions" / "0026_pgvector_hnsw_index.py"
    source = migration_path.read_text(encoding="utf-8")
    assert "ix_chunk_embeddings_hnsw_1024" in source
    assert "USING hnsw ((embedding::vector(1024)) vector_cosine_ops)" in source
    assert "WHERE vector_dims(embedding) = 1024" in source
    assert 'drop_index("ix_chunk_embeddings_hnsw_1024"' in source
    spec = importlib.util.spec_from_file_location("m0026", migration_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert callable(module.upgrade) and callable(module.downgrade)
