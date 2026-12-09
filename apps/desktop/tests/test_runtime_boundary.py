from pathlib import Path

from cairn_api.app import CairnFastAPI
from fastapi.testclient import TestClient


def test_only_the_native_application_can_reach_local_routes():
    from cairn_desktop.http import DesktopAccess

    app = CairnFastAPI()

    @app.get("/private")
    def private():
        return {"private": "project"}

    app.add_middleware(DesktopAccess, origin="http://127.0.0.1:8088", token="test-capability")
    with TestClient(app, base_url="http://127.0.0.1:8088") as client:
        denied = client.get("/private")
        assert denied.status_code == 403
        assert denied.json()["code"] == "desktop_access_denied"
        assert denied.json()["traceId"] == denied.headers["X-Request-ID"]
        assert denied.headers["Referrer-Policy"] == "no-referrer"
        assert denied.headers["X-Content-Type-Options"] == "nosniff"
        headers = {"X-Cairn-Desktop": "test-capability"}
        assert client.get("/private", headers=headers).json() == {"private": "project"}
        assert (
            client.get("/private", headers={**headers, "Host": "attacker.test:8088"}).status_code
            == 403
        )
        assert (
            client.get(
                "/private", headers={**headers, "Origin": "https://attacker.test"}
            ).status_code
            == 403
        )
        assert (
            client.get("/private", headers={**headers, "Sec-Fetch-Site": "cross-site"}).status_code
            == 403
        )
        client.cookies.set("cairn_desktop_8088", "test-capability")
        assert client.get("/private").status_code == 200
        client.cookies.set("cairn_desktop_8088", "old-capability")
        assert client.get("/private").status_code == 403


def _valid_settings_json() -> str:
    import json

    from cairn_desktop.data import SETTINGS_SECRET_KEYS

    return json.dumps({"version": 1, **{key: "a" * 64 for key in SETTINGS_SECRET_KEYS}})


def _sample_data_dir(data: Path) -> Path:
    (data / "postgres").mkdir(parents=True)
    (data / "postgres" / "pg_tblspc").mkdir()
    (data / "postgres" / "PG_VERSION").write_text("18\n")
    (data / "objects" / "org").mkdir(parents=True)
    (data / "objects" / "org" / "body").write_bytes(b"retained object")
    (data / "settings.json").write_text(_valid_settings_json())
    return data


def _build_backup_zip(
    archive: Path,
    entries: dict[str, bytes],
    *,
    directories: list[str] | None = None,
    manifest_overrides: dict | None = None,
) -> None:
    import hashlib
    import json
    import zipfile

    manifest = {
        "format": 1,
        "platform": "win32",
        "postgres": "18",
        "files": {
            name: {"size": len(content), "sha256": hashlib.sha256(content).hexdigest()}
            for name, content in entries.items()
        },
        "directories": directories if directories is not None else ["postgres", "objects"],
    }
    if manifest_overrides:
        manifest.update(manifest_overrides)
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as output:
        for name, content in entries.items():
            output.writestr(name, content)
        output.writestr("manifest.json", json.dumps(manifest))


def _forge_zip_uncompressed_size(archive: Path, entry_name: str, declared_size: int) -> None:
    import struct
    import zipfile

    with zipfile.ZipFile(archive, "r") as zf:
        info = zf.getinfo(entry_name)
        local_offset = info.header_offset
    raw = bytearray(archive.read_bytes())
    assert raw[local_offset : local_offset + 4] == b"PK\x03\x04"
    struct.pack_into("<I", raw, local_offset + 22, declared_size)
    encoded_name = entry_name.encode("utf-8")
    pos = 0
    patched_cd = False
    while True:
        idx = raw.find(b"PK\x01\x02", pos)
        if idx == -1:
            break
        name_len = struct.unpack_from("<H", raw, idx + 28)[0]
        if bytes(raw[idx + 46 : idx + 46 + name_len]) == encoded_name:
            struct.pack_into("<I", raw, idx + 24, declared_size)
            patched_cd = True
            break
        pos = idx + 4
    assert patched_cd
    archive.write_bytes(bytes(raw))
    with zipfile.ZipFile(archive, "r") as zf:
        assert zf.getinfo(entry_name).file_size == declared_size


