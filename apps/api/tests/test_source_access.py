from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from cairn_api.knowledge.models import (
    KnowledgeResource,
    KnowledgeResourceVersion,
    ResourceSourceType,
)
from cairn_api.knowledge.source_access import source_access_filter, validate_index_source
from sqlalchemy import select
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session


def test_source_access_filter_keeps_knowledge_source_id_sargable_with_safe_uuid_cast() -> None:
    org_id = UUID("00000000-0000-4000-8000-000000000101")
    project_id = UUID("00000000-0000-4000-8000-000000000102")
    statement = (
        select(KnowledgeResource.id)
        .select_from(KnowledgeResource)
        .outerjoin(
            KnowledgeResourceVersion,
            KnowledgeResourceVersion.id == KnowledgeResource.current_version_id,
        )
        .where(source_access_filter(org_id=org_id, project_id=project_id))
    )
    sql = str(statement.compile(dialect=postgresql.dialect())).lower()
    assert "cast(knowledge_sources" not in sql
    assert (
        "knowledge_sources_1.id = case when (knowledge_resources.source_id ~ "
        in sql
    )
    assert "then cast(knowledge_resources.source_id as uuid) end" in sql


def test_validate_index_source_parses_canonical_uuid_for_pk_lookup() -> None:
    org_id, project_id = uuid4(), uuid4()
    resource_id, version_id, source_id = uuid4(), uuid4(), uuid4()
    session = MagicMock(spec=Session)
    session.execute.return_value.one_or_none.return_value = (
        ResourceSourceType.FEISHU,
        str(source_id),
        "Doc123",
        ResourceSourceType.FEISHU,
        str(source_id),
        "Doc123",
    )
    session.scalar.return_value = source_id

    assert (
        validate_index_source(
            session,
            org_id=org_id,
            project_id=project_id,
            resource_id=resource_id,
            version_id=version_id,
            lock_source=True,
        )
        is True
    )
    compiled = session.scalar.call_args.args[0].compile(dialect=postgresql.dialect())
    sql = str(compiled).lower()
    assert "cast(knowledge_sources.id" not in sql
    assert "knowledge_sources.id =" in sql
    assert "for update" in sql
    assert source_id in compiled.params.values()


@pytest.mark.parametrize(
    "bad_source_id",
    [
        "not-a-source",
        "",
        str(uuid4()).upper(),
        "{" + str(uuid4()) + "}",
        uuid4().hex,
    ],
)
def test_validate_index_source_fails_closed_on_invalid_or_noncanonical_uuid(
    bad_source_id: str,
) -> None:
    session = MagicMock(spec=Session)
    session.execute.return_value.one_or_none.return_value = (
        ResourceSourceType.FEISHU,
        bad_source_id,
        "Doc123",
        ResourceSourceType.FEISHU,
        bad_source_id,
        "Doc123",
    )

    assert (
        validate_index_source(
            session,
            org_id=uuid4(),
            project_id=uuid4(),
            resource_id=uuid4(),
            version_id=uuid4(),
            lock_source=False,
        )
        is False
    )
    assert session.scalar.call_count == 0
