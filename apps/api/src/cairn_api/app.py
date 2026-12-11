from collections.abc import AsyncGenerator, Iterable, Sequence
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.base import RequestResponseEndpoint
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse, Response
from starlette.routing import BaseRoute, Match, Router
from starlette.types import ASGIApp

from cairn_api import __version__
from cairn_api.auth.oauth_providers import configured_providers
from cairn_api.auth.oauth_router import router as oauth_router
from cairn_api.auth.registration_mail import RegistrationMailSender, SMTPRegistrationMailSender
from cairn_api.auth.registration_router import router as registration_router
from cairn_api.auth.router import router as auth_router
from cairn_api.authorization.router import router as authorization_router
from cairn_api.db.errors import DATABASE_UNAVAILABLE_ERRORS
from cairn_api.db.session import Database
from cairn_api.errors import ApiProblem, ErrorBody, error_response
from cairn_api.knowledge.answer_models import AnswerModelOption, ConfiguredAnswerModel
from cairn_api.knowledge.answer_provider import AnswerProvider, OpenAIAnswerProvider
from cairn_api.knowledge.assistant_router import router as knowledge_assistant_router
from cairn_api.knowledge.conversation_router import router as knowledge_conversation_router
from cairn_api.knowledge.object_store import (
    Boto3ObjectStore,
    ObjectStore,
    ObjectStoreUnavailable,
)
from cairn_api.knowledge.router import router as knowledge_router
from cairn_api.knowledge.search_service import OpenAIQueryEmbeddingClient, SearchEmbeddingClient
from cairn_api.knowledge.source_router import router as knowledge_source_router
from cairn_api.logging import configure_app_logging
from cairn_api.middleware import ProjectErrorBoundary, RequestIdMiddleware, new_request_id
from cairn_api.organizations.router import router as organizations_router
from cairn_api.projects.agent_dialogue_router import router as agent_dialogue_router
from cairn_api.projects.analysis_router import router as project_analysis_router
from cairn_api.projects.creation_router import router as project_creation_router
from cairn_api.projects.operation_router import router as project_operation_router
from cairn_api.projects.router import router as projects_router
from cairn_api.projects.schedule_router import router as project_schedule_router
from cairn_api.settings import Settings
from cairn_api.workspace.coding_router import router as coding_router
from cairn_api.workspace.delivery_router import router as delivery_router
from cairn_api.workspace.local import DesktopWorkspace
from cairn_api.workspace.router import router as workspace_router
from cairn_api.workspace.terminal_router import router as terminal_router


class HealthResponse(BaseModel):
    service: Literal["cairn-api"] = "cairn-api"
    version: str
    status: Literal["ok"] = "ok"


class ApiVersionResponse(BaseModel):
    version: Literal["v1"] = "v1"
    service: Literal["cairn-api"] = "cairn-api"


class ReadyResponse(BaseModel):
    status: Literal["ready"] = "ready"


class CairnFastAPI(FastAPI):
    cairn_cors_origins: tuple[str, ...] = ()

    def build_middleware_stack(self) -> ASGIApp:
        # CORS must wrap server errors; request IDs must also wrap CORS preflights.
        application = ProjectErrorBoundary(super().build_middleware_stack())
        if self.cairn_cors_origins:
            application = CORSMiddleware(
                application,
                allow_origins=list(self.cairn_cors_origins),
                allow_credentials=True,
                allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
                allow_headers=[
                    "Authorization",
                    "Content-Type",
                    "X-CSRF-Token",
                    "X-Request-ID",
                ],
                expose_headers=["X-Request-ID", "Retry-After"],
            )
        return RequestIdMiddleware(application)


def _leaf_routes(routes: Sequence[BaseRoute]) -> Iterable[BaseRoute]:
    for route in routes:
        original_router = getattr(route, "original_router", None)
        if isinstance(original_router, Router):
            yield from _leaf_routes(original_router.routes)
        else:
            yield route


def get_request_id(request: Request) -> str:
    request_id = getattr(request.state, "request_id", None)
    return request_id if isinstance(request_id, str) else new_request_id()