def test_backup_roundtrip_and_restore_never_overwrites_existing_data(tmp_path: Path):
    import json
    import zipfile

    import pytest
    from cairn_desktop.data import backup_data, restore_data

    data = _sample_data_dir(tmp_path / "original")
    (data / "objects" / ".staging" / "crash-tmp").mkdir(parents=True)
    (data / "objects" / ".staging" / "crash-tmp" / "body").write_bytes(b"transient upload")
    (data / "logs").mkdir()
    (data / "logs" / "private.log").write_text("excluded")
    (data / "model-settings.dpapi").write_bytes(b"encrypted-model-credentials-excluded")
    (data / "workspace-settings.dpapi").write_bytes(b"encrypted-github-credentials-excluded")
    archive = tmp_path / "backup.cairn"
    backup_data(data, archive)
    with zipfile.ZipFile(archive) as bundled:
        assert not any(".staging" in name for name in bundled.namelist())
        manifest = json.loads(bundled.read("manifest.json"))
        assert not any(".staging" in name for name in manifest["directories"])
    restored = tmp_path / "restored"
    restore_data(archive, restored)
    assert (restored / "objects" / "org" / "body").read_bytes() == b"retained object"
    assert not (restored / "objects" / ".staging").exists()
    assert (restored / "postgres" / "PG_VERSION").read_text() == "18\n"
    assert (restored / "postgres" / "pg_tblspc").is_dir()
    assert not (restored / "logs").exists()
    assert not (restored / "model-settings.dpapi").exists()
    assert not (restored / "workspace-settings.dpapi").exists()

    with pytest.raises(ValueError, match="empty|exist"):
        restore_data(archive, restored)
    assert (restored / "objects" / "org" / "body").read_bytes() == b"retained object"


def test_corrupt_and_traversal_backups_leave_no_partial_destination(tmp_path: Path):
    import json
    import zipfile

    import pytest
    from cairn_desktop.data import restore_data

    for name in ["../escape", "postgres/PG_VERSION"]:
        archive = tmp_path / "bad.cairn"
        with zipfile.ZipFile(archive, "w") as output:
            output.writestr(
                "manifest.json",
                json.dumps(
                    {
                        "format": 1,
                        "platform": "win32",
                        "postgres": "18",
                        "files": {name: {"size": 3, "sha256": "0" * 64}},
                        "directories": [],
                    }
                ),
            )
            output.writestr(name, b"bad")
        destination = tmp_path / "restored"
        with pytest.raises(ValueError):
            restore_data(archive, destination)
        assert not destination.exists()
        assert not (tmp_path / "escape").exists()


def test_data_lock_refuses_second_owner_and_releases_on_exit(tmp_path: Path):
    import pytest
    from cairn_desktop.data import DataLock

    with DataLock(tmp_path), pytest.raises(RuntimeError, match="already"), DataLock(tmp_path):
        pass
    with DataLock(tmp_path):
        pass


def test_data_lock_closes_handle_on_permission_error_during_read_or_lock(
    tmp_path: Path, monkeypatch
):
    import fcntl

    import pytest
    from cairn_desktop.data import DataLock

    opened_handles = []
    real_open = Path.open

    class FailingReadHandle:
        def __init__(self, inner):
            self._inner = inner
            self.closed = False

        def fileno(self):
            return self._inner.fileno()

        def seek(self, offset):
            return self._inner.seek(offset)

        def read(self, _size=-1):
            raise PermissionError(13, "Permission denied")

        def close(self):
            self.closed = True
            return self._inner.close()

    def tracking_open(path_self, *args, **kwargs):
        handle = FailingReadHandle(real_open(path_self, *args, **kwargs))
        opened_handles.append(handle)
        return handle

    monkeypatch.setattr(Path, "open", tracking_open)
    lock = DataLock(tmp_path / "read-fail")
    with pytest.raises(RuntimeError, match="already in use"):
        lock.__enter__()
    assert len(opened_handles) == 1
    assert opened_handles[0].closed is True
    assert lock.handle is None

    # Simulate lock acquisition itself failing with PermissionError (Windows mandatory lock).
    monkeypatch.undo()
    opened_handles.clear()

    class TrackingHandle:
        def __init__(self, inner):
            self._inner = inner
            self.closed = False

        def fileno(self):
            return self._inner.fileno()

        def seek(self, offset):
            return self._inner.seek(offset)

        def close(self):
            self.closed = True
            return self._inner.close()

    def tracking_open_lock_fail(path_self, *args, **kwargs):
        handle = TrackingHandle(real_open(path_self, *args, **kwargs))
        opened_handles.append(handle)
        return handle

    def fail_flock(_handle, _flags):
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(Path, "open", tracking_open_lock_fail)
    monkeypatch.setattr(fcntl, "flock", fail_flock)
    lock2 = DataLock(tmp_path / "lock-fail")
    with pytest.raises(RuntimeError, match="already in use"):
        lock2.__enter__()
    assert len(opened_handles) == 1
    assert opened_handles[0].closed is True
    assert lock2.handle is None


