"""Unit tests for the parallel Python unit test runner."""

from __future__ import annotations

import importlib.util
import io
import re
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

SCRIPT = Path(__file__).resolve().parents[1] / "run-python-tests.py"
_SPEC = importlib.util.spec_from_file_location("run_python_tests", SCRIPT)
assert _SPEC and _SPEC.loader
module = importlib.util.module_from_spec(_SPEC)
sys.modules["run_python_tests"] = module
_SPEC.loader.exec_module(module)


def _extract_pytest_dirs(command: list[str]) -> tuple[str, str]:
    cache_index = command.index("-o")
    cache_arg = command[cache_index + 1]
    assert cache_arg.startswith("cache_dir=")
    basetemp_args = [arg for arg in command if arg.startswith("--basetemp=")]
    assert len(basetemp_args) == 1
    return cache_arg.removeprefix("cache_dir="), basetemp_args[0].removeprefix("--basetemp=")


def test_suite_definitions_match_exact_four_python_suites() -> None:
    expected = [
        ("api", "cairn-api", ("apps/api/tests", "-q")),
        ("worker", "cairn-worker", ("apps/worker/tests", "-q")),
        ("desktop", "cairn-worker", ("apps/desktop/tests", "-q", "-m", "not integration")),
        ("scripts", "cairn-api", ("scripts/tests", "-q")),
    ]
    actual = [(suite.name, suite.package, suite.pytest_args) for suite in module.SUITES]
    assert actual == expected


def test_build_suite_command_supports_linux_and_windows(tmp_path: Path) -> None:
    desktop_suite = next(suite for suite in module.SUITES if suite.name == "desktop")
    cache_dir = tmp_path / "cache"
    base_temp = tmp_path / "basetemp"

    linux_cmd = module.build_suite_command(
        desktop_suite,
        cache_dir=cache_dir,
        base_temp=base_temp,
        platform="linux",
    )
    windows_cmd = module.build_suite_command(
        desktop_suite,
        cache_dir=cache_dir,
        base_temp=base_temp,
        platform="win32",
    )

    expected_tail = [
        "run",
        "--package",
        "cairn-worker",
        "pytest",
        "apps/desktop/tests",
        "-q",
        "-m",
        "not integration",
        "-o",
        f"cache_dir={cache_dir}",
        f"--basetemp={base_temp}",
    ]
    assert linux_cmd == ["uv", *expected_tail]
    assert windows_cmd == ["uv.exe", *expected_tail]


def test_run_suites_executes_in_parallel_with_isolated_temp_directories() -> None:
    barrier = threading.Barrier(len(module.SUITES), timeout=5.0)
    recorded_commands: list[list[str]] = []
    lock = threading.Lock()

    def fake_runner(command: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        barrier.wait()
        with lock:
            recorded_commands.append(list(command))
        suite_target = command[5]
        return subprocess.CompletedProcess(
            args=command,
            returncode=0,
            stdout=f"passed {suite_target}\n",
        )

    output = io.StringIO()
    exit_code = module.run_suites(
        platform="linux",
        runner=fake_runner,
        output_stream=output,
    )

    assert exit_code == 0
    assert len(recorded_commands) == 4

    cache_dirs: set[str] = set()
    basetemps: set[str] = set()
    for command in recorded_commands:
        cache_dir, basetemp = _extract_pytest_dirs(command)
        cache_dirs.add(cache_dir)
        basetemps.add(basetemp)

    assert len(cache_dirs) == 4
    assert len(basetemps) == 4
    assert cache_dirs.isdisjoint(basetemps)

    rendered = output.getvalue()
    for suite in module.SUITES:
        assert re.search(rf"==> {suite.name} \(exit 0, \d+\.\d+s\)", rendered)
        assert f"passed {suite.pytest_args[0]}" in rendered


def test_run_suites_propagates_non_zero_exit_code_and_prints_failure_output() -> None:
    def fake_runner(command: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        if "apps/worker/tests" in command:
            return subprocess.CompletedProcess(
                args=command,
                returncode=1,
                stdout="FAILED apps/worker/tests/test_sample.py\n",
            )
        return subprocess.CompletedProcess(args=command, returncode=0, stdout="ok\n")

    output = io.StringIO()
    exit_code = module.run_suites(
        platform="linux",
        runner=fake_runner,
        output_stream=output,
    )

    assert exit_code == 1
    rendered = output.getvalue()
    assert re.search(r"==> worker \(exit 1, \d+\.\d+s\)", rendered)
    assert "FAILED apps/worker/tests/test_sample.py" in rendered


def test_run_suites_surfaces_process_launch_errors() -> None:
    def failing_runner(command: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        if "scripts/tests" in command:
            raise FileNotFoundError("uv not found")
        return subprocess.CompletedProcess(args=command, returncode=0, stdout="ok\n")

    output = io.StringIO()
    exit_code = module.run_suites(
        platform="linux",
        runner=failing_runner,
        output_stream=output,
    )

    assert exit_code == 1
    rendered = output.getvalue()
    assert re.search(r"==> scripts \(exit 1, \d+\.\d+s\)", rendered)
    assert "Failed to start scripts: uv not found" in rendered
