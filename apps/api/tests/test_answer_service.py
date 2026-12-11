from types import SimpleNamespace
from unittest.mock import MagicMock, Mock
from uuid import uuid4

import pytest
from cairn_api.auth.schemas import IdentityContextResponse, UserResponse
from cairn_api.auth.service import RequestAuditContext
from cairn_api.authorization.policy import AuthorizationPolicy
from cairn_api.authorization.types import MembershipRole
from cairn_api.errors import ApiProblem
from cairn_api.knowledge.answer_provider import ProviderAnswer, ProviderParagraph
from cairn_api.knowledge.answer_service import KnowledgeAnswerService
from cairn_api.knowledge.schemas import KnowledgeCitation, KnowledgeSearchResponse
from cairn_api.organizations.schemas import MembershipResponse, OrganizationResponse
from sqlalchemy.orm import Session

AUDIT = RequestAuditContext("req-answer", "198.51.100.9", "answer-test")


def _identity() -> IdentityContextResponse:
    return IdentityContextResponse(
        user=UserResponse(id=uuid4(), email="reader@example.com", display_name="Reader"),
        organization=OrganizationResponse(id=uuid4(), slug="readers", name="Readers"),
        membership=MembershipResponse(id=uuid4(), role=MembershipRole.MEMBER),
        csrf_token="csrf",
    )


def _citation() -> KnowledgeCitation:
    return KnowledgeCitation.model_validate(
        {
            "resource_id": uuid4(),
            "resource_version_id": uuid4(),
            "chunk_id": uuid4(),
            "title": "项目说明.txt",
            "media_type": "text/plain",
            "excerpt": "项目的交付日期是 9 月 30 日。",
            "locator": {"type": "text", "headingPath": [], "lineStart": 1, "lineEnd": 2},
            "score": 0.5,
        }
    )


def _service(search_results: list[KnowledgeCitation]) -> tuple[KnowledgeAnswerService, Mock, Mock]:
    session = MagicMock(spec=Session)
    search = Mock()
    search.search.return_value = KnowledgeSearchResponse(
        retrieval_mode="hybrid", results=search_results
    )
    provider = Mock()
    provider.generate.return_value = ProviderAnswer(
        status="answered",
        paragraphs=[ProviderParagraph(text="交付日期是 9 月 30 日。", citationIds=["S1"])],
    )
    policy = MagicMock(spec=AuthorizationPolicy)
    return (
        KnowledgeAnswerService(session, search, provider, policy=policy, audit_secret=b"a" * 32),
        provider,
        policy,
    )


def test_empty_retrieval_returns_insufficient_without_calling_provider() -> None:
    """Break caught: empty evidence is sent to the generation provider."""
    service, provider, _policy = _service([])

    response = service.answer(
        identity=_identity(), project_id=uuid4(), question="什么时候交付？", audit=AUDIT
    )

    assert response.status == "insufficient_evidence"
    assert response.paragraphs == []
    assert response.citations == []
    provider.generate.assert_not_called()