def test_backup_no_clobber_and_unsupported_hard_link_fallback(tmp_path: Path, monkeypatch):
    import errno
    import os

    import pytest
    from cairn_desktop.data import _publish_new_file, backup_data, restore_data

    data = _sample_data_dir(tmp_path / "source")
    existing = tmp_path / "existing.cairn"
    existing.write_bytes(b"keep-existing-backup")
    with pytest.raises(ValueError, match="new file"):
        backup_data(data, existing)
    assert existing.read_bytes() == b"keep-existing-backup"

    for error in (
        OSError(errno.EOPNOTSUPP, "Operation not supported"),
        PermissionError(errno.EPERM, "Operation not permitted"),
    ):
        def raise_unsupported(_src, _dst, exc=error):
            raise exc

        monkeypatch.setattr(os, "link", raise_unsupported)
        # Fallback must still refuse to overwrite an existing destination.
        candidate = tmp_path / f"candidate-{error.errno}.tmp"
        candidate.write_bytes(b"new-bytes")
        with pytest.raises(FileExistsError):
            _publish_new_file(candidate, existing)
        assert existing.read_bytes() == b"keep-existing-backup"
        candidate.unlink()

        out_dir = tmp_path / f"fat32-{error.errno}"
        archive = out_dir / "backup.cairn"
        backup_data(data, archive)
        assert [p.name for p in out_dir.iterdir()] == ["backup.cairn"]
        restored = tmp_path / f"restored-{error.errno}"
        restore_data(archive, restored)
        assert (restored / "objects" / "org" / "body").read_bytes() == b"retained object"

    # On Windows (os.name == "nt"), publish uses os.rename directly without os.link.
    monkeypatch.setattr(os, "name", "nt")
    nt_src = tmp_path / "nt-src.tmp"
    nt_dst = tmp_path / "nt-dst.cairn"
    nt_src.write_bytes(b"win-fat32-backup")
    _publish_new_file(nt_src, nt_dst)
    assert not nt_src.exists()
    assert nt_dst.read_bytes() == b"win-fat32-backup"