def create_app(
    settings: Settings | None = None,
    database: Database | None = None,
    object_store: ObjectStore | None = None,
    embedding_client: SearchEmbeddingClient | None = None,
    answer_provider: AnswerProvider | None = None,
    registration_mail_sender: RegistrationMailSender | None = None,
    desktop_workspace: DesktopWorkspace | None = None,
) -> FastAPI:
    current_settings = settings or Settings()
    current_database = database or Database(current_settings.database_url)
    current_object_store = object_store or Boto3ObjectStore.from_settings(current_settings)
    logger = configure_app_logging(current_settings.log_level)

    @asynccontextmanager
    async def lifespan(_application: FastAPI) -> AsyncGenerator[None]:
        owned_embedding: OpenAIQueryEmbeddingClient | None = None
        owned_answers: list[OpenAIAnswerProvider] = []
        try:
            if _application.state.embedding_client is None:
                owned_embedding = OpenAIQueryEmbeddingClient(
                    base_url=str(current_settings.embedding_base_url),
                    api_key=current_settings.embedding_api_key.get_secret_value(),
                    provider_key=current_settings.embedding_provider_key,
                    model=current_settings.embedding_model,
                    dimensions=current_settings.embedding_dimensions,
                    timeout_seconds=current_settings.embedding_timeout_seconds,
                )
                _application.state.embedding_client = owned_embedding
            if (
                _application.state.answer_provider is None
                and current_settings.answer_base_url is not None
                and current_settings.answer_api_key is not None
                and current_settings.answer_model is not None
            ):
                owned_answer = OpenAIAnswerProvider(
                    base_url=str(current_settings.answer_base_url),
                    api_key=current_settings.answer_api_key.get_secret_value(),
                    model=current_settings.answer_model,
                    timeout_seconds=current_settings.answer_timeout_seconds,
                    protocol=current_settings.answer_protocol,
                )
                owned_answers.append(owned_answer)
                _application.state.answer_provider = owned_answer
            if _application.state.answer_provider is not None:
                _application.state.answer_models["default"] = ConfiguredAnswerModel(
                    info=AnswerModelOption(
                        id="default",
                        name=current_settings.answer_model or "已配置模型",
                        model=current_settings.answer_model,
                        protocol=current_settings.answer_protocol if current_settings.answer_model else None,
                    ),
                    provider=_application.state.answer_provider,
                )
            for profile in current_settings.answer_models:
                provider = OpenAIAnswerProvider(
                    base_url=str(profile.base_url),
                    api_key=profile.api_key.get_secret_value(),
                    model=profile.model,
                    protocol=profile.protocol,
                    timeout_seconds=profile.timeout_seconds,
                )
                owned_answers.append(provider)
                _application.state.answer_models[profile.id] = ConfiguredAnswerModel(
                    info=AnswerModelOption(
                        id=profile.id, name=profile.name, model=profile.model, protocol=profile.protocol
                    ),
                    provider=provider,
                )
            if _application.state.answer_provider is None and _application.state.answer_models:
                _application.state.answer_provider = next(iter(_application.state.answer_models.values())).provider
            yield
        finally:
            workspace = _application.state.desktop_workspace
            if isinstance(workspace, DesktopWorkspace) and workspace.coding is not None:
                workspace.coding.close()
            if isinstance(workspace, DesktopWorkspace) and workspace.terminals is not None:
                workspace.terminals.close()
            try:
                current_database.dispose()
            finally:
                try:
                    current_object_store.close()
                finally:
                    try:
                        if owned_embedding is not None:
                            owned_embedding.close()
                    finally:
                        for provider in reversed(owned_answers):
                            provider.close()

    application = CairnFastAPI(title="Cairn API", version=__version__, lifespan=lifespan)
    application.cairn_cors_origins = tuple(current_settings.cors_origins)
    application.state.registration_mail_sender = registration_mail_sender or SMTPRegistrationMailSender(current_settings)
    application.state.oauth_providers = configured_providers(current_settings)
    application.state.settings = current_settings
    application.state.database = current_database
    application.state.object_store = current_object_store
    application.state.embedding_client = embedding_client
    application.state.answer_provider = answer_provider
    application.state.answer_models = {}
    application.state.desktop_workspace = desktop_workspace

    @application.middleware("http")
    async def protect_oauth_responses(  # pyright: ignore[reportUnusedFunction]
        request: Request,
        call_next: RequestResponseEndpoint,
    ) -> Response:
        response = await call_next(request)
        if request.url.path.startswith(("/api/v1/auth/", "/api/v1/desktop/")):
            response.headers["Cache-Control"] = "no-store"
            response.headers["Referrer-Policy"] = "no-referrer"
        return response

    @application.exception_handler(ApiProblem)
    async def api_problem_handler(  # pyright: ignore[reportUnusedFunction]
        request: Request,
        exc: ApiProblem,
    ) -> JSONResponse:
        response = error_response(
            status_code=exc.status_code,
            code=exc.code,
            message=exc.message,
            trace_id=get_request_id(request),
            headers=exc.headers,
        )
        # Query responses can arrive after a newer sign-in. Never mutate cookies here.
        # Same-origin logout/bootstrap owns cookie cleanup instead.
        return response

    @application.exception_handler(StarletteHTTPException)
    async def http_exception_handler(  # pyright: ignore[reportUnusedFunction]
        request: Request,
        exc: StarletteHTTPException,
    ) -> JSONResponse:
        error = {
            404: ("not_found", "请求的资源不存在"),
            405: ("method_not_allowed", "请求方法不被允许"),
        }.get(exc.status_code, ("http_error", "请求失败"))
        headers = None
        if exc.status_code == 405 and exc.headers is not None:
            allowed_methods: set[str] = set()
            for route in _leaf_routes(request.app.routes):
                match, _child_scope = route.matches(request.scope)
                if match is Match.PARTIAL:
                    allowed_methods.update(getattr(route, "methods", set()))
            allow = ", ".join(sorted(allowed_methods)) or exc.headers.get("Allow")
            if allow:
                headers = {"Allow": allow}
        return error_response(
            status_code=exc.status_code,
            code=error[0],
            message=error[1],
            trace_id=get_request_id(request),
            headers=headers,
        )

    @application.exception_handler(RequestValidationError)
    async def validation_exception_handler(  # pyright: ignore[reportUnusedFunction]
        request: Request,
        _exc: RequestValidationError,
    ) -> JSONResponse:
        return error_response(
            status_code=422,
            code="validation_error",
            message="请求参数无效",
            trace_id=get_request_id(request),
        )

    async def database_unavailable_exception_handler(
        request: Request,
        _exc: Exception,
    ) -> JSONResponse:
        return error_response(
            status_code=503,
            code="database_unavailable",
            message="数据库暂时不可用",
            trace_id=get_request_id(request),
        )

    for exception_type in DATABASE_UNAVAILABLE_ERRORS:
        application.add_exception_handler(
            exception_type,
            database_unavailable_exception_handler,
        )

    @application.exception_handler(Exception)
    async def unhandled_exception_handler(  # pyright: ignore[reportUnusedFunction]
        request: Request,
        exc: Exception,
    ) -> JSONResponse:
        trace_id = get_request_id(request)
        suppress_exc_info = (
            request.url.path.startswith(("/api/v1/tasks/", "/api/v1/projects"))
            and not request.url.path.endswith("/events")
        )
        logger.error(
            "Unhandled API exception (%s)",
            type(exc).__name__,
            exc_info=None if suppress_exc_info else exc,
            extra={"request_id": trace_id},
        )
        response = error_response(
            status_code=500,
            code="internal_error",
            message="服务器内部错误",
            trace_id=trace_id,
        )
        # ServerErrorMiddleware handles unexpected errors outside the HTTP middleware.
        if request.url.path.startswith(("/api/v1/auth/", "/api/v1/desktop/")):
            response.headers["Cache-Control"] = "no-store"
            response.headers["Referrer-Policy"] = "no-referrer"
        return response

    @application.get("/health", response_model=HealthResponse)
    async def health() -> HealthResponse:  # pyright: ignore[reportUnusedFunction]
        return HealthResponse(version=__version__)

    request_id_header = {
        "X-Request-ID": {
            "description": "请求追踪标识",
            "schema": {"type": "string"},
        }
    }

    @application.get(
        "/ready",
        response_model=ReadyResponse,
        responses={
            200: {"description": "依赖已就绪", "headers": request_id_header},
            503: {
                "description": "数据库或对象存储暂时不可用",
                "model": ErrorBody,
                "headers": request_id_header,
            },
        },
    )
    def ready(request: Request) -> ReadyResponse | JSONResponse:  # pyright: ignore[reportUnusedFunction]
        try:
            current_database.check_ready()
        except DATABASE_UNAVAILABLE_ERRORS:
            return error_response(
                status_code=503,
                code="database_unavailable",
                message="数据库暂时不可用",
                trace_id=get_request_id(request),
            )
        try:
            current_object_store.check_ready()
        except ObjectStoreUnavailable:
            return error_response(
                status_code=503,
                code="object_store_unavailable",
                message="对象存储暂时不可用",
                trace_id=get_request_id(request),
            )
        return ReadyResponse()

    @application.get("/api/v1", response_model=ApiVersionResponse)
    async def api_version() -> ApiVersionResponse:  # pyright: ignore[reportUnusedFunction]
        return ApiVersionResponse()

    application.include_router(auth_router)
    application.include_router(oauth_router)
    application.include_router(workspace_router)
    application.include_router(coding_router)
    application.include_router(terminal_router)
    application.include_router(delivery_router)
    application.include_router(registration_router)
    application.include_router(organizations_router)
    application.include_router(authorization_router)
    application.include_router(projects_router)
    application.include_router(project_analysis_router)
    application.include_router(project_operation_router)
    application.include_router(project_creation_router)
    application.include_router(agent_dialogue_router)
    application.include_router(project_schedule_router)
    application.include_router(knowledge_router)
    application.include_router(knowledge_conversation_router)
    application.include_router(knowledge_assistant_router)
    application.include_router(knowledge_source_router)

    return application


app = create_app()
