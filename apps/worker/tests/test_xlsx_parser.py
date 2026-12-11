from datetime import date, datetime, time
from io import BytesIO
from typing import BinaryIO
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from cairn_worker.errors import WorkerFailure
from cairn_worker.parsers import BlockKind
from cairn_worker.parsers.xlsx import XlsxParser
from openpyxl import Workbook

from apps.worker.tests.fixture_factory import empty_xlsx_fixture


def _save(workbook: Workbook) -> bytes:
    output = BytesIO()
    workbook.save(output)
    workbook.close()
    return output.getvalue()


def _structured_xlsx() -> bytes:
    workbook = Workbook()
    first = workbook.active
    assert first is not None
    first.title = "数据"
    first["A1"] = "name"
    first["C1"] = "value"
    first["B2"] = "formula label"
    first["D2"] = "=1+1"
    first["B4"] = True
    first["D4"] = 12.5
    first["A5"] = date(2026, 8, 13)
    first["B5"] = datetime.combine(date(2026, 8, 13), time(12, 34, 56))
    first["C5"] = time(12, 34, 56)
    first["D5"] = "#DIV/0!"
    first["D5"].data_type = "e"
    second = workbook.create_sheet("English")
    second["B3"] = "tail"
    return _save(workbook)


def _append_member(package: bytes, name: str, content: bytes) -> bytes:
    output = BytesIO()
    with ZipFile(BytesIO(package), "r") as source, ZipFile(
        output, "w", compression=ZIP_DEFLATED
    ) as target:
        for member in source.infolist():
            target.writestr(member, source.read(member))
        target.writestr(name, content)
    return output.getvalue()


def _understate_first_worksheet_dimension(package: bytes) -> bytes:
    output = BytesIO()
    with ZipFile(BytesIO(package), "r") as source, ZipFile(
        output, "w", compression=ZIP_DEFLATED
    ) as target:
        for member in source.infolist():
            data = source.read(member)
            if member.filename == "xl/worksheets/sheet1.xml":
                start = data.index(b"<dimension")
                end = data.index(b"/>", start) + 2
                data = data[:start] + b'<dimension ref="A1:A1"/>' + data[end:]
            target.writestr(member, data)
    return output.getvalue()


def _repeated_shared_string_xlsx(repetitions: int) -> bytes:
    workbook = Workbook()
    worksheet = workbook.active
    assert worksheet is not None
    for row in range(1, repetitions + 1):
        worksheet.cell(row=row, column=1, value="repeat")
    package = _save(workbook)
    output = BytesIO()
    with ZipFile(BytesIO(package), "r") as source, ZipFile(
        output, "w", compression=ZIP_DEFLATED
    ) as target:
        for member in source.infolist():
            data = source.read(member)
            if member.filename == "xl/worksheets/sheet1.xml":
                data = data.replace(
                    b't="inlineStr"><is><t>repeat</t></is>', b't="s"><v>0</v>'
                )
            elif member.filename == "[Content_Types].xml":
                data = data.replace(
                    b"</Types>",
                    b'<Override PartName="/xl/sharedStrings.xml" '
                    b'ContentType="application/vnd.openxmlformats-officedocument.'
                    b'spreadsheetml.sharedStrings+xml"/></Types>',
                )
            target.writestr(member, data)
        target.writestr(
            "xl/sharedStrings.xml",
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            b'count="1" uniqueCount="1"><si><t>repeat</t></si></sst>',
        )
    return output.getvalue()


def _wide_repeated_shared_string_xlsx(repetitions: int) -> bytes:
    workbook = Workbook()
    worksheet = workbook.active
    assert worksheet is not None
    for column in range(1, repetitions + 1):
        worksheet.cell(row=1, column=column, value="repeat")
    package = _save(workbook)
    output = BytesIO()
    with ZipFile(BytesIO(package), "r") as source, ZipFile(
        output, "w", compression=ZIP_DEFLATED
    ) as target:
        for member in source.infolist():
            data = source.read(member)
            if member.filename == "xl/worksheets/sheet1.xml":
                data = data.replace(
                    b't="inlineStr"><is><t>repeat</t></is>', b't="s"><v>0</v>'
                )
            elif member.filename == "[Content_Types].xml":
                data = data.replace(
                    b"</Types>",
                    b'<Override PartName="/xl/sharedStrings.xml" '
                    b'ContentType="application/vnd.openxmlformats-officedocument.'
                    b'spreadsheetml.sharedStrings+xml"/></Types>',
                )
            target.writestr(member, data)
        target.writestr(
            "xl/sharedStrings.xml",
            b'<?xml version="1.0" encoding="UTF-8"?>'
            b'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            b'count="1" uniqueCount="1"><si><t>repeat</t></si></sst>',
        )
    return output.getvalue()


