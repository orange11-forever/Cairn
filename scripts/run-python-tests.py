"""Run Cairn's Python unit test suites in parallel with isolated pytest directories."""

from __future__ import annotations

import concurrent.futures
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TextIO

REPOSITORY_ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class SuiteSpec:
    name: str
    package: str
    pytest_args: tuple[str, ...]


@dataclass(frozen=True)
class SuiteResult:
    name: str
    exit_code: int
    elapsed_seconds: float
    output: str


SUITES: tuple[SuiteSpec, ...] = (
    SuiteSpec(name="api", package="cairn-api", pytest_args=("apps/api/tests", "-q")),
    SuiteSpec(name="worker", package="cairn-worker", pytest_args=("apps/worker/tests", "-q")),
    SuiteSpec(
        name="desktop",
        package="cairn-worker",
        pytest_args=("apps/desktop/tests", "-q", "-m", "not integration"),
    ),
    SuiteSpec(name="scripts", package="cairn-api", pytest_args=("scripts/tests", "-q")),
)

CommandRunner = Callable[..., subprocess.CompletedProcess[str]]


def uv_command(platform: str | None = None) -> str:
    target = sys.platform if platform is None else platform
    return "uv.exe" if target == "win32" else "uv"


def build_suite_command(
    suite: SuiteSpec,
    *,
    cache_dir: Path,
    base_temp: Path,
    platform: str | None = None,
) -> list[str]:
    return [
        uv_command(platform),
        "run",
        "--package",
        suite.package,
        "pytest",
        *suite.pytest_args,
        "-o",
        f"cache_dir={cache_dir}",
        f"--basetemp={base_temp}",
    ]


def run_suite(
    suite: SuiteSpec,
    *,
    cache_dir: Path,
    base_temp: Path,
    cwd: Path = REPOSITORY_ROOT,
    platform: str | None = None,
    runner: CommandRunner = subprocess.run,
) -> SuiteResult:
    command = build_suite_command(
        suite,
        cache_dir=cache_dir,
        base_temp=base_temp,
        platform=platform,
    )
    started = time.monotonic()
    try:
        completed = runner(
            command,
            cwd=cwd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            check=False,
        )
    except OSError as exc:
        elapsed = time.monotonic() - started
        return SuiteResult(
            name=suite.name,
            exit_code=1,
            elapsed_seconds=elapsed,
            output=f"Failed to start {suite.name}: {exc}\n",
        )
    elapsed = time.monotonic() - started
    return SuiteResult(
        name=suite.name,
        exit_code=completed.returncode,
        elapsed_seconds=elapsed,
        output=completed.stdout or "",
    )


def run_suites(
    suites: Sequence[SuiteSpec] = SUITES,
    *,
    max_workers: int = 4,
    cwd: Path = REPOSITORY_ROOT,
    platform: str | None = None,
    runner: CommandRunner = subprocess.run,
    output_stream: TextIO | None = None,
) -> int:
    stream = sys.stdout if output_stream is None else output_stream
    if not suites:
        return 0

    first_failure = 0
    with tempfile.TemporaryDirectory(prefix="cairn-pytest-") as temp_root:
        root = Path(temp_root)
        with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
            futures: list[concurrent.futures.Future[SuiteResult]] = []
            for suite in suites:
                suite_root = root / suite.name
                suite_root.mkdir(parents=True, exist_ok=True)
                futures.append(
                    executor.submit(
                        run_suite,
                        suite,
                        cache_dir=suite_root / "cache",
                        base_temp=suite_root / "basetemp",
                        cwd=cwd,
                        platform=platform,
                        runner=runner,
                    )
                )

            for future in concurrent.futures.as_completed(futures):
                result = future.result()
                stream.write(
                    f"\n==> {result.name} (exit {result.exit_code}, "
                    f"{result.elapsed_seconds:.2f}s)\n"
                )
                if result.output:
                    stream.write(result.output)
                    if not result.output.endswith("\n"):
                        stream.write("\n")
                stream.flush()
                if result.exit_code != 0 and first_failure == 0:
                    first_failure = result.exit_code if result.exit_code > 0 else 1

    return first_failure


def main() -> int:
    return run_suites()


if __name__ == "__main__":
    raise SystemExit(main())
