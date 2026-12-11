from functools import lru_cache
from typing import Any

import pytest
from cairn_api.app import create_app
from cairn_api.db.session import Database
from cairn_api.knowledge.object_store import Boto3ObjectStore
from cairn_api.settings import Settings


@lru_cache(maxsize=1)
def _build_default_openapi_schema() -> dict[str, Any]:
    settings = Settings(
        environment="test",
        database_url="postgresql+psycopg://unused/unused",
        _env_file=None,  # pyright: ignore[reportCallIssue]
    )
    database = Database(settings.database_url)
    object_store = Boto3ObjectStore.from_settings(settings)
    try:
        app = create_app(settings, database, object_store)
        return app.openapi()
    finally:
        try:
            database.dispose()
        finally:
            object_store.close()


@pytest.fixture(scope="session")
def default_openapi_schema() -> dict[str, Any]:
    """Return the cached default OpenAPI schema for read-only contract assertions."""
    return _build_default_openapi_schema()