def test_restore_rejects_zip_bombs_and_size_or_entry_caps(tmp_path: Path, monkeypatch):
    import hashlib
    import io
    import json
    import zipfile

    import pytest
    from cairn_desktop import data as desktop_data

    settings_bytes = _valid_settings_json().encode("utf-8")

    # 1. Forged small file_size header on a DEFLATE-compressed member (zip bomb).
    bomb = tmp_path / "forged-member.cairn"
    big_payload = b"\x00" * (64 * 1024)
    _build_backup_zip(
        bomb,
        {
            "postgres/PG_VERSION": b"18\n",
            "settings.json": settings_bytes,
            "objects/org/body": big_payload,
        },
        manifest_overrides={
            "files": {
                "postgres/PG_VERSION": {
                    "size": 3,
                    "sha256": hashlib.sha256(b"18\n").hexdigest(),
                },
                "settings.json": {
                    "size": len(settings_bytes),
                    "sha256": hashlib.sha256(settings_bytes).hexdigest(),
                },
                "objects/org/body": {
                    "size": 16,
                    "sha256": hashlib.sha256(b"\x00" * 16).hexdigest(),
                },
            }
        },
    )
    _forge_zip_uncompressed_size(bomb, "objects/org/body", 16)
    dest1 = tmp_path / "dest-bomb"
    with pytest.raises(ValueError):
        desktop_data.restore_data(bomb, dest1)
    assert not dest1.exists()
    assert not list(tmp_path.glob(".cairn-restore-*"))

    # 2. Streaming byte limit enforcement even when stream ignores header file_size.
    stream_bomb = tmp_path / "stream-bomb.cairn"
    _build_backup_zip(
        stream_bomb,
        {
            "postgres/PG_VERSION": b"18\n",
            "settings.json": settings_bytes,
            "objects/org/body": b"0" * 16,
        },
    )
    real_zip_open = zipfile.ZipFile.open

    def inflated_member_open(self, name, *args, **kwargs):
        entry_name = name.filename if isinstance(name, zipfile.ZipInfo) else name
        if entry_name == "objects/org/body":
            return io.BytesIO(b"0" * (64 * 1024))
        return real_zip_open(self, name, *args, **kwargs)

    monkeypatch.setattr(zipfile.ZipFile, "open", inflated_member_open)
    dest2 = tmp_path / "dest-stream-bomb"
    with pytest.raises(ValueError, match="exceeds allowed size"):
        desktop_data.restore_data(stream_bomb, dest2)
    assert not dest2.exists()
    assert not list(tmp_path.glob(".cairn-restore-*"))
    monkeypatch.undo()

    # 3. Streaming manifest.json limit enforcement beyond declared header file_size.
    def inflated_manifest_open(self, name, *args, **kwargs):
        entry_name = name.filename if isinstance(name, zipfile.ZipInfo) else name
        if entry_name == "manifest.json":
            return io.BytesIO(json.dumps({"pad": "x" * 1024}).encode("utf-8"))
        return real_zip_open(self, name, *args, **kwargs)

    manifest_bomb = tmp_path / "forged-manifest.cairn"
    with zipfile.ZipFile(manifest_bomb, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", b"{}")
    monkeypatch.setattr(desktop_data, "MAX_MANIFEST_BYTES", 64)
    monkeypatch.setattr(zipfile.ZipFile, "open", inflated_manifest_open)
    dest3 = tmp_path / "dest-manifest"
    with pytest.raises(ValueError, match="manifest is too large"):
        desktop_data.restore_data(manifest_bomb, dest3)
    assert not dest3.exists()
    monkeypatch.undo()

    # 4. High-ratio DEFLATE payload exceeding total decompressed archive cap.
    capped = tmp_path / "capped.cairn"
    _build_backup_zip(
        capped,
        {
            "postgres/PG_VERSION": b"18\n",
            "settings.json": settings_bytes,
            "objects/org/body": b"\x00" * (64 * 1024),
        },
    )
    monkeypatch.setattr(desktop_data, "MAX_RESTORE_BYTES", 1024)
    dest4 = tmp_path / "dest-capped"
    with pytest.raises(ValueError, match="maximum restore size"):
        desktop_data.restore_data(capped, dest4)
    assert not dest4.exists()
    monkeypatch.undo()

    # 5. Entry count cap.
    monkeypatch.setattr(desktop_data, "MAX_RESTORE_ENTRIES", 2)
    dest5 = tmp_path / "dest-entries"
    with pytest.raises(ValueError, match="too many entries"):
        desktop_data.restore_data(capped, dest5)
    assert not dest5.exists()


def test_restore_rejects_case_insensitive_duplicate_entries(tmp_path: Path):
    import pytest
    from cairn_desktop.data import restore_data

    archive = tmp_path / "case-collision.cairn"
    _build_backup_zip(
        archive,
        {
            "postgres/PG_VERSION": b"18\n",
            "postgres/pg_version": b"18\n",
            "settings.json": _valid_settings_json().encode("utf-8"),
        },
    )
    destination = tmp_path / "restored"
    with pytest.raises(ValueError, match="duplicate|case-colliding"):
        restore_data(archive, destination)
    assert not destination.exists()
    assert not list(tmp_path.glob(".cairn-restore-*"))


def test_restore_rejects_windows_reserved_and_illegal_paths(tmp_path: Path):
    import pytest
    from cairn_desktop.data import restore_data

    settings_bytes = _valid_settings_json().encode("utf-8")
    for bad_path in (
        "objects/CON",
        "objects/con.txt",
        "objects/nul.log",
        "objects/COM1",
        "objects/LPT9.dat",
        "objects/bad<name",
        "objects/bad\x01name",
        "objects/trailing.",
    ):
        archive = tmp_path / "reserved.cairn"
        _build_backup_zip(
            archive,
            {
                "postgres/PG_VERSION": b"18\n",
                "settings.json": settings_bytes,
                bad_path: b"data",
            },
        )
        destination = tmp_path / "restored"
        with pytest.raises(ValueError, match="Invalid backup path"):
            restore_data(archive, destination)
        assert not destination.exists()
        assert not list(tmp_path.glob(".cairn-restore-*"))


def test_restore_rejects_malformed_settings_json(tmp_path: Path):
    import json

    import pytest
    from cairn_desktop.data import SETTINGS_SECRET_KEYS, restore_data

    invalid_payloads = [
        b"{broken-json",
        b'{"version": 1}',
        json.dumps({"version": 2, **{key: "a" * 64 for key in SETTINGS_SECRET_KEYS}}).encode(),
        json.dumps({"version": 1, **{key: "z" * 64 for key in SETTINGS_SECRET_KEYS}}).encode(),
    ]
    for index, payload in enumerate(invalid_payloads):
        archive = tmp_path / f"bad-settings-{index}.cairn"
        _build_backup_zip(
            archive,
            {
                "postgres/PG_VERSION": b"18\n",
                "settings.json": payload,
            },
        )
        destination = tmp_path / f"restored-{index}"
        with pytest.raises(ValueError, match="invalid application settings"):
            restore_data(archive, destination)
        assert not destination.exists()
        assert not list(tmp_path.glob(".cairn-restore-*"))


def test_startup_refuses_an_unrelated_nonempty_directory(tmp_path: Path):
    import pytest
    from cairn_desktop.data import validate_data_directory

    unrelated = tmp_path / "documents"
    unrelated.mkdir()
    sentinel = unrelated / "keep.txt"
    sentinel.write_text("user document")
    with pytest.raises(ValueError, match="empty|Cairn"):
        validate_data_directory(unrelated)
    assert sentinel.read_text() == "user document"
    assert list(unrelated.iterdir()) == [sentinel]
    validate_data_directory(tmp_path / "new-data")
