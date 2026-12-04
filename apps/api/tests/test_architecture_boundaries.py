import ast
from pathlib import Path

API_SRC = Path(__file__).resolve().parents[1] / "src" / "cairn_api"

FOUNDATION_PACKAGES = frozenset({"db", "audit", "errors", "pagination", "settings", "client_ip", "logging"})
DOMAIN_PACKAGES = frozenset(
    {"auth", "authorization", "organizations", "projects", "knowledge", "workspace", "maintenance"}
)


def _cairn_api_imports(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    targets: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            if node.module == "cairn_api":
                targets.update(alias.name for alias in node.names)
            elif node.module.startswith("cairn_api."):
                targets.add(node.module.removeprefix("cairn_api.").split(".")[0])
        elif isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.startswith("cairn_api."):
                    targets.add(alias.name.removeprefix("cairn_api.").split(".")[0])
    return targets


def _package_of(path: Path) -> str:
    rel = path.relative_to(API_SRC)
    return rel.parts[0] if len(rel.parts) > 1 else rel.stem


def test_foundation_modules_do_not_import_domain_packages() -> None:
    violations: list[str] = []
    for path in sorted(API_SRC.rglob("*.py")):
        pkg = _package_of(path)
        if pkg not in FOUNDATION_PACKAGES:
            continue
        forbidden = _cairn_api_imports(path) & DOMAIN_PACKAGES
        if forbidden:
            violations.append(f"{path.relative_to(API_SRC)} imports {sorted(forbidden)}")
    assert violations == [], f"Foundation modules must stay independent of domains: {violations}"


def test_auth_and_core_domains_do_not_depend_on_desktop_workspace() -> None:
    isolated_from_workspace = frozenset({"auth", "authorization", "organizations", "projects", "maintenance"})
    violations: list[str] = []
    for path in sorted(API_SRC.rglob("*.py")):
        pkg = _package_of(path)
        if pkg not in isolated_from_workspace:
            continue
        if "workspace" in _cairn_api_imports(path):
            violations.append(str(path.relative_to(API_SRC)))
    assert violations == [], f"Server domains must not import desktop workspace modules: {violations}"


def test_auth_does_not_import_projects_or_knowledge() -> None:
    violations: list[str] = []
    for path in sorted((API_SRC / "auth").rglob("*.py")):
        forbidden = _cairn_api_imports(path) & {"projects", "knowledge"}
        if forbidden:
            violations.append(f"{path.relative_to(API_SRC)} imports {sorted(forbidden)}")
    assert violations == [], f"Auth package must not depend on projects or knowledge: {violations}"


def test_api_subprocess_calls_never_enable_shell() -> None:
    violations: list[str] = []
    for path in sorted(API_SRC.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            for kw in node.keywords:
                if kw.arg == "shell" and isinstance(kw.value, ast.Constant) and kw.value.value is True:
                    violations.append(f"{path.relative_to(API_SRC)}:{node.lineno}")
    assert violations == [], f"Subprocess calls must not use shell=True: {violations}"
