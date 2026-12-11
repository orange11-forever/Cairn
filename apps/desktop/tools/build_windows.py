"""Build the Windows feasibility bundle from WSL; no system installation is changed.

Inputs: the pinned downloads and Windows wheels in .superpowers/desktop-*.
PostgreSQL's installed bin/lib/share are copied, never its data directory.
"""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[3]
PYTHON_ARCHIVE = "python-3.13.17-embed-amd64.zip"
PGVECTOR_ARCHIVE = "pgvector-0.8.7.zip"
WEBVIEW2_ARCHIVE = "webview2-1.0.4258.31.zip"
MINGIT_ARCHIVE = "MinGit-2.56.0.4-64-bit.zip"
MINGIT_SHA256 = "e3bf78351fe777fba47ddee5950082f8a98bb0f02604fdc7ba3ee2cb68ffa877"
DOWNLOAD_SHA256 = {
    PYTHON_ARCHIVE: "9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38",
    PGVECTOR_ARCHIVE: "7b3b8188a5cc0aa96db3c8f3fca1e78a8a612c46545065490c76448705c6b29e",
    WEBVIEW2_ARCHIVE: "56f7f4b8bf9aee4b8efefbbdd4f67d5f74ebd1b100ed0806da71bf76af481aa9",
    MINGIT_ARCHIVE: MINGIT_SHA256,
}


def verify_sha256(path: Path, expected: str) -> str:
    with path.open("rb") as source:
        actual = hashlib.file_digest(source, "sha256").hexdigest()
    if actual != expected:
        raise ValueError(
            f"Official download checksum mismatch for {path.name}: expected {expected}, got {actual}"
        )
    return actual


def windows(path: Path) -> str:
    return subprocess.check_output(["wslpath", "-w", str(path.resolve())], text=True).strip()


def run_batch(path: Path, lines: list[str]):
    path.write_bytes(("@echo off\r\n" + "\r\n".join(lines) + "\r\n").encode())
    subprocess.run(["/mnt/c/Windows/System32/cmd.exe", "/d", "/c", windows(path)], check=True)


