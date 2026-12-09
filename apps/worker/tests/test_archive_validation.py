import mimetypes
import struct
from collections.abc import Sequence
from io import BytesIO
from tempfile import SpooledTemporaryFile as RealSpooledTemporaryFile
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

import cairn_worker.archive as archive_module
import pytest
from cairn_api.knowledge.media import SupportedMediaType
from cairn_worker.archive import ARCHIVE_MAX_RAW_ENTRIES, inspect_archive
from cairn_worker.errors import WorkerFailure

from apps.worker.tests.fixture_factory import docx_fixture, pptx_fixture, xlsx_fixture


def _archive(
    entries: Sequence[tuple[str | ZipInfo, bytes]], *, compression: int = ZIP_STORED
) -> bytes:
    target = BytesIO()
    with ZipFile(target, "w", compression=compression) as archive:
        for name, content in entries:
            archive.writestr(name, content)
    return target.getvalue()


def _patch_flags(payload: bytes, flag: int) -> bytes:
    changed = bytearray(payload)
    local = changed.index(b"PK\x03\x04")
    central = changed.index(b"PK\x01\x02")
    struct.pack_into("<H", changed, local + 6, flag)
    struct.pack_into("<H", changed, central + 8, flag)
    return bytes(changed)


def _patch_declared_size(payload: bytes, size: int) -> bytes:
    changed = bytearray(payload)
    central = changed.index(b"PK\x01\x02")
    struct.pack_into("<I", changed, central + 24, size)
    return bytes(changed)


def _patch_all_declared_sizes(payload: bytes, size: int) -> bytes:
    changed = bytearray(payload)
    offset = 0
    while True:
        try:
            central = changed.index(b"PK\x01\x02", offset)
        except ValueError:
            break
        struct.pack_into("<I", changed, central + 20, size)
        struct.pack_into("<I", changed, central + 24, size)
        offset = central + 4
    return bytes(changed)


def _patch_crc(payload: bytes, crc: int) -> bytes:
    changed = bytearray(payload)
    local = changed.index(b"PK\x03\x04")
    central = changed.index(b"PK\x01\x02")
    struct.pack_into("<I", changed, local + 14, crc)
    struct.pack_into("<I", changed, central + 16, crc)
    return bytes(changed)


def _nul_name_archive() -> bytes:
    changed = bytearray(_archive([("nulXname.txt", b"safe text")]))
    first = changed.index(b"nulXname.txt")
    second = changed.index(b"nulXname.txt", first + 1)
    changed[first + 3] = 0
    changed[second + 3] = 0
    return bytes(changed)


@pytest.mark.parametrize(
    "name",
    [
        "/absolute.txt",
        "C:/windows.txt",
        "C:\\windows.txt",
        "\\\\server\\share\\file.txt",
        "../escape.txt",
        "safe/../../escape.txt",
        "safe\\..\\escape.txt",
    ],
)
def test_rejects_unsafe_absolute_traversal_and_nul_paths(name: str) -> None:
    """Break caught: untrusted entry names must never escape the logical archive tree."""
    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(_archive([(name, b"safe text")])))

    assert raised.value.code == "archive_path_unsafe"


def test_rejects_nul_in_the_raw_central_directory_name() -> None:
    """Break caught: stdlib display-name truncation must not hide a raw NUL path alias."""
    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(_nul_name_archive()))

    assert raised.value.code == "archive_path_unsafe"


@pytest.mark.parametrize(
    "names",
    [
        ("Folder/Report.TXT", "folder/report.txt"),
        ("caf\N{LATIN SMALL LETTER E WITH ACUTE}.txt", "cafe\N{COMBINING ACUTE ACCENT}.txt"),
        ("folder\\report.txt", "folder/report.txt"),
    ],
)
def test_rejects_duplicate_file_paths_after_nfkc_separator_and_case_normalization(
    names: tuple[str, str],
) -> None:
    """Break caught: aliases must not create two children for one normalized logical path."""
    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(_archive([(names[0], b"one"), (names[1], b"two")])))

    assert raised.value.code == "archive_duplicate_path"


def test_rejects_duplicate_directory_paths_without_counting_them_as_files() -> None:
    """Break caught: directory aliases must not bypass archive-wide duplicate detection."""
    payload = _archive([("Folder/", b""), ("folder/", b""), ("folder/file.txt", b"x")])

    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(payload))

    assert raised.value.code == "archive_duplicate_path"


def test_rejects_unix_symlink_entries() -> None:
    """Break caught: ZIP symlink metadata must not be treated as an ordinary file."""
    link = ZipInfo("link.txt")
    link.create_system = 3
    link.external_attr = 0o120777 << 16

    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(_archive([(link, b"target.txt")])))

    assert raised.value.code == "archive_path_unsafe"