def test_answer_revalidates_all_evidence_before_and_after_provider(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: deleted or unauthorized evidence remains trusted across provider I/O."""
    citation = _citation()
    service, provider, policy = _service([citation])
    records = Mock(
        return_value=[
            SimpleNamespace(
                resource_id=citation.resource_id,
                resource_version_id=citation.resource_version_id,
                chunk_id=citation.chunk_id,
            )
        ]
    )
    monkeypatch.setattr(
        "cairn_api.knowledge.answer_service.search_repository.load_citations", records
    )

    response = service.answer(
        identity=_identity(), project_id=uuid4(), question="什么时候交付？", audit=AUDIT
    )

    assert records.call_count == 2
    assert policy.require_project.call_count == 2
    provider.generate.assert_called_once()
    assert response.paragraphs[0].citation_ids == ["S1"]
    assert response.citations[0].id == "S1"


def test_changed_evidence_fails_closed_before_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    """Break caught: missing current evidence is sent to the provider."""
    citation = _citation()
    service, provider, _policy = _service([citation])
    monkeypatch.setattr(
        "cairn_api.knowledge.answer_service.search_repository.load_citations", Mock(return_value=[])
    )

    with pytest.raises(ApiProblem) as raised:
        service.answer(
            identity=_identity(), project_id=uuid4(), question="什么时候交付？", audit=AUDIT
        )
    assert (raised.value.status_code, raised.value.code) == (409, "knowledge_changed")
    provider.generate.assert_not_called()


def test_changed_evidence_discards_generated_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    """Break caught: an answer is returned after its source is deleted during generation."""
    citation = _citation()
    service, _provider, _policy = _service([citation])
    valid = SimpleNamespace(
        resource_id=citation.resource_id,
        resource_version_id=citation.resource_version_id,
        chunk_id=citation.chunk_id,
    )
    monkeypatch.setattr(
        "cairn_api.knowledge.answer_service.search_repository.load_citations",
        Mock(side_effect=[[valid], []]),
    )

    with pytest.raises(ApiProblem) as raised:
        service.answer(
            identity=_identity(), project_id=uuid4(), question="什么时候交付？", audit=AUDIT
        )
    assert (raised.value.status_code, raised.value.code) == (409, "knowledge_changed")


def test_permission_revoked_after_search_is_reported_as_knowledge_change(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: post-search revocation leaks project existence via a late 404."""
    citation = _citation()
    service, _provider, policy = _service([citation])
    policy.require_project.side_effect = ApiProblem(
        status_code=404, code="not_found", message="资源不存在"
    )
    monkeypatch.setattr(
        "cairn_api.knowledge.answer_service.search_repository.load_citations", Mock()
    )

    with pytest.raises(ApiProblem) as raised:
        service.answer(
            identity=_identity(), project_id=uuid4(), question="什么时候交付？", audit=AUDIT
        )
    assert (raised.value.status_code, raised.value.code) == (409, "knowledge_changed")


@pytest.mark.parametrize("protocol", ["openai-compatible", "anthropic", "gemini"])
def test_streaming_fails_fast_before_search_for_non_responses_provider(protocol: str) -> None:
    import httpx
    from cairn_api.knowledge.answer_provider import OpenAIAnswerProvider

    session = MagicMock(spec=Session)
    search = Mock()
    provider = OpenAIAnswerProvider(
        base_url="https://provider.example/v1",
        api_key="test-key",
        model="test-model",
        timeout_seconds=5,
        protocol=protocol,  # pyright: ignore[reportArgumentType]
        client=httpx.Client(transport=httpx.MockTransport(lambda _req: httpx.Response(500))),
    )
    assert provider.supports_streaming is False
    service = KnowledgeAnswerService(
        session, search, provider, policy=MagicMock(spec=AuthorizationPolicy), audit_secret=b"a" * 32
    )

    with pytest.raises(ApiProblem) as raised:
        service.answer(
            identity=_identity(),
            project_id=uuid4(),
            question="什么时候交付？",
            audit=AUDIT,
            on_paragraph=lambda _p: None,
        )

    assert (raised.value.status_code, raised.value.code) == (503, "answer_unavailable")
    search.search.assert_not_called()


def test_conversation_append_stream_fails_fast_before_answer_service_for_non_responses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx
    from cairn_api.knowledge import assistant_repository
    from cairn_api.knowledge.answer_models import AnswerModelOption, ConfiguredAnswerModel
    from cairn_api.knowledge.answer_provider import OpenAIAnswerProvider
    from cairn_api.knowledge.conversation_service import KnowledgeConversationService

    session = MagicMock(spec=Session)
    answer_service = Mock()
    provider = OpenAIAnswerProvider(
        base_url="https://provider.example/v1",
        api_key="test-key",
        model="test-model",
        timeout_seconds=5,
        protocol="anthropic",
        client=httpx.Client(transport=httpx.MockTransport(lambda _req: httpx.Response(500))),
    )
    identity = _identity()
    project_id = uuid4()
    conv_id = uuid4()
    service = KnowledgeConversationService(
        session,
        identity,
        "session-token",
        AUDIT,
        answer_service,
        answer_models={
            "claude": ConfiguredAnswerModel(
                info=AnswerModelOption(
                    id="claude", name="Claude", model="test-model", protocol="anthropic"
                ),
                provider=provider,
            )
        },
    )
    row = SimpleNamespace(id=conv_id, org_id=identity.organization.id, project_id=project_id, revision=1)
    monkeypatch.setattr(service, "_authorize", Mock(return_value=identity))
    monkeypatch.setattr(service, "_conversation", Mock(return_value=row))
    monkeypatch.setattr(service, "_replay", Mock(return_value=False))
    monkeypatch.setattr(
        assistant_repository,
        "guidance",
        Mock(return_value=(SimpleNamespace(id=None, name="岑宁", revision=0, model_id="claude"), None)),
    )

    with pytest.raises(ApiProblem) as raised:
        service.append(
            project_id,
            conv_id,
            turn_id=uuid4(),
            expected_revision=1,
            question="什么时候交付？",
            on_paragraph=lambda _p: None,
        )

    assert (raised.value.status_code, raised.value.code) == (503, "answer_unavailable")
    answer_service.answer.assert_not_called()


def test_answer_and_conversation_error_boundaries_log_exception_type_without_secrets() -> None:
    from io import StringIO

    from cairn_api.knowledge.conversation_service import safe_knowledge_operation
    from cairn_api.logging import configure_app_logging

    stream = StringIO()
    logger = configure_app_logging("WARNING", stream=stream)
    try:
        session = MagicMock(spec=Session)
        search = Mock()
        search.search.side_effect = RuntimeError("sensitive prompt detail")
        service = KnowledgeAnswerService(
            session, search, Mock(), policy=MagicMock(spec=AuthorizationPolicy), audit_secret=b"a" * 32
        )

        with pytest.raises(ApiProblem) as answer_err:
            service.answer(identity=_identity(), project_id=uuid4(), question="什么时候交付？", audit=AUDIT)
        assert answer_err.value.status_code == 500
        output = stream.getvalue()
        assert "Knowledge operation answer failed (RuntimeError)" in output
        assert "sensitive prompt detail" not in output

        @safe_knowledge_operation
        def broken_op() -> None:
            raise KeyError("secret-token-value")

        stream.truncate(0)
        stream.seek(0)
        with pytest.raises(ApiProblem) as conv_err:
            broken_op()
        assert conv_err.value.status_code == 500
        conv_output = stream.getvalue()
        assert "Knowledge operation broken_op failed (KeyError)" in conv_output
        assert "secret-token-value" not in conv_output
    finally:
        logger.handlers.clear()