def sync_application_code(root: Path, bundle: Path) -> None:
    """Replace application Python code, migrations, and README cleanly."""
    shutil.copy2(root / "LICENSE", bundle / "CAIRN-LICENSE.txt")
    shutil.copy2(root / "apps/desktop/README.md", bundle / "README.md")
    for managed in (bundle / "app", bundle / "migrations"):
        if managed.is_symlink():
            managed.unlink()
        elif managed.exists():
            shutil.rmtree(managed)
    for source, target in [
        (root / "apps/desktop/src/cairn_desktop", bundle / "app/cairn_desktop"),
        (root / "apps/api/src/cairn_api", bundle / "app/cairn_api"),
        (root / "apps/worker/src/cairn_worker", bundle / "app/cairn_worker"),
        (root / "apps/api/migrations", bundle / "migrations"),
    ]:
        shutil.copytree(
            source,
            target,
            ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--github-client-id", help="Publisher's public OAuth App Client ID (Device Flow enabled); never a secret")
    parser.add_argument(
        "--code-only",
        action="store_true",
        help="Reuse this bundle's already built third-party runtime",
    )
    parser.add_argument("--postgres", type=Path, default=Path("/mnt/c/Program Files/PostgreSQL/18"))
    parser.add_argument(
        "--vcvars",
        type=Path,
        default=Path(
            "/mnt/d/Program Files/Microsoft Visual Studio/2022/Community/VC/Auxiliary/Build/vcvars64.bat"
        ),
    )
    args = parser.parse_args()
    if args.github_client_id is not None and not re.fullmatch(r"[A-Za-z0-9_.-]{1,160}", args.github_client_id):
        parser.error("--github-client-id must be a public Client ID")
    bundle = args.output.resolve()
    bundle.mkdir(parents=True, exist_ok=True)
    downloads = ROOT / ".superpowers/desktop-downloads"
    mingit = downloads / MINGIT_ARCHIVE
    verify_sha256(mingit, DOWNLOAD_SHA256[MINGIT_ARCHIVE])
    with ZipFile(mingit) as archive:
        archive.extractall(bundle / "git")
    (bundle / "github-app.json").write_text(json.dumps({"clientId": args.github_client_id}), encoding="utf-8")
    build = ROOT / ".superpowers/desktop-build"
    # Replace managed application directories cleanly so deleted/renamed files never linger.
    sync_application_code(ROOT, bundle)
    native = bundle.parent / "native-build"
    native.mkdir(exist_ok=True)
    if not args.code_only:
        python_archive = downloads / PYTHON_ARCHIVE
        pgvector_archive = downloads / PGVECTOR_ARCHIVE
        webview2_archive = downloads / WEBVIEW2_ARCHIVE
        for archive_path, archive_name in (
            (python_archive, PYTHON_ARCHIVE),
            (pgvector_archive, PGVECTOR_ARCHIVE),
            (webview2_archive, WEBVIEW2_ARCHIVE),
        ):
            verify_sha256(archive_path, DOWNLOAD_SHA256[archive_name])
        for name in ("bin", "lib", "share"):
            shutil.copytree(args.postgres / name, bundle / "postgres" / name, dirs_exist_ok=True)
        for name in ("server_license.txt", "commandlinetools_3rd_party_licenses.txt"):
            shutil.copy2(args.postgres / name, bundle / "postgres" / name)
        with ZipFile(python_archive) as archive:
            archive.extractall(bundle / "python")
        shutil.copytree(
            build / "python-libs", bundle / "python/Lib/site-packages", dirs_exist_ok=True
        )
        (bundle / "python/python313._pth").write_text(
            "python313.zip\n.\nLib/site-packages\n../app\nimport site\n"
        )
        with ZipFile(pgvector_archive) as archive:
            archive.extractall(native)
        vector = native / "pgvector-0.8.7"
        run_batch(
            native / "vector.cmd",
            [
                'call "' + windows(args.vcvars) + '" >nul',
                "if errorlevel 1 exit /b 1",
                'set "PGROOT=' + windows(args.postgres) + '"',
                'cd /d "' + windows(vector) + '"',
                "nmake /nologo /F Makefile.win OPTFLAGS=/O2",
                "if errorlevel 1 exit /b 1",
            ],
        )
        shutil.copy2(vector / "vector.dll", bundle / "postgres/lib/vector.dll")
        shutil.copy2(vector / "vector.control", bundle / "postgres/share/extension/vector.control")
        for path in (vector / "sql").glob("*.sql"):
            shutil.copy2(path, bundle / "postgres/share/extension" / path.name)
        shutil.copy2(vector / "LICENSE", bundle / "postgres/pgvector-LICENSE")
        with ZipFile(webview2_archive) as archive:
            for name in [
                "lib/net462/Microsoft.Web.WebView2.Core.dll",
                "lib/net462/Microsoft.Web.WebView2.WinForms.dll",
                "runtimes/win-x64/native/WebView2Loader.dll",
                "LICENSE.txt",
            ]:
                (bundle / Path(name).name).write_bytes(archive.read(name))
    shutil.copy2(ROOT / "apps/desktop/windows/Cairn.cs", native / "Cairn.cs")
    shutil.copy2(ROOT / "apps/desktop/windows/Cairn.ico", native / "Cairn.ico")
    run_batch(
        native / "shell.cmd",
        [
            'cd /d "' + windows(bundle) + '"',
            '"'
            + windows(args.vcvars.parents[3] / "MSBuild/Current/Bin/Roslyn/csc.exe")
            + '" /nologo /target:winexe /platform:x64 /out:Cairn.exe '
            + '/win32icon:"'
            + windows(native / "Cairn.ico")
            + '" '
            + "/reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll "
            '/reference:Microsoft.Web.WebView2.Core.dll /reference:Microsoft.Web.WebView2.WinForms.dll "'
            + windows(native / "Cairn.cs")
            + '"',
            "if errorlevel 1 exit /b 1",
        ],
    )
    subprocess.run(
        ["pnpm", "exec", "vite", "build", "--emptyOutDir", "--outDir", str(bundle / "web")],
        cwd=ROOT / "apps/web",
        env={**os.environ, "VITE_IDENTITY_API_URL": ""},
        check=True,
    )
    manifest = {
        "platform": "win32-x64",
        "python": "3.13.17",
        "postgres": "18",
        "pgvector": "0.8.7",
        "webview2Sdk": "1.0.4258.31",
        "git": "2.56.0.windows.4",
        "downloads": {},
    }
    for name, expected in DOWNLOAD_SHA256.items():
        manifest["downloads"][name] = verify_sha256(downloads / name, expected)
    (bundle / "bundle.json").write_text(json.dumps(manifest, indent=2))
    print("Built " + str(bundle / "Cairn.exe"))


if __name__ == "__main__":
    main()
