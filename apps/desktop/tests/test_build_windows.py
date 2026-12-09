import hashlib
import runpy
from pathlib import Path

import pytest

TOOL = Path(__file__).resolve().parents[1] / "tools/build_windows.py"
EXPECTED_DOWNLOADS = {
    "python-3.13.17-embed-amd64.zip": "9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38",
    "pgvector-0.8.7.zip": "7b3b8188a5cc0aa96db3c8f3fca1e78a8a612c46545065490c76448705c6b29e",
    "webview2-1.0.4258.31.zip": "56f7f4b8bf9aee4b8efefbbdd4f67d5f74ebd1b100ed0806da71bf76af481aa9",
    "MinGit-2.56.0.4-64-bit.zip": "e3bf78351fe777fba47ddee5950082f8a98bb0f02604fdc7ba3ee2cb68ffa877",
}


def test_build_windows_pins_all_four_third_party_download_hashes() -> None:
    tool = runpy.run_path(str(TOOL))
    assert tool["DOWNLOAD_SHA256"] == EXPECTED_DOWNLOADS


def test_verify_sha256_accepts_matching_digest(tmp_path: Path) -> None:
    tool = runpy.run_path(str(TOOL))
    artifact = tmp_path / "component.zip"
    payload = b"verified desktop component bytes"
    artifact.write_bytes(payload)
    expected = hashlib.sha256(payload).hexdigest()
    assert tool["verify_sha256"](artifact, expected) == expected


@pytest.mark.parametrize("archive_name,expected_hash", sorted(EXPECTED_DOWNLOADS.items()))
def test_verify_sha256_rejects_mismatch_for_each_component(
    tmp_path: Path, archive_name: str, expected_hash: str
) -> None:
    tool = runpy.run_path(str(TOOL))
    tampered = tmp_path / archive_name
    tampered.write_bytes(b"tampered-" + archive_name.encode("utf-8"))
    with pytest.raises(ValueError, match=archive_name):
        tool["verify_sha256"](tampered, expected_hash)


def test_sync_application_code_rebuilds_cleanly_and_copies_readme(tmp_path: Path) -> None:
    tool = runpy.run_path(str(TOOL))
    root: Path = tool["ROOT"]
    bundle = tmp_path / "bundle"
    stale_files = [
        bundle / "app/cairn_desktop/removed_module.py",
        bundle / "app/cairn_api/removed_router.py",
        bundle / "app/cairn_desktop/__pycache__/stale.cpython-313.pyc",
        bundle / "migrations/versions/9999_removed_migration.py",
    ]
    for path in stale_files:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("stale-content", encoding="utf-8")
    preserved_runtime = bundle / "python/python.exe"
    preserved_runtime.parent.mkdir(parents=True, exist_ok=True)
    preserved_runtime.write_bytes(b"existing-third-party-runtime")
    (bundle / "README.md").write_text("outdated readme", encoding="utf-8")

    tool["sync_application_code"](root, bundle)

    for path in stale_files:
        assert not path.exists(), str(path)
    assert (bundle / "app/cairn_desktop/runtime.py").is_file()
    assert (bundle / "app/cairn_api/app.py").is_file()
    assert (bundle / "app/cairn_worker/runner.py").is_file()
    assert (bundle / "migrations/env.py").is_file()
    assert not list((bundle / "app").rglob("*.pyc"))
    assert not list((bundle / "migrations").rglob("*.pyc"))
    assert (bundle / "README.md").read_bytes() == (root / "apps/desktop/README.md").read_bytes()
    assert (bundle / "CAIRN-LICENSE.txt").read_bytes() == (root / "LICENSE").read_bytes()
    assert preserved_runtime.read_bytes() == b"existing-third-party-runtime"
