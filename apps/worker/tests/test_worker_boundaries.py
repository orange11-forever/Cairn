import ast
from pathlib import Path

WORKER_SRC = Path(__file__).resolve().parents[1] / "src" / "cairn_worker"

# Worker shares persistence models, storage, and settings with cairn_api,
# but must never depend on HTTP routers, middleware, auth, authorization, or desktop workspace.
ALLOWED_CAIRN_API_MODULES = frozenset(
    {
        "cairn_api.audit.repository",
        "cairn_api.db.errors",
        "cairn_api.db.metadata",
        "cairn_api.db.session",
        "cairn_api.knowledge",
        "cairn_api.knowledge.media",
        "cairn_api.knowledge.models",
        "cairn_api.knowledge.object_store",
        "cairn_api.knowledge.repository",
        "cairn_api.knowledge.schemas",
        "cairn_api.knowledge.source_access",
        "cairn_api.knowledge.source_models",
        "cairn_api.knowledge.source_sync_queue",
        "cairn_api.projects.models",
        "cairn_api.settings",
    }
)


def _cairn_api_imported_modules(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    modules: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module and node.module.startswith("cairn_api"):
            if node.module == "cairn_api.knowledge":
                for alias in node.names:
                    modules.add(f"cairn_api.knowledge.{alias.name}")
            else:
                modules.add(node.module)
        elif isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.startswith("cairn_api"):
                    modules.add(alias.name)
    return modules


def test_worker_only_imports_allowlisted_cairn_api_modules() -> None:
    violations: list[str] = []
    for path in sorted(WORKER_SRC.rglob("*.py")):
        for module in sorted(_cairn_api_imported_modules(path)):
            if module not in ALLOWED_CAIRN_API_MODULES:
                violations.append(f"{path.relative_to(WORKER_SRC)} -> {module}")
    assert violations == [], (
        "Worker imported non-allowlisted cairn_api module(s). "
        f"Keep HTTP/auth/workspace layers out of cairn_worker: {violations}"
    )


def test_worker_does_not_import_fastapi_or_starlette() -> None:
    violations: list[str] = []
    for path in sorted(WORKER_SRC.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module:
                root = node.module.split(".")[0]
                if root in {"fastapi", "starlette"}:
                    violations.append(f"{path.relative_to(WORKER_SRC)} -> {node.module}")
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    root = alias.name.split(".")[0]
                    if root in {"fastapi", "starlette"}:
                        violations.append(f"{path.relative_to(WORKER_SRC)} -> {alias.name}")
    assert violations == [], f"Worker must not depend on HTTP frameworks: {violations}"


def test_worker_subprocess_calls_never_enable_shell() -> None:
    violations: list[str] = []
    for path in sorted(WORKER_SRC.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            for kw in node.keywords:
                if kw.arg == "shell" and isinstance(kw.value, ast.Constant) and kw.value.value is True:
                    violations.append(f"{path.relative_to(WORKER_SRC)}:{node.lineno}")
    assert violations == [], f"Subprocess calls must not use shell=True: {violations}"
