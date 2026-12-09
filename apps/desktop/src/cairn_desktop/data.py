"""Single-owner data directories and cold, checksummed local backups."""

import errno
import hashlib
import json
import os
import shutil
import stat
import tempfile
import zipfile
import zlib
from pathlib import Path
from typing import IO, Self, cast

MAX_MANIFEST_BYTES = 16 * 1024 * 1024
MAX_RESTORE_ENTRIES = 100_000
MAX_RESTORE_BYTES = 4 * 1024 * 1024 * 1024
_COPY_CHUNK_BYTES = 1024 * 1024
SETTINGS_SECRET_KEYS = (
    "databasePassword",
    "csrfSecret",
    "rateLimitSecret",
    "searchSecret",
    "objectSecret",
)
_WINDOWS_ILLEGAL_CHARS = frozenset('<>:"|?*')
_WINDOWS_RESERVED_NAMES = frozenset(
    {"CON", "PRN", "AUX", "NUL"}
    | {f"COM{i}" for i in range(1, 10)}
    | {f"LPT{i}" for i in range(1, 10)}
)


def is_valid_settings(values: object) -> bool:
    if not isinstance(values, dict):
        return False
    mapping = cast(dict[object, object], values)
    if mapping.get("version") != 1:
        return False
    for key in SETTINGS_SECRET_KEYS:
        secret = mapping.get(key)
        if not (
            isinstance(secret, str)
            and len(secret) == 64
            and all(c in "0123456789abcdef" for c in secret)
        ):
            return False
    return True


def validate_data_directory(directory: Path) -> None:
    if (
        directory.exists()
        and not (directory / "settings.json").is_file()
        and any(directory.iterdir())
    ):
        raise ValueError("Choose an empty directory or an existing Cairn data directory")


