import logging
import sys
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from io import StringIO
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock

import pytest
from cairn_api.app import create_app
from cairn_api.db.session import Database
from cairn_api.errors import ApiProblem
from cairn_api.knowledge.dependencies import get_embedding_client
from cairn_api.knowledge.object_store import ObjectStore, ObjectStoreUnavailable
from cairn_api.logging import configure_app_logging
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError


def test_uvicorn_leaves_proxy_headers_for_the_application_to_validate(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from cairn_api import __main__

    run = Mock()
    monkeypatch.setattr("cairn_api.__main__.uvicorn.run", run)
    monkeypatch.setattr(
        __main__,
        "Settings",
        lambda: SimpleNamespace(bind_host="127.0.0.1", http_port=8080, log_level="INFO"),
    )
    monkeypatch.setattr(sys, "argv", ["cairn-api"])

    assert __main__.main() == 0
    run.assert_called_once_with(
        "cairn_api.app:app",
        host="127.0.0.1",
        port=8080,
        log_level="info",
        proxy_headers=False,
    )


def test_object_store_bootstrap_cli_uses_settings_origins_and_closes_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from cairn_api import __main__

    store = Mock()
    bootstrap = Mock(return_value=store)
    settings = SimpleNamespace(cors_origins=["https://web.example"])
    monkeypatch.setattr(__main__, "Settings", lambda: settings)
    monkeypatch.setattr(__main__, "bootstrap_object_store", bootstrap)
    monkeypatch.setattr(sys, "argv", ["cairn-api", "object-store-bootstrap"])

    assert __main__.main() == 0
    bootstrap.assert_called_once_with(settings, allowed_origins=settings.cors_origins)
    store.close.assert_called_once_with()


def test_upload_cleanup_cli_dispatches_maintenance_command(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from cairn_api import __main__

    cleanup = Mock(return_value=0)
    monkeypatch.setattr(__main__, "run_upload_cleanup_command", cleanup)
    monkeypatch.setattr(sys, "argv", ["cairn-api", "upload-cleanup"])

    assert __main__.main() == 0
    cleanup.assert_called_once_with()


@pytest.fixture(scope="module")
def client() -> Iterator[TestClient]:
    with TestClient(create_app()) as test_client:
        yield test_client


def test_health_and_api_version(client: TestClient) -> None:
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json() == {
        "service": "cairn-api",
        "version": "0.1.0",
        "status": "ok",
    }
    assert health.headers["x-request-id"]

    api_root = client.get("/api/v1")
    assert api_root.status_code == 200
    assert api_root.json() == {"version": "v1", "service": "cairn-api"}


def test_openapi_contains_only_approved_paths(client: TestClient) -> None:
    response = client.get("/openapi.json")
    assert response.status_code == 200
    assert set(response.json()["paths"]) == {
        "/health",
        "/ready",
        "/api/v1",
        "/api/v1/login",
        "/api/v1/session",
        "/api/v1/logout",
        "/api/v1/auth/login-context",
        "/api/v1/auth/registration",
        "/api/v1/auth/register",
        "/api/v1/auth/register/resend",
        "/api/v1/auth/register/verify",
        "/api/v1/auth/password/reset/request",
        "/api/v1/auth/password/reset/confirm",
        "/api/v1/auth/oauth/providers",
        "/api/v1/auth/oauth/finalize",
        "/api/v1/auth/oauth/{provider}/start",
        "/api/v1/auth/oauth/{provider}/callback",
        "/api/v1/auth/identities",
        "/api/v1/auth/identities/{identity_id}",
        "/api/v1/desktop/github/device",
        "/api/v1/desktop/github/device/poll",
        "/api/v1/desktop/github/connection",
        "/api/v1/desktop/github/repositories",
        "/api/v1/desktop/projects/{project_id}/repository",
        "/api/v1/desktop/projects/{project_id}/architecture",
        "/api/v1/desktop/projects/{project_id}/files",
        "/api/v1/desktop/projects/{project_id}/file",
        "/api/v1/desktop/projects/{project_id}/changes",
        "/api/v1/desktop/projects/{project_id}/diff",
        "/api/v1/desktop/coding-runs",
        "/api/v1/desktop/projects/{project_id}/terminal",
        "/api/v1/desktop/projects/{project_id}/terminal/{terminal_id}/input",
        "/api/v1/desktop/projects/{project_id}/terminal/{terminal_id}/resize",
        "/api/v1/desktop/projects/{project_id}/terminal/{terminal_id}/close",
        "/api/v1/desktop/coding-concurrency",
        "/api/v1/desktop/projects/{project_id}/coding-runs",
        "/api/v1/desktop/projects/{project_id}/coding-runs/{run_id}",
        "/api/v1/desktop/projects/{project_id}/coding-runs/{run_id}/decision",
        "/api/v1/desktop/projects/{project_id}/coding-runs/{run_id}/cancel",
        "/api/v1/desktop/projects/{project_id}/coding-runs/{run_id}/delivery",
        "/api/v1/desktop/projects/{project_id}/coding-runs/{run_id}/delivery/commit",
        "/api/v1/desktop/projects/{project_id}/coding-runs/{run_id}/delivery/target",
        "/api/v1/desktop/projects/{project_id}/coding-runs/{run_id}/delivery/push",
        "/api/v1/desktop/projects/{project_id}/coding-runs/{run_id}/delivery/pull-request",
        "/api/v1/desktop/projects/{project_id}/coding-runs/{run_id}/delivery/reconcile",
        "/api/v1/organizations/{organization_id}",
        "/api/v1/organizations/{organization_id}/memberships",
        "/api/v1/organizations/{organization_id}/memberships/{membership_id}",
        "/api/v1/projects",
        "/api/v1/projects/{project_id}",
        "/api/v1/projects/{project_id}/analysis",
        "/api/v1/projects/{project_id}/plan-preview",
        "/api/v1/projects/{project_id}/capacity",
        "/api/v1/projects/{project_id}/operation-preview",
        "/api/v1/projects/{project_id}/operations",
        "/api/v1/projects/{project_id}/operations/{operation_id}",
        "/api/v1/project-creations/preview",
        "/api/v1/project-creations",
        "/api/v1/project-creations/{operation_id}",
        "/api/v1/agent-dialogue/preview",
        "/api/v1/agent-dialogue/operations",
        "/api/v1/agent-dialogue/operations/{operation_id}",
        "/api/v1/projects/{project_id}/plans",
        "/api/v1/projects/{project_id}/plans/{operation_id}",
        "/api/v1/projects/{project_id}/schedule-scenario",
        "/api/v1/projects/{project_id}/task-graph",
        "/api/v1/projects/{project_id}/acl",
        "/api/v1/projects/{project_id}/acl/{principal_type}/{principal_id}",
        "/api/v1/projects/{project_id}/events",
        "/api/v1/projects/{project_id}/knowledge/search",
        "/api/v1/projects/{project_id}/knowledge/answers",
        "/api/v1/projects/{project_id}/knowledge/answer-model",
        "/api/v1/projects/{project_id}/knowledge/assistant-settings",
        "/api/v1/projects/{project_id}/knowledge/assistants",
        "/api/v1/projects/{project_id}/knowledge/assistants/{assistant_id}/select",
        "/api/v1/projects/{project_id}/knowledge/conversations",
        "/api/v1/projects/{project_id}/knowledge/conversations/{conversation_id}",
        "/api/v1/projects/{project_id}/knowledge/conversations/{conversation_id}/turns",
        "/api/v1/projects/{project_id}/knowledge/conversations/{conversation_id}/turns/stream",
        "/api/v1/projects/{project_id}/knowledge/skills",
        "/api/v1/projects/{project_id}/knowledge/skills/preview",
        "/api/v1/projects/{project_id}/knowledge/skills/import",
        "/api/v1/projects/{project_id}/knowledge/uploads",
        "/api/v1/projects/{project_id}/knowledge/uploads/{upload_id}/complete",
        "/api/v1/projects/{project_id}/knowledge/batches/{batch_id}",
        "/api/v1/projects/{project_id}/knowledge/resources",
        "/api/v1/projects/{project_id}/knowledge/resources/{resource_id}",
        "/api/v1/projects/{project_id}/knowledge/resources/{resource_id}/content",
        "/api/v1/projects/{project_id}/knowledge/resources/{resource_id}/versions/{version_id}/retry",
        "/api/v1/projects/{project_id}/knowledge/resources/{resource_id}/download",
        "/api/v1/projects/{project_id}/knowledge/resources/{resource_id}/chunks/{chunk_id}",
        "/api/v1/projects/{project_id}/knowledge/sources",
        "/api/v1/projects/{project_id}/knowledge/sources/feishu",
        "/api/v1/projects/{project_id}/knowledge/sources/{source_id}",
        "/api/v1/projects/{project_id}/knowledge/sources/{source_id}/syncs",
        "/api/v1/projects/{project_id}/knowledge/sources/{source_id}/syncs/{sync_id}",
        "/api/v1/projects/{project_id}/tasks",
        "/api/v1/projects/{project_id}/assignees",
        "/api/v1/projects/{project_id}/stages",
        "/api/v1/projects/{project_id}/stages/{stage_id}",
        "/api/v1/projects/{project_id}/milestones",
        "/api/v1/projects/{project_id}/milestones/{milestone_id}",
        "/api/v1/tasks/{task_id}",
        "/api/v1/tasks/{task_id}/status",
        "/api/v1/tasks/{task_id}/dependencies",
        "/api/v1/tasks/{task_id}/dependencies/{dependency_id}",
    }


def test_openapi_search_declares_bounded_csrf_rate_limit_and_embedding_contract(
    default_openapi_schema: dict[str, Any],
) -> None:
    operation = default_openapi_schema["paths"][
        "/api/v1/projects/{project_id}/knowledge/search"
    ]["post"]
    csrf = next(
        parameter for parameter in operation["parameters"] if parameter["name"] == "X-CSRF-Token"
    )

    assert csrf["required"] is True
    assert set(operation["responses"]) == {"200", "401", "403", "404", "422", "429", "500", "503"}
    assert operation["responses"]["429"]["headers"]["Retry-After"]["schema"] == {
        "type": "integer",
        "minimum": 1,
    }
    request_schema = operation["requestBody"]["content"]["application/json"]["schema"]["$ref"]
    response_schema = operation["responses"]["200"]["content"]["application/json"]["schema"][
        "$ref"
    ]
    assert request_schema.endswith("/KnowledgeSearchRequest")
    assert response_schema.endswith("/KnowledgeSearchResponse")


def test_openapi_answer_declares_strict_single_turn_contract(
    default_openapi_schema: dict[str, Any],
) -> None:
    """Break caught: the answer route omits CSRF/errors or drifts from generated schemas."""
    schema = default_openapi_schema
    operation = schema["paths"][
        "/api/v1/projects/{project_id}/knowledge/answers"
    ]["post"]
    request = schema["components"]["schemas"]["KnowledgeAnswerRequest"]
    csrf = next(
        parameter for parameter in operation["parameters"] if parameter["name"] == "X-CSRF-Token"
    )

    assert csrf["required"] is True
    assert request["additionalProperties"] is False
    assert request["properties"]["question"]["minLength"] == 3
    assert request["properties"]["question"]["maxLength"] == 500
    assert set(operation["responses"]) == {
        "200", "401", "403", "404", "409", "422", "429", "500", "503"
    }
    assert operation["responses"]["200"]["content"]["application/json"]["schema"][
        "$ref"
    ].endswith("/KnowledgeAnswerResponse")


def test_openapi_ready_declares_success_and_dependency_failure_contracts(
    default_openapi_schema: dict[str, Any],
) -> None:
    operation = default_openapi_schema["paths"]["/ready"]["get"]

    assert set(operation["responses"]) == {"200", "503"}
    assert operation["responses"]["200"]["content"]["application/json"]["schema"][
        "$ref"
    ].endswith("/ReadyResponse")
    assert operation["responses"]["503"]["content"]["application/json"]["schema"][
        "$ref"
    ].endswith("/ErrorBody")
    for status_code in ("200", "503"):
        request_id = operation["responses"][status_code]["headers"]["X-Request-ID"]
        assert request_id["schema"] == {"type": "string"}


def test_openapi_project_requests_forbid_identity_fields_and_bound_values(
    default_openapi_schema: dict[str, Any],
) -> None:
    schema = default_openapi_schema
    components = schema["components"]["schemas"]
    request_names = {
        "ProjectCreateRequest",
        "TaskCreateRequest",
        "TaskStatusUpdateRequest",
        "TaskDependencyCreateRequest",
    }
    forbidden = {"org_id", "orgId", "created_by", "createdBy", "actor", "actorId"}

    for name in request_names:
        request_schema = components[name]
        assert request_schema["additionalProperties"] is False
        assert forbidden.isdisjoint(request_schema.get("properties", {}))

    assert components["ProjectCreateRequest"]["properties"]["name"]["maxLength"] == 160
    assert components["TaskCreateRequest"]["properties"]["title"]["maxLength"] == 240
    assert components["TaskCreateRequest"]["properties"]["priority"]["$ref"].endswith(
        "/TaskPriority"
    )
    assert components["TaskStatusUpdateRequest"]["properties"]["status"]["$ref"].endswith(
        "/TaskStatus"
    )
    dependency_property = components["TaskDependencyCreateRequest"]["properties"][
        "predecessorTaskId"
    ]
    assert "predecessor" in dependency_property["description"]
    assert "successor" in dependency_property["description"]

    mutation_operations = [
        schema["paths"]["/api/v1/projects"]["post"],
        schema["paths"]["/api/v1/projects/{project_id}/tasks"]["post"],
        schema["paths"]["/api/v1/tasks/{task_id}/status"]["patch"],
        schema["paths"]["/api/v1/tasks/{task_id}/dependencies"]["post"],
    ]
    for operation in mutation_operations:
        csrf_parameter = next(
            parameter
            for parameter in operation["parameters"]
            if parameter["name"] == "X-CSRF-Token"
        )
        assert csrf_parameter["required"] is True
        assert operation["responses"]["403"]["content"]["application/json"]["schema"][
            "$ref"
        ].endswith("/ErrorBody")


def test_openapi_knowledge_uploads_are_json_only_bounded_and_traced(
    default_openapi_schema: dict[str, Any],
) -> None:
    schema = default_openapi_schema
    components = schema["components"]["schemas"]
    request_schema = components["UploadBatchCreateRequest"]
    intent_schema = components["UploadFileIntent"]
    paths = schema["paths"]
    create = paths["/api/v1/projects/{project_id}/knowledge/uploads"]["post"]
    complete_path = paths["/api/v1/projects/{project_id}/knowledge/uploads/{upload_id}/complete"]

    assert request_schema["additionalProperties"] is False
    assert request_schema["properties"]["files"]["minItems"] == 1
    assert request_schema["properties"]["files"]["maxItems"] == 20
    assert intent_schema["additionalProperties"] is False
    assert set(intent_schema["properties"]) == {
        "fileName",
        "mediaType",
        "sizeBytes",
        "sha256",
    }
    assert intent_schema["properties"]["fileName"]["maxLength"] == 255
    assert intent_schema["properties"]["mediaType"]["maxLength"] == 127
    assert intent_schema["properties"]["sizeBytes"]["exclusiveMinimum"] == 0
    assert intent_schema["properties"]["sha256"]["pattern"] == "^[0-9a-f]{64}$"
    assert set(create["requestBody"]["content"]) == {"application/json"}
    assert set(complete_path) == {"post"}

    for operation, success_status in ((create, "201"), (complete_path["post"], "200")):
        csrf = next(
            parameter
            for parameter in operation["parameters"]
            if parameter["name"] == "X-CSRF-Token"
        )
        assert csrf["required"] is True
        assert "X-Request-ID" in operation["responses"][success_status]["headers"]
        for error_status in ("401", "403", "404", "409", "410", "422", "500", "503"):
            response = operation["responses"][error_status]
            assert response["content"]["application/json"]["schema"]["$ref"].endswith("/ErrorBody")
            assert "X-Request-ID" in response["headers"]


def test_openapi_knowledge_resource_lifecycle_is_bounded_secured_and_traced(
    default_openapi_schema: dict[str, Any],
) -> None:
    schema = default_openapi_schema
    paths = schema["paths"]
    resources = paths["/api/v1/projects/{project_id}/knowledge/resources"]["get"]
    detail_path = paths["/api/v1/projects/{project_id}/knowledge/resources/{resource_id}"]
    retry = paths[
        "/api/v1/projects/{project_id}/knowledge/resources/{resource_id}/versions/"
        "{version_id}/retry"
    ]["post"]
    download = paths["/api/v1/projects/{project_id}/knowledge/resources/{resource_id}/download"][
        "get"
    ]

    parameters = {parameter["name"]: parameter for parameter in resources["parameters"]}
    assert parameters["cursor"]["schema"]["anyOf"][0] == {
        "type": "string",
        "maxLength": 2048,
    }
    assert parameters["limit"]["schema"] == {
        "type": "integer",
        "maximum": 100,
        "minimum": 1,
        "default": 50,
        "title": "Limit",
    }

    operations = [
        paths["/api/v1/projects/{project_id}/knowledge/batches/{batch_id}"]["get"],
        resources,
        detail_path["get"],
        retry,
        detail_path["delete"],
        download,
        paths["/api/v1/projects/{project_id}/knowledge/resources/{resource_id}/chunks/{chunk_id}"][
            "get"
        ],
    ]
    for operation in operations:
        success_status = next(
            code for code in ("200", "204", "307") if code in operation["responses"]
        )
        assert "X-Request-ID" in operation["responses"][success_status]["headers"]
        assert operation["responses"][success_status]["headers"]["Cache-Control"] == {
            "description": "防止受保护知识响应被浏览器或中间缓存保存",
            "schema": {"type": "string", "const": "private, no-store"},
        }
        for error_status in ("401", "404", "422", "500", "503"):
            response = operation["responses"][error_status]
            assert response["content"]["application/json"]["schema"]["$ref"].endswith("/ErrorBody")
            assert "X-Request-ID" in response["headers"]
            assert response["headers"]["Cache-Control"] == {
                "description": "防止受保护知识响应被浏览器或中间缓存保存",
                "schema": {"type": "string", "const": "private, no-store"},
            }

    for operation in (retry, detail_path["delete"]):
        csrf = next(
            parameter
            for parameter in operation["parameters"]
            if parameter["name"] == "X-CSRF-Token"
        )
        assert csrf["required"] is True
        assert "403" in operation["responses"]
    assert "409" in retry["responses"]
    assert "409" not in detail_path["delete"]["responses"]
    for operation in (resources, detail_path["get"], download):
        assert all(parameter["name"] != "X-CSRF-Token" for parameter in operation["parameters"])

    assert download["responses"]["307"]["headers"]["Location"]["schema"] == {
        "type": "string",
        "format": "uri",
    }
    assert (
        "objectKey" not in schema["components"]["schemas"]["KnowledgeVersionResponse"]["properties"]
    )
    resource_properties = schema["components"]["schemas"]["KnowledgeResourceResponse"][
        "properties"
    ]
    assert "latestVersion" in resource_properties
    assert "currentVersion" not in resource_properties


def test_openapi_every_knowledge_response_declares_private_no_store(
    default_openapi_schema: dict[str, Any],
) -> None:
    paths = default_openapi_schema["paths"]
    for path, path_item in paths.items():
        if "/knowledge/" not in path:
            continue
        for method, operation in path_item.items():
            if method not in {"get", "post", "delete"}:
                continue
            for response in operation["responses"].values():
                assert response["headers"]["Cache-Control"] == {
                    "description": "防止受保护知识响应被浏览器或中间缓存保存",
                    "schema": {"type": "string", "const": "private, no-store"},
                }


def test_openapi_project_events_declares_bounded_sse_read_contract(
    default_openapi_schema: dict[str, Any],
) -> None:
    # Break caught: generated clients lose the event route, opaque resume parameter,
    # SSE media type, or pre-stream database error envelope.
    operation = default_openapi_schema["paths"][
        "/api/v1/projects/{project_id}/events"
    ]["get"]
    parameters = {parameter["name"]: parameter for parameter in operation["parameters"]}

    assert set(parameters) == {"project_id", "after"}
    assert parameters["after"]["required"] is False
    assert parameters["after"]["schema"]["anyOf"][0] == {
        "type": "string",
        "maxLength": 2048,
    }
    assert operation["responses"]["200"] == {
        "description": "有界项目事件批次",
        "content": {"text/event-stream": {}},
    }
    assert operation["responses"]["503"]["content"]["application/json"]["schema"][
        "$ref"
    ].endswith("/ErrorBody")


def test_openapi_declares_project_acl_write_contracts(
    default_openapi_schema: dict[str, Any],
) -> None:
    schema = default_openapi_schema
    path = schema["paths"][
        "/api/v1/projects/{project_id}/acl/{principal_type}/{principal_id}"
    ]

    for operation in (path["put"], path["delete"]):
        csrf_parameter = next(
            parameter
            for parameter in operation["parameters"]
            if parameter["name"] == "X-CSRF-Token"
        )
        assert csrf_parameter["required"] is True
        for status_code in ("404", "422", "503"):
            assert operation["responses"][status_code]["content"]["application/json"][
                "schema"
            ]["$ref"].endswith("/ErrorBody")

    request_schema = schema["components"]["schemas"]["AclGrantRequest"]
    assert request_schema["additionalProperties"] is False
    assert set(request_schema["properties"]) == {"permission"}
    permission_ref = request_schema["properties"]["permission"]["$ref"]
    permission_schema = schema["components"]["schemas"][permission_ref.rsplit("/", 1)[-1]]
    assert permission_schema["enum"] == ["read", "write", "manage"]

    for operation in (path["put"], path["delete"]):
        parameters = {parameter["name"]: parameter for parameter in operation["parameters"]}
        assert parameters["project_id"]["schema"]["format"] == "uuid"
        assert parameters["principal_type"]["schema"] == {
            "type": "string",
            "minLength": 1,
            "maxLength": 16,
            "title": "Principal Type",
        }
        assert parameters["principal_id"]["schema"] == {
            "type": "string",
            "minLength": 1,
            "maxLength": 64,
            "title": "Principal Id",
        }


def test_openapi_declares_membership_list_and_role_patch_contracts(
    default_openapi_schema: dict[str, Any],
) -> None:
    schema = default_openapi_schema
    collection = schema["paths"][
        "/api/v1/organizations/{organization_id}/memberships"
    ]
    item = schema["paths"][
        "/api/v1/organizations/{organization_id}/memberships/{membership_id}"
    ]

    assert set(collection) == {"get"}
    assert set(item) == {"patch"}
    csrf_parameter = next(
        parameter
        for parameter in item["patch"]["parameters"]
        if parameter["name"] == "X-CSRF-Token"
    )
    assert csrf_parameter["required"] is True
    request_schema = schema["components"]["schemas"]["MembershipRoleUpdateRequest"]
    assert request_schema["additionalProperties"] is False
    assert set(request_schema["properties"]) == {"role"}
    role_ref = request_schema["properties"]["role"]["$ref"]
    role_schema = schema["components"]["schemas"][role_ref.rsplit("/", 1)[-1]]
    assert role_schema["enum"] == ["owner", "admin", "member", "viewer"]

    parameters = {
        parameter["name"]: parameter for parameter in item["patch"]["parameters"]
    }
    assert parameters["organization_id"]["schema"]["format"] == "uuid"
    assert parameters["membership_id"]["schema"]["format"] == "uuid"


def test_openapi_declares_logout_csrf_header(
    default_openapi_schema: dict[str, Any],
) -> None:
    operation = default_openapi_schema["paths"]["/api/v1/logout"]["post"]

    assert operation["parameters"] == [
        {
            "name": "X-CSRF-Token",
            "in": "header",
            "required": False,
            "schema": {
                "anyOf": [{"type": "string"}, {"type": "null"}],
                "title": "X-Csrf-Token",
            },
        }
    ]


def test_health_does_not_touch_database() -> None:
    database = Mock(spec=Database)
    object_store = Mock(spec=ObjectStore)

    with TestClient(create_app(database=database, object_store=object_store)) as client:
        response = client.get("/health")

    assert response.status_code == 200
    database.check_ready.assert_not_called()
    object_store.check_ready.assert_not_called()


def test_ready_reports_database_success() -> None:
    database = Mock(spec=Database)
    object_store = Mock(spec=ObjectStore)

    with TestClient(create_app(database=database, object_store=object_store)) as client:
        response = client.get("/ready")

    assert response.status_code == 200
    assert response.json() == {"status": "ready"}
    database.check_ready.assert_called_once_with()
    object_store.check_ready.assert_called_once_with()


def test_ready_reports_database_failure_with_trace_id() -> None:
    database = Mock(spec=Database)
    object_store = Mock(spec=ObjectStore)
    database.check_ready.side_effect = OperationalError("SELECT 1", {}, Exception("down"))

    with TestClient(
        create_app(database=database, object_store=object_store),
        raise_server_exceptions=False,
    ) as client:
        response = client.get("/ready")

    assert response.status_code == 503
    assert response.json()["code"] == "database_unavailable"
    assert response.json()["message"] == "数据库暂时不可用"
    assert response.json()["traceId"] == response.headers["x-request-id"]
    assert "SELECT 1" not in response.text
    assert "down" not in response.text
    object_store.check_ready.assert_not_called()


def test_ready_reports_object_store_failure_with_trace_id() -> None:
    database = Mock(spec=Database)
    object_store = Mock(spec=ObjectStore)
    object_store.check_ready.side_effect = ObjectStoreUnavailable()

    with TestClient(
        create_app(database=database, object_store=object_store),
        raise_server_exceptions=False,
    ) as client:
        response = client.get("/ready")

    assert response.status_code == 503
    assert response.json() == {
        "code": "object_store_unavailable",
        "message": "对象存储暂时不可用",
        "traceId": response.headers["x-request-id"],
    }
    database.check_ready.assert_called_once_with()


def test_ready_does_not_normalize_programming_errors() -> None:
    database = Mock(spec=Database)
    object_store = Mock(spec=ObjectStore)
    database.check_ready.side_effect = RuntimeError("programming mistake")

    with TestClient(
        create_app(database=database, object_store=object_store),
        raise_server_exceptions=False,
    ) as client:
        response = client.get("/ready")

    assert response.status_code == 500
    assert response.json()["code"] == "internal_error"


def test_app_lifespan_disposes_database() -> None:
    database = Mock(spec=Database)
    object_store = Mock(spec=ObjectStore)

    with TestClient(create_app(database=database, object_store=object_store)):
        database.dispose.assert_not_called()
        object_store.close.assert_not_called()

    database.dispose.assert_called_once_with()
    object_store.close.assert_called_once_with()


def test_app_lifespan_closes_object_store_when_database_disposal_fails() -> None:
    database = Mock(spec=Database)
    database.dispose.side_effect = RuntimeError("database dispose failed")
    object_store = Mock(spec=ObjectStore)

    with (
        pytest.raises(RuntimeError, match="database dispose failed"),
        TestClient(create_app(database=database, object_store=object_store)),
    ):
        pass

    object_store.close.assert_called_once_with()


def test_app_creates_one_owned_embedding_client_before_concurrent_requests(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: concurrent first requests overwrite and leak lazily created clients."""
    from cairn_api import app as app_module

    database = Mock(spec=Database)
    object_store = Mock(spec=ObjectStore)
    owned_client = Mock()

    def create_owned_client(**_kwargs: object) -> Mock:
        time.sleep(0.02)
        return owned_client

    factory = Mock(side_effect=create_owned_client)
    monkeypatch.setattr(app_module, "OpenAIQueryEmbeddingClient", factory, raising=False)
    application = create_app(database=database, object_store=object_store)
    request = Request({"type": "http", "app": application})

    def resolve_client(_index: int) -> object:
        return get_embedding_client(request)

    with TestClient(application):
        with ThreadPoolExecutor(max_workers=8) as executor:
            clients = list(executor.map(resolve_client, range(32)))

        assert clients == [owned_client] * 32
        owned_client.close.assert_not_called()

    factory.assert_called_once()
    owned_client.close.assert_called_once_with()


def test_app_does_not_close_injected_embedding_client() -> None:
    """Break caught: application shutdown treats caller-owned injected clients as app-owned."""
    injected_client = Mock()

    with TestClient(
        create_app(
            database=Mock(spec=Database),
            object_store=Mock(spec=ObjectStore),
            embedding_client=injected_client,
        )
    ):
        pass

    injected_client.close.assert_not_called()


def test_app_exposes_the_injected_object_store() -> None:
    object_store = Mock(spec=ObjectStore)

    application = create_app(object_store=object_store)

    assert application.state.object_store is object_store


def test_unknown_route_has_normalized_error_and_generated_request_id(
    client: TestClient,
) -> None:
    response = client.get("/missing")
    body = response.json()

    assert response.status_code == 404
    assert body == {
        "message": "请求的资源不存在",
        "code": "not_found",
        "traceId": response.headers["x-request-id"],
    }


def test_valid_request_id_is_transmitted(client: TestClient) -> None:
    response = client.get("/missing", headers={"X-Request-ID": "req-test-123"})

    assert response.headers["x-request-id"] == "req-test-123"
    assert response.json()["traceId"] == "req-test-123"


def test_invalid_request_id_is_replaced(client: TestClient) -> None:
    response = client.get("/missing", headers={"X-Request-ID": "invalid request id"})

    assert response.headers["x-request-id"] != "invalid request id"
    assert response.json()["traceId"] == response.headers["x-request-id"]


def test_method_not_allowed_is_normalized(client: TestClient) -> None:
    response = client.post("/health")

    assert response.status_code == 405
    assert response.headers["allow"] == "GET"
    assert response.json()["code"] == "method_not_allowed"
    assert response.json()["message"] == "请求方法不被允许"
    assert response.json()["traceId"] == response.headers["x-request-id"]


@pytest.mark.parametrize(
    ("path", "method", "success_status", "error_statuses"),
    [
        pytest.param(
            "/api/v1/login",
            "post",
            "200",
            {"401", "403", "409", "422", "429", "500", "503"},
            id="login",
        ),
        pytest.param(
            "/api/v1/session",
            "get",
            "200",
            {"401", "500", "503"},
            id="session",
        ),
        pytest.param(
            "/api/v1/logout",
            "post",
            "204",
            {"403", "500", "503"},
            id="logout",
        ),
        pytest.param(
            "/api/v1/organizations/{organization_id}",
            "get",
            "200",
            {"401", "404", "422", "500", "503"},
            id="organization",
        ),
        pytest.param(
            "/api/v1/organizations/{organization_id}/memberships",
            "get",
            "200",
            {"401", "403", "404", "422", "500", "503"},
            id="membership-list",
        ),
        pytest.param(
            "/api/v1/organizations/{organization_id}/memberships/{membership_id}",
            "patch",
            "200",
            {"401", "403", "404", "409", "422", "500", "503"},
            id="membership-update",
        ),
    ],
)
def test_openapi_auth_and_organization_errors_match_runtime_contracts(
    path: str,
    method: str,
    success_status: str,
    error_statuses: set[str],
    default_openapi_schema: dict[str, Any],
) -> None:
    schema = default_openapi_schema
    responses = schema["paths"][path][method]["responses"]
    assert set(responses) == {success_status} | error_statuses
    for status_code in error_statuses:
        assert responses[status_code]["content"]["application/json"]["schema"][
            "$ref"
        ].endswith("/ErrorBody")


def test_error_response_forwards_retry_after_but_rejects_unapproved_headers() -> None:
    from cairn_api.errors import ApiProblem

    app = create_app()

    @app.get("/_test/rate-limit", include_in_schema=False)
    def _rate_limit_probe() -> None:  # pyright: ignore[reportUnusedFunction]
        raise ApiProblem(
            status_code=429,
            code="login_rate_limited",
            message="too many",
            headers={"Retry-After": "12", "X-User-Header": "ignored"},
        )

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/_test/rate-limit")

    assert response.status_code == 429
    assert response.headers["retry-after"] == "12"
    assert "x-user-header" not in response.headers


def test_request_validation_error_is_normalized() -> None:
    app = create_app()

    @app.get("/_test/validation", include_in_schema=False)
    def _validation_probe(  # pyright: ignore[reportUnusedFunction]
        limit: int,
    ) -> dict[str, int]:
        return {"limit": limit}

    with TestClient(app) as client:
        response = client.get("/_test/validation", params={"limit": "invalid"})

    assert response.status_code == 422
    assert response.json()["code"] == "validation_error"
    assert response.json()["message"] == "请求参数无效"
    assert response.json()["traceId"] == response.headers["x-request-id"]


def test_internal_error_does_not_leak_details() -> None:
    app: FastAPI = create_app()

    @app.get("/_test/error", include_in_schema=False)
    def _fail() -> None:  # pyright: ignore[reportUnusedFunction]
        raise RuntimeError("secret stack detail")

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/_test/error")

    assert response.status_code == 500
    assert response.json()["code"] == "internal_error"
    assert response.json()["message"] == "服务器内部错误"
    assert response.json()["traceId"] == response.headers["x-request-id"]
    assert "secret stack detail" not in response.text


def test_internal_error_applies_configured_cors_and_preserves_request_id() -> None:
    from cairn_api.settings import Settings

    origin = "http://localhost:5500"
    app: FastAPI = create_app(
        Settings(cors_origins=origin, _env_file=None)  # pyright: ignore[reportCallIssue]
    )

    @app.get("/_test/cors-error", include_in_schema=False)
    def _fail_with_origin() -> None:  # pyright: ignore[reportUnusedFunction]
        raise RuntimeError("private cross-origin detail")

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get(
            "/_test/cors-error",
            headers={"Origin": origin, "X-Request-ID": "req-cors-error-500"},
        )

    assert response.status_code == 500
    assert response.json() == {
        "message": "服务器内部错误",
        "code": "internal_error",
        "traceId": "req-cors-error-500",
    }
    assert response.headers["x-request-id"] == "req-cors-error-500"
    assert response.headers["access-control-allow-origin"] == origin
    assert {
        value.strip().lower()
        for value in response.headers["access-control-expose-headers"].split(",")
    } == {"retry-after", "x-request-id"}
    assert "location" not in response.headers["access-control-expose-headers"].lower()
    assert response.headers["access-control-allow-credentials"] == "true"


def test_cross_origin_rate_limit_exposes_retry_after_and_request_id() -> None:
    """Break caught: browsers cannot read Retry-After from a cross-origin 429 response."""
    from cairn_api.settings import Settings

    origin = "http://localhost:5500"
    app: FastAPI = create_app(
        Settings(cors_origins=origin, _env_file=None)  # pyright: ignore[reportCallIssue]
    )

    @app.get("/_test/rate-limited", include_in_schema=False)
    def _rate_limited() -> None:  # pyright: ignore[reportUnusedFunction]
        raise ApiProblem(
            status_code=429,
            code="search_rate_limited",
            message="搜索请求过于频繁",
            headers={"Retry-After": "17"},
        )

    with TestClient(app) as client:
        response = client.get(
            "/_test/rate-limited",
            headers={"Origin": origin, "X-Request-ID": "req-cors-rate-limit"},
        )

    exposed = {
        value.strip().lower()
        for value in response.headers["access-control-expose-headers"].split(",")
    }
    assert response.status_code == 429
    assert response.headers["retry-after"] == "17"
    assert response.headers["x-request-id"] == "req-cors-rate-limit"
    assert exposed == {"retry-after", "x-request-id"}


@pytest.mark.parametrize(
    ("path", "status_code"),
    [
        ("/_test/not-knowledge", 200),
        ("/api/v1/projects/not-a-uuid/knowledge/resources", 401),
        ("/api/v1/projects/not-a-uuid/knowledge/missing", 404),
    ],
)
def test_only_knowledge_api_responses_are_forced_private_no_store(
    path: str,
    status_code: int,
) -> None:
    app = create_app()

    @app.get("/_test/not-knowledge", include_in_schema=False)
    def _public_probe() -> dict[str, bool]:  # pyright: ignore[reportUnusedFunction]
        return {"ok": True}

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get(path)

    assert response.status_code == status_code
    if "/knowledge/" in path:
        assert response.headers["cache-control"] == "private, no-store"
    else:
        assert "cache-control" not in response.headers


def test_configured_cors_origin_handles_credentialed_preflight(
    capsys: pytest.CaptureFixture[str],
) -> None:
    from cairn_api.settings import Settings

    settings = Settings(
        cors_origins="http://localhost:5500",
        _env_file=None,  # pyright: ignore[reportCallIssue]
    )
    with TestClient(create_app(settings)) as client:
        response = client.options(
            "/health",
            headers={
                "Origin": "http://localhost:5500",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "X-CSRF-Token",
            },
        )

    assert response.status_code == 200
    request_id = response.headers["x-request-id"]
    captured = capsys.readouterr()
    assert request_id
    assert f"request_id={request_id}" in captured.err
    assert "OPTIONS /health status=200" in captured.err
    assert response.headers["access-control-allow-origin"] == "http://localhost:5500"
    assert response.headers["access-control-allow-credentials"] == "true"
    assert "X-CSRF-Token" in response.headers["access-control-allow-headers"]


def test_unconfigured_origin_receives_no_cors_permission() -> None:
    from cairn_api.settings import Settings

    settings = Settings(cors_origins="http://localhost:5500", _env_file=None)  # pyright: ignore[reportCallIssue]
    with TestClient(create_app(settings)) as client:
        response = client.get("/health", headers={"Origin": "https://attacker.example"})

    assert "access-control-allow-origin" not in response.headers


def test_cairn_logger_formats_request_id() -> None:
    stream = StringIO()
    logger = configure_app_logging("INFO", stream=stream)
    logger.error("probe", extra={"request_id": "req-log-123"})

    assert "request_id=req-log-123" in stream.getvalue()
    logger.handlers.clear()


def test_configure_app_logging_reenables_disabled_logger() -> None:
    logger = logging.getLogger("cairn_api")
    logger.disabled = True
    stream = StringIO()
    try:
        configured = configure_app_logging("INFO", stream=stream)
        configured.error("probe", extra={"request_id": "req-reenabled-123"})
        assert "request_id=req-reenabled-123" in stream.getvalue()
    finally:
        logger.handlers.clear()
        logger.disabled = False


def test_request_completion_log_contains_response_request_id(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with TestClient(create_app()) as client:
        response = client.get("/health", headers={"X-Request-ID": "req-access-456"})

    captured = capsys.readouterr()
    assert response.status_code == 200
    assert "request_id=req-access-456" in captured.err
    assert "GET /health status=200" in captured.err


def test_unhandled_error_correlates_response_body_header_and_formatted_log(
    capsys: pytest.CaptureFixture[str],
) -> None:
    app = create_app()

    @app.get("/_test/log-error", include_in_schema=False)
    def _log_error() -> None:  # pyright: ignore[reportUnusedFunction]
        raise RuntimeError("private detail")

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/_test/log-error", headers={"X-Request-ID": "req-correlated-789"})

    captured = capsys.readouterr()
    assert response.status_code == 500
    assert response.headers["x-request-id"] == "req-correlated-789"
    assert response.json()["traceId"] == "req-correlated-789"
    assert "request_id=req-correlated-789" in captured.err
    assert "Unhandled API exception" in captured.err


@pytest.mark.parametrize("path", ["/api/v1/auth/_test/boom", "/api/v1/desktop/_test/boom"])
def test_unhandled_500_on_auth_and_desktop_paths_sets_no_store_and_no_referrer(path: str) -> None:
    app = create_app()

    @app.get(path, include_in_schema=False)
    def _boom() -> None:  # pyright: ignore[reportUnusedFunction]
        raise RuntimeError("unexpected failure")

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get(path)

    assert response.status_code == 500
    assert response.json()["code"] == "internal_error"
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["referrer-policy"] == "no-referrer"


def test_download_redirect_sets_no_referrer_header_and_openapi_contract(
    monkeypatch: pytest.MonkeyPatch,
    default_openapi_schema: dict[str, Any],
) -> None:
    from uuid import uuid4

    from cairn_api.auth.dependencies import get_current_identity
    from cairn_api.auth.schemas import IdentityContextResponse, UserResponse
    from cairn_api.authorization.types import MembershipRole
    from cairn_api.db.session import get_db
    from cairn_api.knowledge.resource_service import KnowledgeResourceService
    from cairn_api.organizations.schemas import MembershipResponse, OrganizationResponse

    identity = IdentityContextResponse(
        user=UserResponse(id=uuid4(), email="reader@example.com", display_name="Reader"),
        organization=OrganizationResponse(id=uuid4(), slug="readers", name="Readers"),
        membership=MembershipResponse(id=uuid4(), role=MembershipRole.MEMBER),
        csrf_token="csrf-token",
    )
    app = create_app(database=Mock(spec=Database), object_store=Mock(spec=ObjectStore))
    app.dependency_overrides[get_current_identity] = lambda: identity
    app.dependency_overrides[get_db] = lambda: Mock()
    monkeypatch.setattr(
        KnowledgeResourceService,
        "create_download",
        Mock(return_value="https://objects.example/signed-attachment?sig=secret"),
    )

    with TestClient(app) as client:
        response = client.get(
            f"/api/v1/projects/{uuid4()}/knowledge/resources/{uuid4()}/download",
            follow_redirects=False,
        )

    assert response.status_code == 307
    assert response.headers["location"] == "https://objects.example/signed-attachment?sig=secret"
    assert response.headers["referrer-policy"] == "no-referrer"
    assert response.headers["cache-control"] == "private, no-store"

    download_headers = default_openapi_schema["paths"][
        "/api/v1/projects/{project_id}/knowledge/resources/{resource_id}/download"
    ]["get"]["responses"]["307"]["headers"]
    assert download_headers["Referrer-Policy"]["schema"] == {
        "type": "string",
        "const": "no-referrer",
    }


def test_coding_run_summary_pr_url_matches_delivery_github_pattern(
    default_openapi_schema: dict[str, Any],
) -> None:
    from datetime import UTC, datetime
    from uuid import uuid4

    from cairn_api.workspace.coding_schemas import CodingRunSummary
    from pydantic import ValidationError

    base: dict[str, object] = {
        "id": uuid4(),
        "projectId": uuid4(),
        "projectName": "Cairn",
        "assistantName": "岑宁",
        "task": "Fix bug",
        "modelName": "synthetic",
        "status": "succeeded",
        "updatedAt": datetime.now(UTC),
        "progress": "Done",
        "changedFiles": 1,
        "dependsOn": None,
        "deliveryPhase": "pr_created",
    }
    valid = CodingRunSummary.model_validate(
        {**base, "prUrl": "https://github.com/octo/cairn/pull/42"}
    )
    assert valid.pr_url == "https://github.com/octo/cairn/pull/42"
    assert CodingRunSummary.model_validate({**base, "prUrl": None}).pr_url is None

    for unsafe_url in (
        "javascript:alert(1)",
        "https://evil.example/octo/cairn/pull/42",
        "http://github.com/octo/cairn/pull/42",
        "https://github.com/octo/cairn/issues/42",
    ):
        with pytest.raises(ValidationError):
            CodingRunSummary.model_validate({**base, "prUrl": unsafe_url})

    schemas = default_openapi_schema["components"]["schemas"]
    summary_pr_url = next(
        branch
        for branch in schemas["CodingRunSummary"]["properties"]["prUrl"]["anyOf"]
        if branch.get("type") == "string"
    )
    delivery_pr_url = next(
        branch
        for branch in schemas["CodingDeliveryState"]["properties"]["prUrl"]["anyOf"]
        if branch.get("type") == "string"
    )
    assert summary_pr_url["pattern"] == delivery_pr_url["pattern"]


@pytest.mark.parametrize("path", ["/api/v1/projects/_test/boom", "/api/v1/tasks/_test/boom"])
def test_unhandled_project_and_task_exception_logs_class_name_without_private_detail(
    path: str,
    capsys: pytest.CaptureFixture[str],
) -> None:
    app = create_app()

    @app.get(path, include_in_schema=False)
    def _boom() -> None:  # pyright: ignore[reportUnusedFunction]
        raise ValueError("private user input sentinel")

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get(path, headers={"X-Request-ID": "req-privacy-obs-1"})

    captured = capsys.readouterr()
    assert response.status_code == 500
    assert response.json()["code"] == "internal_error"
    assert "request_id=req-privacy-obs-1" in captured.err
    assert "Unhandled API exception (ValueError)" in captured.err
    assert "private user input sentinel" not in captured.err
    assert "Traceback" not in captured.err