def test_rejects_encrypted_entry_flags_before_reading_content() -> None:
    """Break caught: encrypted members must be rejected even when their bytes look benign."""
    payload = _patch_flags(_archive([("secret.txt", b"not actually encrypted")]), 1)

    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(payload))

    assert raised.value.code == "archive_encrypted"


@pytest.mark.parametrize(
    ("name", "content"),
    [("nested.zip", b"plain"), ("renamed.bin", b"PK\x03\x04nested archive")],
)
def test_rejects_nested_archives_by_extension_or_signature(name: str, content: bytes) -> None:
    """Break caught: renaming a nested ZIP must not bypass recursive archive rejection."""
    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(_archive([(name, content)])))

    assert raised.value.code == "archive_nested"


def test_directories_do_not_count_toward_the_two_hundred_file_limit() -> None:
    """Break caught: harmless directory records must not consume the bounded file allowance."""
    entries = [(f"tree/{index}/", b"") for index in range(205)]
    entries.extend((f"tree/{index}/file.txt", b"x") for index in range(200))

    plans = inspect_archive(BytesIO(_archive(entries)))

    assert len(plans) == 200


def test_rejects_more_than_two_hundred_file_entries() -> None:
    """Break caught: file-count bombs must be stopped from creating unbounded child facts."""
    entries = [(f"entry-{index}.txt", b"x") for index in range(201)]

    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(_archive(entries)))

    assert raised.value.code == "archive_limit_exceeded"


@pytest.mark.parametrize(
    ("declared_size", "entry_count"),
    [
        (50 * 1024 * 1024 + 1, 1),
        (50 * 1024 * 1024, 11),
    ],
    ids=["entry", "aggregate"],
)
def test_rejects_declared_entry_and_aggregate_expansion_limits(
    declared_size: int, entry_count: int
) -> None:
    """Break caught: trusted work bounds must use central-directory sizes before extraction."""
    entries = [(f"entry-{index}.txt", b"x") for index in range(entry_count)]
    payload = _archive(entries)
    payload = (
        _patch_declared_size(payload, declared_size)
        if entry_count == 1
        else _patch_all_declared_sizes(payload, declared_size)
    )

    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(payload))

    assert raised.value.code == "archive_limit_exceeded"


def test_rejects_per_entry_and_archive_compression_ratios_over_one_hundred() -> None:
    """Break caught: highly compressible data must not turn small ZIPs into expansion bombs."""
    payload = _archive([("bomb.txt", b"0" * 100_000)], compression=ZIP_DEFLATED)

    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(payload))

    assert raised.value.code == "archive_limit_exceeded"


def test_rejects_crc_mismatch_instead_of_returning_valid_looking_siblings() -> None:
    """Break caught: corrupt content must invalidate the archive-wide plan."""
    payload = _archive([("valid.txt", b"valid"), ("corrupt.txt", b"corrupt")])
    payload = _patch_crc(payload, 0)

    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(payload))

    assert raised.value.code == "parser_failed"
    assert raised.value.retryable is False


def test_rejects_read_size_mismatch() -> None:
    """Break caught: a member yielding fewer bytes than declared must invalidate the archive."""
    payload = _patch_declared_size(_archive([("short.txt", b"short")]), 6)

    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(payload))

    assert raised.value.code == "parser_failed"
    assert raised.value.retryable is False


def test_rejects_a_corrupt_central_directory_with_a_bounded_failure() -> None:
    """Break caught: malformed ZIP metadata must not leak parser details or publish children."""
    payload = _archive([("valid.txt", b"valid")])[:-12]

    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(payload))

    assert (raised.value.code, raised.value.safe_detail) == (
        "parser_failed",
        "worker handler or parser failed",
    )
    assert raised.value.retryable is False


def test_accepts_and_nfkc_normalizes_a_unicode_directory_tree() -> None:
    """Break caught: safe Unicode directory trees must remain ingestible and deterministic."""
    payload = _archive(
        [
            ("资料/", b""),
            ("资料/Ｒｅｐｏｒｔ.txt", b"hello"),
            ("资料/notes.exe", b"binary"),
        ]
    )

    plans = inspect_archive(BytesIO(payload))

    assert [(plan.normalized_path, plan.error_code) for plan in plans] == [
        ("资料/Report.txt", None),
        ("资料/notes.exe", "unsupported_media_type"),
    ]
    assert plans[0].media is not None and plans[0].media.media_type == "text/plain"
    assert plans[1].media is None


