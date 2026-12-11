from datetime import UTC, datetime
from typing import Any, cast
from unittest.mock import MagicMock, Mock
from uuid import uuid4

import pytest
from cairn_api.auth.schemas import IdentityContextResponse, UserResponse
from cairn_api.auth.service import RequestAuditContext
from cairn_api.authorization.types import MembershipRole
from cairn_api.errors import ApiProblem
from cairn_api.knowledge.answer_models import AnswerModelOption, ConfiguredAnswerModel
from cairn_api.knowledge.answer_provider import AnswerProvider
from cairn_api.knowledge.assistant_schemas import (
    AssistantSettingsResponse,
    GithubSkillSource,
    KnowledgeSkillImportResponse,
    MarkdownSkillSource,
    SkillImportRequest,
)
from cairn_api.knowledge.assistant_service import KnowledgeAssistantService
from cairn_api.knowledge.search_rate_limit import SearchRateLimiter
from cairn_api.organizations.schemas import MembershipResponse, OrganizationResponse
from cairn_api.projects.agent_dialogue_schemas import (
    AgentDialogueContext,
    AgentDialoguePreviewRequest,
)
from cairn_api.projects.agent_dialogue_service import AgentDialogueService
from cairn_api.projects.analysis_schemas import ProjectAnalysisSnapshot
from cairn_api.projects.creation_service import ProjectCreationService
from cairn_api.projects.operation_schemas import (
    DispatchTaskAction,
    ProjectOperationApplyRequest,
    ProjectOperationPreviewRequest,
    ProjectOperationPreviewResponse,
    ProjectOperationSuggestion,
)
from cairn_api.projects.operation_service import ProjectOperationService
from cairn_api.projects.schemas import ProjectResponse
from sqlalchemy.orm import Session

NOW = datetime(2026, 8, 21, 7, 12, 40, tzinfo=UTC)
AUDIT = RequestAuditContext("req-preview-limit", "198.51.100.22", "preview-limit-test")


def _identity() -> IdentityContextResponse:
    return IdentityContextResponse(
        user=UserResponse(id=uuid4(), email="owner@example.com", display_name="Owner"),
        organization=OrganizationResponse(id=uuid4(), slug="org", name="Org"),
        membership=MembershipResponse(id=uuid4(), role=MembershipRole.OWNER),
        csrf_token="csrf",
    )


def _models() -> tuple[dict[str, ConfiguredAnswerModel], Mock]:
    provider = Mock()
    provider.suggest_project_operation = Mock(side_effect=AssertionError("provider must not run"))
    model = ConfiguredAnswerModel(
        info=AnswerModelOption(
            id="default",
            name="Test Model",
            model="synthetic",
            protocol="openai-compatible",
        ),
        provider=cast(AnswerProvider, provider),
    )
    return {"default": model}, provider


def _exhausted_session() -> MagicMock:
    session = MagicMock(spec=Session)
    session.scalar.return_value = None
    return session


def test_project_operation_preview_enforces_rate_limit_before_llm_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = _exhausted_session()
    models, provider = _models()
    service = ProjectOperationService(
        session,
        _identity(),
        "session-token",
        AUDIT,
        answer_models=models,
        user_limit=1,
        org_limit=10,
        now=lambda: NOW,
    )
    monkeypatch.setattr(service, "_guard", Mock(return_value=None))
    monkeypatch.setattr(
        service,
        "_snapshot",
        Mock(side_effect=AssertionError("snapshot must not load when rate-limited")),
    )

    with pytest.raises(ApiProblem) as raised:
        service.preview(uuid4(), ProjectOperationPreviewRequest(intent="创建任务"))

    assert raised.value.status_code == 429
    assert raised.value.code == "search_rate_limited"
    assert raised.value.headers == {"Retry-After": "20"}
    provider.suggest_project_operation.assert_not_called()


def test_project_creation_preview_enforces_rate_limit_before_llm_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = _exhausted_session()
    models, provider = _models()
    service = ProjectCreationService(
        session,
        _identity(),
        "session-token",
        AUDIT,
        answer_models=models,
        user_limit=1,
        org_limit=10,
        now=lambda: NOW,
    )
    monkeypatch.setattr(service, "_creation_guard", Mock(return_value=None))

    with pytest.raises(ApiProblem) as raised:
        service.preview_creation(ProjectOperationPreviewRequest(intent="创建发布项目"))

    assert raised.value.status_code == 429
    assert raised.value.code == "search_rate_limited"
    assert raised.value.headers == {"Retry-After": "20"}
    provider.suggest_project_operation.assert_not_called()