class DataLock:
    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self.handle: IO[bytes] | None = None

    def __enter__(self) -> Self:
        self.directory.mkdir(parents=True, exist_ok=True)
        self.handle = (self.directory / ".owner.lock").open("a+b")
        try:
            self.handle.seek(0)
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(self.handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(self.handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if self.handle.read(1) == b"":
                self.handle.write(b"0")
                self.handle.flush()
            self.handle.seek(0)
        except OSError as error:
            self.handle.close()
            self.handle = None
            raise RuntimeError("This Cairn data directory is already in use") from error
        except BaseException:
            self.handle.close()
            self.handle = None
            raise
        return self

    def __exit__(self, *_: object) -> None:
        if self.handle is None:
            return
        try:
            self.handle.seek(0)
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(self.handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(self.handle, fcntl.LOCK_UN)
        finally:
            self.handle.close()
            self.handle = None


def digest_file(path: Path) -> str:
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def _publish_new_file(source: Path, destination: Path) -> None:
    """Publish source at destination without replacing an existing file."""
    if os.name == "nt":
        # Windows os.rename calls MoveFileExW without MOVEFILE_REPLACE_EXISTING:
        # atomic no-clobber across NTFS, FAT32, and exFAT.
        os.rename(source, destination)
        return
    try:
        os.link(source, destination)
    except OSError as error:
        if error.errno not in {errno.EPERM, errno.EOPNOTSUPP, errno.EXDEV, errno.ENOSYS}:
            raise
        if os.path.lexists(destination):
            raise FileExistsError(
                errno.EEXIST, os.strerror(errno.EEXIST), str(destination)
            ) from error
        os.rename(source, destination)


def _read_bounded(stream: IO[bytes], limit: int, message: str) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while chunk := stream.read(min(_COPY_CHUNK_BYTES, limit - total + 1)):
        total += len(chunk)
        if total > limit:
            raise ValueError(message)
        chunks.append(chunk)
    return b"".join(chunks)


def backup_data(directory: Path, destination: Path) -> None:
    """Caller holds DataLock and has confirmed a clean database shutdown."""
    directory = directory.resolve()
    destination = destination.resolve()
    if destination.is_relative_to(directory) or destination.exists():
        raise ValueError("Backup destination must be a new file outside the data directory")
    if (directory / "postgres" / "postmaster.pid").exists():
        raise ValueError("Stop Cairn before backing up its database")
    if (directory / "postgres" / "PG_VERSION").read_text().strip() != "18":
        raise ValueError("This prototype only backs up PostgreSQL 18 data")
    files = [directory / "settings.json"]
    directories: list[str] = []
    for name in ("postgres", "objects"):
        for path in [directory / name, *(directory / name).rglob("*")]:
            if path.relative_to(directory).parts[:2] == ("objects", ".staging"):
                continue
            if path.is_symlink() or not path.resolve().is_relative_to(directory):
                raise ValueError("Backup cannot include filesystem links")
            if path.is_dir():
                directories.append(path.relative_to(directory).as_posix())
            elif path.exists():
                files.append(path)
    manifest_files: dict[str, dict[str, int | str]] = {}
    manifest: dict[str, object] = {
        "format": 1,
        "platform": "win32",
        "postgres": "18",
        "files": manifest_files,
        "directories": directories,
    }
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as handle:
            temporary = Path(handle.name)
        with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for path in files:
                if path.is_symlink() or not path.resolve().is_relative_to(directory):
                    raise ValueError("Backup cannot include links outside the data directory")
                name = path.relative_to(directory).as_posix()
                manifest_files[name] = {"size": path.stat().st_size, "sha256": digest_file(path)}
                archive.write(path, name)
            archive.writestr("manifest.json", json.dumps(manifest))
        # Publish without replacing an existing backup, including on FAT32/exFAT.
        _publish_new_file(temporary, destination)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def restore_data(archive_path: Path, destination: Path) -> None:
    """Restore into a new directory only; never touch an existing installation."""
    destination = destination.resolve()
    if destination.exists():
        raise ValueError("Restore destination must not exist")
    destination.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=".cairn-restore-", dir=destination.parent))
    try:
        with zipfile.ZipFile(archive_path) as archive:
            names = archive.namelist()
            if len(names) > MAX_RESTORE_ENTRIES:
                raise ValueError("Backup contains too many entries")
            folded_names = [name.casefold() for name in names]
            if len(folded_names) != len(set(folded_names)):
                raise ValueError("Backup contains duplicate or case-colliding entries")
            manifest_info = archive.getinfo("manifest.json")
            if (
                stat.S_ISLNK(manifest_info.external_attr >> 16)
                or manifest_info.file_size > MAX_MANIFEST_BYTES
            ):
                raise ValueError("Backup manifest is invalid or too large")
            with archive.open(manifest_info) as source:
                raw_manifest: object = json.loads(
                    _read_bounded(source, MAX_MANIFEST_BYTES, "Backup manifest is too large")
                )
            manifest = (
                cast(dict[object, object], raw_manifest) if isinstance(raw_manifest, dict) else None
            )
            raw_files = manifest.get("files") if manifest is not None else None
            raw_directories = manifest.get("directories") if manifest is not None else None
            if (
                manifest is None
                or manifest.get("format") != 1
                or manifest.get("platform") != "win32"
                or manifest.get("postgres") != "18"
                or not isinstance(raw_files, dict)
                or not isinstance(raw_directories, list)
            ):
                raise ValueError("Unsupported Cairn backup format")
            raw_directories_list = cast(list[object], raw_directories)
            if len(raw_directories_list) > MAX_RESTORE_ENTRIES or not all(
                isinstance(name, str) for name in raw_directories_list
            ):
                raise ValueError("Unsupported Cairn backup format")
            directories = cast(list[str], raw_directories_list)
            raw_files_mapping = cast(dict[object, object], raw_files)
            if not all(isinstance(name, str) for name in raw_files_mapping) or set(names) != {
                *raw_files_mapping,
                "manifest.json",
            }:
                raise ValueError("Backup contains duplicate or unlisted entries")
            files = cast(dict[str, object], raw_files_mapping)
            folded_dirs = [name.casefold() for name in directories]
            if len(folded_dirs) != len(set(folded_dirs)) or set(folded_dirs).intersection(
                folded_names
            ):
                raise ValueError("Backup contains colliding directory entries")
            for name in directories:
                parts = backup_path(name)
                if parts[0] not in {"postgres", "objects"}:
                    raise ValueError("Invalid backup directory")
                staging.joinpath(*parts).mkdir(parents=True, exist_ok=True)
            total_bytes = 0
            for name, expected in files.items():
                parts = backup_path(name)
                info = archive.getinfo(name)
                expected_mapping = (
                    cast(dict[object, object], expected) if isinstance(expected, dict) else None
                )
                expected_size = (
                    expected_mapping.get("size") if expected_mapping is not None else None
                )
                expected_sha256 = (
                    expected_mapping.get("sha256") if expected_mapping is not None else None
                )
                if (
                    stat.S_ISLNK(info.external_attr >> 16)
                    or not isinstance(expected_size, int)
                    or isinstance(expected_size, bool)
                    or expected_size < 0
                    or expected_size != info.file_size
                    or not isinstance(expected_sha256, str)
                ):
                    raise ValueError("Invalid backup entry")
                if total_bytes + expected_size > MAX_RESTORE_BYTES:
                    raise ValueError("Backup exceeds maximum restore size")
                target = staging.joinpath(*parts)
                target.parent.mkdir(parents=True, exist_ok=True)
                digest = hashlib.sha256()
                written = 0
                with archive.open(info) as source, target.open("xb") as output:
                    while chunk := source.read(min(_COPY_CHUNK_BYTES, expected_size - written + 1)):
                        written += len(chunk)
                        total_bytes += len(chunk)
                        if written > expected_size or total_bytes > MAX_RESTORE_BYTES:
                            raise ValueError("Backup entry exceeds allowed size")
                        digest.update(chunk)
                        output.write(chunk)
                if written != expected_size:
                    raise ValueError("Backup entry size mismatch")
                if digest.hexdigest() != expected_sha256:
                    raise ValueError("Backup checksum mismatch")
            pg_version = staging / "postgres" / "PG_VERSION"
            if not pg_version.is_file() or pg_version.read_text(encoding="utf-8").strip() != "18":
                raise ValueError("Incompatible database backup")
            settings_path = staging / "settings.json"
            if not settings_path.is_file():
                raise ValueError("Backup has no application settings")
            try:
                settings_values = json.loads(settings_path.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
                raise ValueError("Backup has invalid application settings") from error
            if not is_valid_settings(settings_values):
                raise ValueError("Backup has invalid application settings")
            if (staging / "postgres" / "postmaster.pid").exists():
                raise ValueError("Backup was taken from a running database")
        try:
            staging.rename(destination)
        except OSError as error:
            raise ValueError("Cannot move restored backup into destination") from error
    except (
        zipfile.BadZipFile,
        zlib.error,
        KeyError,
        json.JSONDecodeError,
        UnicodeDecodeError,
    ) as error:
        raise ValueError("Invalid Cairn backup") from error
    finally:
        if staging.exists():
            shutil.rmtree(staging)


def backup_path(name: str) -> tuple[str, ...]:
    if not name or "\\" in name or name.startswith("/") or name.endswith("/"):
        raise ValueError("Invalid backup path")
    parts = tuple(name.split("/"))
    if (
        any(
            not p
            or p in (".", "..")
            or p.endswith((".", " "))
            or any(ord(c) < 32 or c in _WINDOWS_ILLEGAL_CHARS for c in p)
            or p.split(".", 1)[0].upper() in _WINDOWS_RESERVED_NAMES
            for p in parts
        )
        or (parts[0] not in {"postgres", "objects"} and name != "settings.json")
    ):
        raise ValueError("Invalid backup path")
    return parts