def test_accepts_paths_and_titles_at_the_persistence_limits() -> None:
    """Break caught: exact model-boundary names must remain valid archive members."""
    title = f"{'a' * 508}.txt"
    normalized_path = f"{'d' * 511}/{title}"

    plans = inspect_archive(BytesIO(_archive([(normalized_path, b"safe text")])))

    assert len(normalized_path) == 1024
    assert len(title) == 512
    assert plans[0].normalized_path == normalized_path


@pytest.mark.parametrize(
    "name",
    [
        f"{'d' * 512}/{'a' * 508}.txt",
        f"{'a' * 509}.txt",
    ],
    ids=["normalized-path", "resource-title"],
)
def test_rejects_paths_and_titles_above_persistence_limits_before_extraction(
    name: str,
) -> None:
    """Break caught: oversized model fields must fail before any entry object is written."""
    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(_archive([(name, b"safe text")])))

    assert (raised.value.code, raised.value.retryable) == ("archive_path_unsafe", False)
    assert len(raised.value.safe_detail) <= 256


def test_accepts_multibyte_cjk_and_gb18030_files_split_at_prefix_boundary() -> None:
    """Break caught: slicing an 8 KiB prefix mid-codepoint must not reject valid text files."""
    # 3-byte UTF-8 Chinese characters split across 8192 bytes (8192 % 3 == 2).
    zh_markdown = ("# 标题\n" + "中" * 3000).encode("utf-8")
    zh_text = ("汉" * 3000).encode("utf-8")
    # 4-byte UTF-8 emoji split across 8192 bytes (1 + 4*2048 -> split at byte 8192).
    emoji_text = ("a" + "😀" * 2500).encode("utf-8")
    # 2-byte GB18030 CSV split across 8192 bytes (1 + 2*4095 + 1 lead byte).
    gb18030_csv = ("a," + "中" * 4500).encode("gb18030")
    assert len(zh_markdown) > 8192 and len(zh_text) > 8192
    assert len(emoji_text) > 8192 and len(gb18030_csv) > 8192

    payload = _archive(
        [
            ("docs/zh.md", zh_markdown),
            ("docs/zh.txt", zh_text),
            ("docs/emoji.txt", emoji_text),
            ("docs/data.csv", gb18030_csv),
        ]
    )
    plans = inspect_archive(BytesIO(payload))

    assert [(plan.normalized_path, plan.media.media_type if plan.media else None) for plan in plans] == [
        ("docs/zh.md", SupportedMediaType.MARKDOWN.value),
        ("docs/zh.txt", SupportedMediaType.TEXT.value),
        ("docs/emoji.txt", SupportedMediaType.TEXT.value),
        ("docs/data.csv", SupportedMediaType.CSV.value),
    ]


def test_rejects_short_file_with_genuinely_truncated_utf8_at_eof() -> None:
    """Break caught: prefix trimming must only apply when the file exceeds the prefix window."""
    broken_short = ("中文" * 10).encode("utf-8")[:-1]
    assert len(broken_short) < 8192

    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(_archive([("broken.md", broken_short)])))

    assert raised.value.code == "upload_media_type_mismatch"