def test_xlsx_parser_emits_displayed_scalars_sparse_ranges_and_workbook_order() -> None:
    """Break caught: sparse row/column bounds and displayed scalar formatting must stay exact."""
    blocks = XlsxParser().parse(BytesIO(_structured_xlsx()))

    assert [block.kind for block in blocks] == [BlockKind.SHEET_ROWS, BlockKind.SHEET_ROWS]
    assert [block.text for block in blocks] == [
        (
            "name\t\tvalue\t\n\tformula label\t\t\n\tTRUE\t\t12.5\n"
            "2026-08-13T00:00:00\t2026-08-13T12:34:56\t12:34:56\t#DIV/0!"
        ),
        "tail",
    ]
    assert [block.locator.model_dump(by_alias=True) for block in blocks] == [
        {"type": "xlsx", "sheet": "数据", "cellRange": "A1:D5"},
        {"type": "xlsx", "sheet": "English", "cellRange": "B3:B3"},
    ]
    assert "=1+1" not in blocks[0].text


def test_xlsx_parser_groups_at_most_fifty_nonempty_source_rows() -> None:
    """Break caught: a sheet must not collapse unbounded source rows into one parser block."""
    workbook = Workbook()
    worksheet = workbook.active
    assert worksheet is not None
    worksheet.title = "Rows"
    for row in range(1, 52):
        worksheet.cell(row=row, column=1, value=f"row-{row}")

    blocks = XlsxParser().parse(BytesIO(_save(workbook)))

    assert [len(block.text.splitlines()) for block in blocks] == [50, 1]
    assert [block.locator.model_dump(by_alias=True)["cellRange"] for block in blocks] == [
        "A1:A50",
        "A51:A51",
    ]