def test_agent_dialogue_preview_enforces_rate_limit_before_llm_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = _exhausted_session()
    models, provider = _models()
    service = AgentDialogueService(
        session,
        _identity(),
        "session-token",
        AUDIT,
        answer_models=models,
        user_limit=1,
        org_limit=10,
        now=lambda: NOW,
    )
    assistant = AssistantSettingsResponse(
        id=None,
        name="岑宁",
        instructions="",
        enabledSkillIds=[],
        revision=0,
        modelId=None,
    )
    monkeypatch.setattr(service, "_source", Mock(return_value=assistant))
    monkeypatch.setattr(ProjectOperationService, "_guard", Mock(return_value=None))
    monkeypatch.setattr(
        service,
        "_snapshot",
        Mock(side_effect=AssertionError("snapshot must not load when rate-limited")),
    )
    project_id = uuid4()

    with pytest.raises(ApiProblem) as raised:
        service.preview_dialogue(
            AgentDialoguePreviewRequest(
                agent=AgentDialogueContext(originProjectId=project_id, assistantId=None),
                targetProjectId=project_id,
                intent="新建任务",
            )
        )

    assert raised.value.status_code == 429
    assert raised.value.code == "search_rate_limited"
    assert raised.value.headers == {"Retry-After": "20"}
    provider.suggest_project_operation.assert_not_called()


def test_skill_preview_rate_limits_github_source_and_allows_local_markdown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    identity = _identity()
    session = _exhausted_session()
    service = KnowledgeAssistantService(
        session,
        identity,
        "session-token",
        AUDIT,
        user_limit=1,
        org_limit=10,
        now=lambda: NOW,
    )
    monkeypatch.setattr(service, "_authorize", Mock(return_value=identity))
    fetch_mock = Mock(side_effect=AssertionError("GitHub fetch must not run when rate-limited"))
    monkeypatch.setattr("cairn_api.knowledge.assistant_service.preview_skill", fetch_mock)

    with pytest.raises(ApiProblem) as raised:
        service.preview(
            uuid4(),
            GithubSkillSource(type="github", url="https://github.com/example/public"),
        )

    assert raised.value.status_code == 429
    assert raised.value.code == "search_rate_limited"
    assert raised.value.headers == {"Retry-After": "20"}
    fetch_mock.assert_not_called()

    reserve_spy = Mock(side_effect=AssertionError("local markdown must not consume rate limit"))
    monkeypatch.setattr(SearchRateLimiter, "reserve", reserve_spy)
    local_preview = Mock()
    monkeypatch.setattr(
        "cairn_api.knowledge.assistant_service.preview_skill",
        Mock(return_value=local_preview),
    )

    result = service.preview(
        uuid4(),
        MarkdownSkillSource(
            type="markdown",
            fileName="SKILL.md",
            content="---\nname: 本地\ndescription: 说明\n---\n内容",
        ),
    )
    assert result is local_preview
    reserve_spy.assert_not_called()


def test_skill_import_rate_limits_github_but_replays_without_consuming_quota(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    identity = _identity()
    session = _exhausted_session()
    service = KnowledgeAssistantService(
        session,
        identity,
        "session-token",
        AUDIT,
        user_limit=1,
        org_limit=10,
        now=lambda: NOW,
    )
    monkeypatch.setattr(service, "_authorize", Mock(return_value=identity))
    monkeypatch.setattr(service, "_import_replay", Mock(return_value=None))
    fetch_mock = Mock(side_effect=AssertionError("GitHub fetch must not run when rate-limited"))
    monkeypatch.setattr("cairn_api.knowledge.assistant_service.preview_skill", fetch_mock)
    payload = SkillImportRequest(
        id=uuid4(),
        source=GithubSkillSource(type="github", url="https://github.com/example/public"),
        expectedDigest="a" * 64,
    )

    with pytest.raises(ApiProblem) as raised:
        service.import_skill(uuid4(), payload)

    assert raised.value.status_code == 429
    assert raised.value.code == "search_rate_limited"
    assert raised.value.headers == {"Retry-After": "20"}
    fetch_mock.assert_not_called()

    cached = KnowledgeSkillImportResponse(
        id=payload.id,
        name="已导入",
        description="说明",
        defaultQuestion="提问",
        capabilities=["knowledge.read"],
        sourceType="github",
        sourceMetadata={"url": "https://github.com/example/public"},
        runnable=True,
        warnings=[],
        body="内容",
        resources=[],
        digest="a" * 64,
    )
    monkeypatch.setattr(service, "_import_replay", Mock(return_value=cached))
    reserve_spy = Mock(side_effect=AssertionError("idempotent replay must not reserve quota"))
    monkeypatch.setattr(SearchRateLimiter, "reserve", reserve_spy)

    replayed, created = service.import_skill(uuid4(), payload)
    assert replayed == cached
    assert created is False
    reserve_spy.assert_not_called()


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/projects/{project_id}/operation-preview",
        "/api/v1/project-creations/preview",
        "/api/v1/agent-dialogue/preview",
        "/api/v1/projects/{project_id}/knowledge/skills/preview",
        "/api/v1/projects/{project_id}/knowledge/skills/import",
    ],
)
def test_openapi_preview_and_skill_import_routes_declare_429_retry_after(
    path: str,
    default_openapi_schema: dict[str, Any],
) -> None:
    operation = default_openapi_schema["paths"][path]["post"]
    assert "429" in operation["responses"]
    assert operation["responses"]["429"]["headers"]["Retry-After"]["schema"] == {
        "type": "integer",
        "minimum": 1,
    }