def test_detects_supported_extensions_deterministically_without_os_mime_database(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: minimal images without /etc/mime.types must still classify Office/Markdown."""

    def forbidden_guess(*_args: object, **_kwargs: object) -> tuple[str | None, str | None]:
        raise AssertionError("archive classification must not depend on OS mimetypes database")

    monkeypatch.setattr(mimetypes, "guess_type", forbidden_guess)

    payload = _archive(
        [
            ("a.md", b"# Title\n"),
            ("b.markdown", b"# Alt\n"),
            ("c.txt", b"plain"),
            ("d.csv", b"col1,col2\n1,2\n"),
            ("e.html", b"<p>hi</p>"),
            ("f.htm", b"<p>hi</p>"),
            ("g.pdf", b"%PDF-1.7\nbody"),
            ("h.docx", docx_fixture()),
            ("i.pptx", pptx_fixture()),
            ("j.xlsx", xlsx_fixture()),
            ("k.unknown", b"binary"),
        ]
    )
    plans = inspect_archive(BytesIO(payload))

    assert [
        (plan.normalized_path, plan.media.media_type if plan.media else None, plan.error_code)
        for plan in plans
    ] == [
        ("a.md", SupportedMediaType.MARKDOWN.value, None),
        ("b.markdown", SupportedMediaType.MARKDOWN.value, None),
        ("c.txt", SupportedMediaType.TEXT.value, None),
        ("d.csv", SupportedMediaType.CSV.value, None),
        ("e.html", SupportedMediaType.HTML.value, None),
        ("f.htm", SupportedMediaType.HTML.value, None),
        ("g.pdf", SupportedMediaType.PDF.value, None),
        ("h.docx", SupportedMediaType.DOCX.value, None),
        ("i.pptx", SupportedMediaType.PPTX.value, None),
        ("j.xlsx", SupportedMediaType.XLSX.value, None),
        ("k.unknown", None, "unsupported_media_type"),
    ]


def test_skips_zero_byte_entries_without_failing_valid_archive() -> None:
    """Break caught: 0-byte files must neither fail the archive nor emit size_bytes=0 items."""
    payload = _archive(
        [
            ("docs/guide.md", b"# Guide\n"),
            ("README.md", b""),
            (".gitkeep", b""),
            ("docs/empty.bin", b""),
        ]
    )

    plans = inspect_archive(BytesIO(payload))

    assert [(plan.normalized_path, plan.media.media_type if plan.media else None) for plan in plans] == [
        ("docs/guide.md", SupportedMediaType.MARKDOWN.value),
    ]
    assert inspect_archive(BytesIO(_archive([("README.md", b""), (".gitkeep", b"")]))) == []


def test_zero_byte_entries_still_enforce_security_and_integrity_checks() -> None:
    """Break caught: skipping 0-byte items must not bypass nested/limit/duplicate/CRC checks."""
    with pytest.raises(WorkerFailure) as nested:
        inspect_archive(BytesIO(_archive([("nested.zip", b"")])))
    assert nested.value.code == "archive_nested"

    with pytest.raises(WorkerFailure) as duplicate:
        inspect_archive(BytesIO(_archive([("README.md", b""), ("readme.md", b"text")])))
    assert duplicate.value.code == "archive_duplicate_path"

    with pytest.raises(WorkerFailure) as limit:
        inspect_archive(BytesIO(_archive([(f"empty-{index}.txt", b"") for index in range(201)])))
    assert limit.value.code == "archive_limit_exceeded"

    lying = _patch_declared_size(_archive([("lying.txt", b"non-empty")]), 0)
    with pytest.raises(WorkerFailure) as malformed:
        inspect_archive(BytesIO(lying))
    assert malformed.value.code == "parser_failed"
    assert malformed.value.retryable is False


def test_rejects_excessive_raw_directory_entries_above_cap() -> None:
    """Break caught: directory-entry floods must not bypass total archive entry bounds."""
    entries = [(f"dirs/{index}/", b"") for index in range(ARCHIVE_MAX_RAW_ENTRIES + 1)]

    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(_archive(entries)))

    assert raised.value.code == "archive_limit_exceeded"
    assert raised.value.retryable is False


@pytest.mark.parametrize(
    ("create_system", "external_attr"),
    [
        pytest.param(19, 0o120777 << 16, id="macos-symlink"),
        pytest.param(0, 0o120777 << 16, id="unix-mode-non-unix-system"),
        pytest.param(0, 0x0400, id="windows-reparse-point"),
        pytest.param(10, 0x0410, id="windows-ntfs-directory-junction"),
    ],
)
def test_rejects_hardened_symlink_and_reparse_point_entries(
    create_system: int,
    external_attr: int,
) -> None:
    """Break caught: macOS symlinks, cross-system symlink modes, and NTFS reparse points must fail."""
    link = ZipInfo("link.txt")
    link.create_system = create_system
    link.external_attr = external_attr

    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(_archive([(link, b"target.txt")])))

    assert raised.value.code == "archive_path_unsafe"


def test_unsupported_entries_verify_without_allocating_entry_spools(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: skipped unsupported entries must stream-verify without spooling bytes."""
    spool_count = 0

    def counting_spool(*args: object, **kwargs: object) -> object:
        nonlocal spool_count
        spool_count += 1
        return RealSpooledTemporaryFile(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(archive_module, "SpooledTemporaryFile", counting_spool)

    payload = _archive(
        [
            ("tools/app.exe", b"MZ" + b"\x01" * 16_384),
            ("blobs/raw.bin", b"binary payload"),
        ]
    )
    plans = inspect_archive(BytesIO(payload))

    assert [(plan.normalized_path, plan.media, plan.error_code) for plan in plans] == [
        ("tools/app.exe", None, "unsupported_media_type"),
        ("blobs/raw.bin", None, "unsupported_media_type"),
    ]
    # Only the outer archive copy allocates a spool; unsupported entries retain zero bytes.
    assert spool_count == 1

    corrupt = _patch_crc(_archive([("blobs/raw.bin", b"binary payload")]), 0)
    with pytest.raises(WorkerFailure) as raised:
        inspect_archive(BytesIO(corrupt))
    assert (raised.value.code, raised.value.retryable) == ("parser_failed", False)