def test_xlsx_parser_uses_safe_load_options_and_closes_on_success(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: formulas/links must stay inert and read-only workbooks must be closed."""
    from cairn_worker.parsers import xlsx as xlsx_parser

    real_load_workbook = xlsx_parser.load_workbook  # pyright: ignore[reportPrivateImportUsage]
    observed_kwargs: dict[str, bool] = {}
    close_count = [0]

    def tracking_load_workbook(
        filename: BinaryIO,
        *,
        read_only: bool = False,
        data_only: bool = False,
        keep_links: bool = True,
    ) -> Workbook:
        observed_kwargs.update(
            read_only=read_only,
            data_only=data_only,
            keep_links=keep_links,
        )
        workbook = real_load_workbook(
            filename,
            read_only=read_only,
            data_only=data_only,
            keep_links=keep_links,
        )
        original_close = workbook.close

        def tracking_close() -> None:
            close_count[0] += 1
            original_close()

        workbook.close = tracking_close
        return workbook

    monkeypatch.setattr(xlsx_parser, "load_workbook", tracking_load_workbook)
    XlsxParser().parse(BytesIO(_structured_xlsx()))

    assert observed_kwargs == {
        "read_only": True,
        "data_only": True,
        "keep_links": False,
    }
    assert close_count[0] == 1


def test_xlsx_parser_closes_an_open_workbook_when_row_iteration_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: parser/library exceptions after open must still release the package handle."""
    from cairn_worker.parsers import xlsx as xlsx_parser

    real_load_workbook = xlsx_parser.load_workbook  # pyright: ignore[reportPrivateImportUsage]
    close_count = [0]

    def failing_load_workbook(
        filename: BinaryIO,
        *,
        read_only: bool = False,
        data_only: bool = False,
        keep_links: bool = True,
    ) -> Workbook:
        workbook = real_load_workbook(
            filename,
            read_only=read_only,
            data_only=data_only,
            keep_links=keep_links,
        )
        original_close = workbook.close

        def tracking_close() -> None:
            close_count[0] += 1
            original_close()

        workbook.close = tracking_close

        def fail_rows(*args: object, **kwargs: object) -> object:
            del args, kwargs
            raise RuntimeError("private worksheet failure")

        active = workbook.active
        assert active is not None
        active.iter_rows = fail_rows  # pyright: ignore[reportAttributeAccessIssue]
        return workbook

    monkeypatch.setattr(xlsx_parser, "load_workbook", failing_load_workbook)
    with pytest.raises(WorkerFailure) as caught:
        XlsxParser().parse(BytesIO(_structured_xlsx()))

    assert caught.value.code == "parser_failed"
    assert caught.value.safe_detail == "worker handler or parser failed"
    assert close_count[0] == 1


def test_xlsx_parser_rejects_malicious_dimensions_before_long_iteration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: a tiny sparse package must not induce the full Excel grid as work."""
    from openpyxl.worksheet._read_only import (  # pyright: ignore[reportPrivateUsage]
        ReadOnlyWorksheet,
    )

    workbook = Workbook()
    active = workbook.active
    assert active is not None
    active["XFD1048576"] = "private distant cell"
    observed = {"iterated": False}

    def unexpected_iteration(*args: object, **kwargs: object) -> object:
        del args, kwargs
        observed["iterated"] = True
        raise AssertionError("malicious worksheet dimensions reached cell iteration")

    monkeypatch.setattr(ReadOnlyWorksheet, "iter_rows", unexpected_iteration)

    with pytest.raises(WorkerFailure) as caught:
        XlsxParser().parse(BytesIO(_save(workbook)))

    assert caught.value.code == "parser_failed"
    assert caught.value.retryable is False
    assert observed["iterated"] is False


@pytest.mark.parametrize(
    "content",
    [
        b"not a workbook",
        _append_member(empty_xlsx_fixture(), "xl/vbaProject.bin", b"private macro"),
    ],
    ids=("malformed", "macro"),
)
def test_xlsx_parser_rejects_malformed_or_macro_bearing_packages(content: bytes) -> None:
    """Break caught: malformed and executable spreadsheet content must fail safely."""
    with pytest.raises(WorkerFailure) as caught:
        XlsxParser().parse(BytesIO(content))

    assert caught.value.code == "parser_failed"
    assert caught.value.retryable is False
    assert caught.value.safe_detail == "worker handler or parser failed"


def test_xlsx_parser_rejects_an_empty_workbook() -> None:
    """Break caught: a valid workbook with only blank cells must not index an empty fact."""
    with pytest.raises(WorkerFailure) as caught:
        XlsxParser().parse(BytesIO(empty_xlsx_fixture()))
    assert caught.value.code == "no_extractable_text"


def test_xlsx_parser_never_silently_drops_cells_outside_understated_dimensions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from cairn_worker.parsers import xlsx as xlsx_parser

    workbook = Workbook()
    worksheet = workbook.active
    assert worksheet is not None
    worksheet["B3"] = "outside"
    content = _understate_first_worksheet_dimension(_save(workbook))
    close_count = [0]
    real_load = xlsx_parser.load_workbook  # pyright: ignore[reportPrivateImportUsage]

    def tracking_load(
        filename: BinaryIO,
        *,
        read_only: bool = False,
        data_only: bool = False,
        keep_links: bool = True,
    ) -> object:
        opened = real_load(
            filename,
            read_only=read_only,
            data_only=data_only,
            keep_links=keep_links,
        )
        original_close = opened.close

        def close() -> None:
            close_count[0] += 1
            original_close()

        opened.close = close
        return opened

    monkeypatch.setattr(xlsx_parser, "load_workbook", tracking_load)
    try:
        blocks = XlsxParser().parse(BytesIO(content))
    except WorkerFailure as failure:
        assert failure.code == "parser_failed"
    else:
        assert [block.text for block in blocks] == ["\toutside"]
        assert blocks[0].locator.model_dump(by_alias=True)["cellRange"] == "A1:B3"
    assert close_count == [1]


def test_xlsx_parser_rejects_repeated_shared_string_output_before_join(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from cairn_worker.parsers import xlsx as xlsx_parser

    joined = [False]

    def unexpected_block(*args: object, **kwargs: object) -> object:
        del args, kwargs
        joined[0] = True
        raise AssertionError("oversized repeated output reached block join")

    monkeypatch.setattr(xlsx_parser, "XLSX_MAX_OUTPUT_BYTES", 20)
    monkeypatch.setattr(xlsx_parser, "_sheet_block", unexpected_block)
    with pytest.raises(WorkerFailure) as caught:
        XlsxParser().parse(BytesIO(_repeated_shared_string_xlsx(19)))
    assert caught.value.code == "parser_failed"
    assert joined[0] is False


def test_xlsx_parser_stops_wide_shared_row_at_first_excess_cell_and_caches_encoding(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: a wide row must not be fully visited or repeatedly UTF-8 encoded."""
    from cairn_worker.parsers import xlsx as xlsx_parser

    visits = [0]
    encodes = [0]
    real_displayed = xlsx_parser._displayed_scalar  # pyright: ignore[reportPrivateUsage]

    def tracking_displayed(value: object) -> str | None:
        visits[0] += 1
        return real_displayed(value)

    def tracking_length(value: str, cache: dict[str, int]) -> int:
        if value not in cache:
            encodes[0] += 1
            cache[value] = len(value.encode("utf-8"))
        return cache[value]

    monkeypatch.setattr(xlsx_parser, "XLSX_MAX_OUTPUT_BYTES", 1)
    monkeypatch.setattr(xlsx_parser, "_displayed_scalar", tracking_displayed)
    monkeypatch.setattr(xlsx_parser, "_utf8_byte_length", tracking_length, raising=False)
    with pytest.raises(WorkerFailure) as caught:
        XlsxParser().parse(BytesIO(_wide_repeated_shared_string_xlsx(4_096)))
    assert caught.value.code == "parser_failed"
    assert visits == [1]
    assert encodes == [1]


def test_xlsx_parser_encodes_a_repeated_shared_value_only_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from cairn_worker.parsers import xlsx as xlsx_parser

    encodes = [0]

    def tracking_length(value: str, cache: dict[str, int]) -> int:
        if value not in cache:
            encodes[0] += 1
            cache[value] = len(value.encode("utf-8"))
        return cache[value]

    monkeypatch.setattr(xlsx_parser, "_utf8_byte_length", tracking_length)
    blocks = XlsxParser().parse(BytesIO(_wide_repeated_shared_string_xlsx(20)))

    assert len(blocks[0].text.encode("utf-8")) == 139
    assert encodes == [1]


@pytest.mark.parametrize("value", ["x\n", "\nx", "\nx\n"])
def test_xlsx_parser_budgets_the_final_outer_newline_normalized_cell_text(
    monkeypatch: pytest.MonkeyPatch,
    value: str,
) -> None:
    """Break caught: outer newlines removed from final text must not consume byte budget."""
    from cairn_worker.parsers import xlsx as xlsx_parser

    workbook = Workbook()
    worksheet = workbook.active
    assert worksheet is not None
    worksheet["A1"] = value
    monkeypatch.setattr(xlsx_parser, "XLSX_MAX_OUTPUT_BYTES", 1)

    blocks = XlsxParser().parse(BytesIO(_save(workbook)))

    assert [block.text for block in blocks] == ["x"]


@pytest.mark.parametrize(("limit", "should_pass"), [(4, True), (3, False)])
def test_xlsx_parser_preserves_and_budgets_newlines_that_become_internal(
    monkeypatch: pytest.MonkeyPatch,
    limit: int,
    should_pass: bool,
) -> None:
    from cairn_worker.parsers import xlsx as xlsx_parser

    workbook = Workbook()
    worksheet = workbook.active
    assert worksheet is not None
    worksheet["A1"] = "x\n"
    worksheet["A2"] = "y"
    monkeypatch.setattr(xlsx_parser, "XLSX_MAX_OUTPUT_BYTES", limit)

    if should_pass:
        blocks = XlsxParser().parse(BytesIO(_save(workbook)))
        assert [block.text for block in blocks] == ["x\n\ny"]
    else:
        with pytest.raises(WorkerFailure) as caught:
            XlsxParser().parse(BytesIO(_save(workbook)))
        assert caught.value.code == "parser_failed"


@pytest.mark.parametrize(("limit", "should_pass"), [(4_097, True), (4_096, False)])
def test_xlsx_parser_counts_sparse_generated_tabs_at_exact_utf8_byte_boundary(
    monkeypatch: pytest.MonkeyPatch,
    limit: int,
    should_pass: bool,
) -> None:
    from cairn_worker.parsers import xlsx as xlsx_parser

    workbook = Workbook()
    worksheet = workbook.active
    assert worksheet is not None
    worksheet["A1"] = "a"
    worksheet["FAN1"] = "b"
    monkeypatch.setattr(xlsx_parser, "XLSX_MAX_OUTPUT_BYTES", limit, raising=False)
    if should_pass:
        blocks = XlsxParser().parse(BytesIO(_save(workbook)))
        assert len(blocks[0].text.encode("utf-8")) == 4_097
        assert blocks[0].locator.model_dump(by_alias=True)["cellRange"] == "A1:FAN1"
    else:
        joined = [False]

        def unexpected_block(*args: object, **kwargs: object) -> object:
            del args, kwargs
            joined[0] = True
            raise AssertionError("sparse excess reached TSV join")

        monkeypatch.setattr(xlsx_parser, "_sheet_block", unexpected_block)
        with pytest.raises(WorkerFailure) as caught:
            XlsxParser().parse(BytesIO(_save(workbook)))
        assert caught.value.code == "parser_failed"
        assert joined[0] is False


@pytest.mark.parametrize(("limit", "should_pass"), [(10, True), (9, False)])
def test_xlsx_parser_counts_four_byte_unicode_and_newlines_across_sheets(
    monkeypatch: pytest.MonkeyPatch,
    limit: int,
    should_pass: bool,
) -> None:
    from cairn_worker.parsers import xlsx as xlsx_parser

    workbook = Workbook()
    first = workbook.active
    assert first is not None
    first["A1"] = "😀"
    first["A2"] = "x"
    second = workbook.create_sheet("Second")
    second["A1"] = "😀"
    monkeypatch.setattr(xlsx_parser, "XLSX_MAX_OUTPUT_BYTES", limit, raising=False)
    if should_pass:
        blocks = XlsxParser().parse(BytesIO(_save(workbook)))
        assert [block.text for block in blocks] == ["😀\nx", "😀"]
        assert sum(len(block.text.encode("utf-8")) for block in blocks) == 10
    else:
        joined_calls = [0]
        original = xlsx_parser._sheet_block  # pyright: ignore[reportPrivateUsage]

        def tracking(*args: object, **kwargs: object) -> object:
            joined_calls[0] += 1
            return original(*args, **kwargs)  # pyright: ignore[reportArgumentType]

        monkeypatch.setattr(xlsx_parser, "_sheet_block", tracking)
        with pytest.raises(WorkerFailure) as caught:
            XlsxParser().parse(BytesIO(_save(workbook)))
        assert caught.value.code == "parser_failed"
        assert joined_calls == [1]


def _relocate_first_worksheet(
    package: bytes,
    *,
    target_member: str,
    rel_target: str,
    sheet_content: bytes | None = None,
    content_type: str | None = (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"
    ),
    sheet_first: bool = False,
) -> bytes:
    entries: list[tuple[str, bytes]] = []
    with ZipFile(BytesIO(package), "r") as source:
        for member in source.infolist():
            data = source.read(member)
            if member.filename == "xl/worksheets/sheet1.xml":
                entries.append((target_member, data if sheet_content is None else sheet_content))
            elif member.filename == "xl/_rels/workbook.xml.rels":
                data = data.replace(b'Target="worksheets/sheet1.xml"', f'Target="{rel_target}"'.encode())
                data = data.replace(
                    b'Target="/xl/worksheets/sheet1.xml"',
                    f'Target="{rel_target}"'.encode(),
                )
                entries.append((member.filename, data))
            elif member.filename == "[Content_Types].xml":
                data = data.replace(
                    b'PartName="/xl/worksheets/sheet1.xml"',
                    f'PartName="/{target_member}"'.encode(),
                )
                if content_type is not None:
                    data = data.replace(
                        b"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
                        content_type.encode(),
                    )
                entries.append((member.filename, data))
            else:
                entries.append((member.filename, data))
    if sheet_first:
        entries.sort(key=lambda item: 0 if item[0] == target_member else 1)
    output = BytesIO()
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as target:
        for name, data in entries:
            target.writestr(name, data)
    return output.getvalue()


@pytest.mark.parametrize(
    "content_type",
    [
        "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
        "application/octet-stream",
    ],
    ids=("xml-content-type", "octet-stream-content-type"),
)
def test_xlsx_parser_rejects_doctype_and_entity_in_non_xml_worksheet_part(
    monkeypatch: pytest.MonkeyPatch,
    content_type: str,
) -> None:
    """Break caught: renamed XML parts must not bypass OPC DOCTYPE/ENTITY preflight."""
    from cairn_worker.parsers import xlsx as xlsx_parser

    base = _structured_xlsx()
    with ZipFile(BytesIO(base), "r") as source:
        sheet_xml = source.read("xl/worksheets/sheet1.xml")
    hostile = sheet_xml.replace(
        b"<worksheet",
        b'<!DOCTYPE worksheet [<!ENTITY xxe SYSTEM "file:///private">]><worksheet',
        1,
    )
    crafted = _relocate_first_worksheet(
        base,
        target_member="xl/sheet1.dat",
        rel_target="sheet1.dat",
        sheet_content=hostile,
        content_type=content_type,
        sheet_first=True,
    )
    loaded = [False]

    def unexpected_load(*args: object, **kwargs: object) -> object:
        del args, kwargs
        loaded[0] = True
        raise AssertionError("hostile renamed worksheet reached openpyxl")

    monkeypatch.setattr(xlsx_parser, "load_workbook", unexpected_load)
    with pytest.raises(WorkerFailure) as caught:
        XlsxParser().parse(BytesIO(crafted))
    assert caught.value.code == "parser_failed"
    assert caught.value.retryable is False
    assert loaded == [False]


@pytest.mark.parametrize(
    ("target_member", "rel_target"),
    [
        ("xl/sheet1.dat", "sheet1.dat"),
        ("xl/sheet1.xml", "/xl/sheet1.xml"),
    ],
    ids=("dat-relative", "xml-relocated"),
)
def test_xlsx_parser_preflights_extreme_coordinates_in_relocated_worksheet(
    monkeypatch: pytest.MonkeyPatch,
    target_member: str,
    rel_target: str,
) -> None:
    """Break caught: relocated/renamed worksheets must not bypass coordinate preflight."""
    from cairn_worker.parsers import xlsx as xlsx_parser

    workbook = Workbook()
    active = workbook.active
    assert active is not None
    active["XFD1048576"] = "extreme"
    base = _understate_first_worksheet_dimension(_save(workbook))
    crafted = _relocate_first_worksheet(
        base,
        target_member=target_member,
        rel_target=rel_target,
        content_type="application/octet-stream",
    )
    loaded = [False]

    def unexpected_load(*args: object, **kwargs: object) -> object:
        del args, kwargs
        loaded[0] = True
        raise AssertionError("extreme coordinates in relocated worksheet reached openpyxl")

    monkeypatch.setattr(xlsx_parser, "load_workbook", unexpected_load)
    with pytest.raises(WorkerFailure) as caught:
        XlsxParser().parse(BytesIO(crafted))
    assert caught.value.code == "parser_failed"
    assert caught.value.retryable is False
    assert loaded == [False]


def test_xlsx_parser_still_parses_safe_renamed_worksheet_part() -> None:
    """Break caught: safe non-.xml worksheet parts should remain parseable after preflight."""
    workbook = Workbook()
    active = workbook.active
    assert active is not None
    active.title = "Renamed"
    active["A1"] = "hello"
    crafted = _relocate_first_worksheet(
        _save(workbook),
        target_member="xl/sheet1.dat",
        rel_target="sheet1.dat",
    )

    blocks = XlsxParser().parse(BytesIO(crafted))

    assert [block.text for block in blocks] == ["hello"]


def test_xlsx_parser_skips_hidden_and_very_hidden_worksheets() -> None:
    """Break caught: hidden and veryHidden sheets must not leak into searchable chunks."""
    workbook = Workbook()
    visible = workbook.active
    assert visible is not None
    visible.title = "Visible"
    visible["A1"] = "public value"
    hidden = workbook.create_sheet("Hidden")
    hidden.sheet_state = "hidden"
    hidden["A1"] = "hidden secret"
    very_hidden = workbook.create_sheet("VeryHidden")
    very_hidden.sheet_state = "veryHidden"
    very_hidden["A1"] = "very hidden secret"

    blocks = XlsxParser().parse(BytesIO(_save(workbook)))

    assert [block.text for block in blocks] == ["public value"]
    assert [block.locator.model_dump(by_alias=True)["sheet"] for block in blocks] == ["Visible"]

    blank_visible_only_hidden_text = Workbook()
    blank_visible = blank_visible_only_hidden_text.active
    assert blank_visible is not None
    blank_visible.title = "BlankVisible"
    hidden_only = blank_visible_only_hidden_text.create_sheet("SecretOnly")
    hidden_only.sheet_state = "hidden"
    hidden_only["A1"] = "hidden only"
    very_hidden_only = blank_visible_only_hidden_text.create_sheet("VerySecretOnly")
    very_hidden_only.sheet_state = "veryHidden"
    very_hidden_only["A1"] = "very hidden only"
    with pytest.raises(WorkerFailure) as caught:
        XlsxParser().parse(BytesIO(_save(blank_visible_only_hidden_text)))
    assert caught.value.code == "no_extractable_text"