def test_operation_apply_rejects_unsupported_action_with_422_instead_of_assert(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    project_id = uuid4()
    session = MagicMock(spec=Session)
    service = ProjectOperationService(session, _identity(), "session-token", AUDIT)
    monkeypatch.setattr(service, "_guard", Mock(return_value=None))
    monkeypatch.setattr(service, "_receipt_record", Mock(return_value=None))
    monkeypatch.setattr(service, "_check_inputs", Mock(return_value=None))

    preview = ProjectOperationPreviewResponse.model_construct(
        project_id=project_id,
        intent="派发任务",
        generated_at=NOW,
        assistant_name="岑宁",
        model=AnswerModelOption(
            id="default", name="Test", model="synthetic", protocol="openai-compatible"
        ),
        snapshot=ProjectAnalysisSnapshot(
            project=ProjectResponse(
                id=project_id,
                name="P",
                description=None,
                revision=1,
                createdAt=NOW,
                updatedAt=NOW,
            ),
            stages=[],
            milestones=[],
            tasks=[],
            dependencies=[],
        ),
        suggestion=ProjectOperationSuggestion.model_construct(
            status="proposed",
            explanation="派发",
            action=DispatchTaskAction(type="dispatch_task", taskId=uuid4(), assistantId=None),
        ),
        can_execute=True,
    )
    payload = ProjectOperationApplyRequest.model_construct(
        operation_id=uuid4(),
        confirmed=True,
        preview=preview,
    )

    with pytest.raises(ApiProblem) as raised:
        service.apply(project_id, payload)

    assert raised.value.status_code == 422
    assert raised.value.code == "validation_error"
    assert raised.value.message == "不支持的操作类型"


def test_preview_and_assistant_routers_wire_configured_rate_limits(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace

    from cairn_api.knowledge.assistant_router import get_service as get_assistant_service
    from cairn_api.projects.agent_dialogue_router import dialogue_service
    from cairn_api.projects.creation_router import creation_service
    from cairn_api.projects.operation_router import preview_project_operation
    from cairn_api.settings import Settings
    from fastapi import Request

    settings = Settings(
        search_user_limit_per_minute=7,
        search_org_limit_per_minute=77,
        _env_file=None,  # pyright: ignore[reportCallIssue]
    )
    request = cast(Request, SimpleNamespace(cookies={settings.session_cookie_name: "tok"}))
    session = MagicMock(spec=Session)
    identity = _identity()

    for factory in (creation_service, dialogue_service, get_assistant_service):
        service = factory(
            request=request,
            identity=identity,
            session=session,
            audit=AUDIT,
            settings=settings,
            models={},
        )
        assert service._user_limit == 7  # pyright: ignore[reportPrivateUsage]
        assert service._org_limit == 77  # pyright: ignore[reportPrivateUsage]

    observed: list[tuple[int, int]] = []

    def capture_preview(
        self: ProjectOperationService,
        _project_id: object,
        _payload: ProjectOperationPreviewRequest,
    ) -> object:
        observed.append((self._user_limit, self._org_limit))  # pyright: ignore[reportPrivateUsage]
        return SimpleNamespace()

    monkeypatch.setattr(ProjectOperationService, "preview", capture_preview)
    preview_project_operation(
        project_id=uuid4(),
        payload=ProjectOperationPreviewRequest(intent="创建任务"),
        request=request,
        identity=identity,
        session=session,
        audit=AUDIT,
        settings=settings,
        models={},
    )
    assert observed == [(7, 77)]
