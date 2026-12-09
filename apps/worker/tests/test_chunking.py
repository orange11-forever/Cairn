import random
from io import BytesIO
from typing import cast

import cairn_worker.chunking as chunking_module
import pytest
from cairn_api.knowledge.schemas import PdfLocator, TextLocator
from cairn_worker.chunking import (
    ChunkDraft,
    ChunkingConfig,
    build_chunks,
    normalize_chunk_text,
)
from cairn_worker.errors import WorkerFailure
from cairn_worker.parsers import BlockKind, ParsedBlock, ParserRegistry


def test_chunking_config_reads_the_active_profile_contract() -> None:
    """Break caught: valid active-profile limits must reach the chunking boundary."""
    config = ChunkingConfig.from_profile(
        {"maxCodepoints": 1800, "overlapCodepoints": 180}
    )

    assert config == ChunkingConfig(max_codepoints=1800, overlap_codepoints=180)


@pytest.mark.parametrize(
    "profile",
    [
        {"overlapCodepoints": 180},
        {"maxCodepoints": 1800},
        {"maxCodepoints": "1800", "overlapCodepoints": 180},
        {"maxCodepoints": 1800, "overlapCodepoints": "180"},
        {"maxCodepoints": 1800.0, "overlapCodepoints": 180},
        {"maxCodepoints": 1800, "overlapCodepoints": 180.0},
        {"maxCodepoints": True, "overlapCodepoints": 0},
        {"maxCodepoints": 1800, "overlapCodepoints": False},
        {"maxCodepoints": 0, "overlapCodepoints": 0},
        {"maxCodepoints": -1, "overlapCodepoints": 0},
        {"maxCodepoints": 1800, "overlapCodepoints": -1},
        {"maxCodepoints": 1800, "overlapCodepoints": 1800},
        {"maxCodepoints": 1800, "overlapCodepoints": 1801},
    ],
    ids=(
        "missing-maximum",
        "missing-overlap",
        "string-maximum",
        "string-overlap",
        "float-maximum",
        "float-overlap",
        "boolean-maximum",
        "boolean-overlap",
        "zero-maximum",
        "negative-maximum",
        "negative-overlap",
        "equal-overlap",
        "greater-overlap",
    ),
)
def test_chunking_config_rejects_invalid_profiles_without_echoing_values(
    profile: dict[str, object],
) -> None:
    """Break caught: malformed profile values must not control limits or leak."""
    with pytest.raises(ValueError) as caught:
        ChunkingConfig.from_profile(profile)

    assert caught.value.args == ("invalid chunking profile",)
    assert not any(str(value) in str(caught.value) for value in profile.values())


@pytest.mark.parametrize(
    "config",
    [
        ChunkingConfig(max_codepoints=0, overlap_codepoints=0),
        ChunkingConfig(max_codepoints=10, overlap_codepoints=-1),
        ChunkingConfig(max_codepoints=10, overlap_codepoints=10),
        ChunkingConfig(max_codepoints=cast(int, True), overlap_codepoints=0),
        ChunkingConfig(max_codepoints=10, overlap_codepoints=cast(int, False)),
        ChunkingConfig(max_codepoints=cast(int, "10"), overlap_codepoints=0),
        ChunkingConfig(max_codepoints=10, overlap_codepoints=cast(int, 1.0)),
    ],
    ids=(
        "zero-maximum",
        "negative-overlap",
        "equal-overlap",
        "boolean-maximum",
        "boolean-overlap",
        "string-maximum",
        "float-overlap",
    ),
)
def test_build_chunks_rejects_invalid_caller_supplied_config(
    config: ChunkingConfig,
) -> None:
    """Break caught: bypassing profile parsing must not bypass chunking invariants."""
    with pytest.raises(ValueError) as caught:
        build_chunks([], config)

    assert caught.value.args == ("invalid chunking profile",)


def test_small_blocks_remain_separate_and_preserve_parser_truth() -> None:
    """Break caught: chunking must not merge structural blocks or replace citations."""
    first_locator = TextLocator(
        type="text", headingPath=["First"], lineStart=1, lineEnd=2
    )
    second_locator = TextLocator(
        type="text", headingPath=["Second"], lineStart=3, lineEnd=3
    )
    blocks = [
        ParsedBlock(
            kind=BlockKind.HEADING,
            text="First heading",
            locator=first_locator,
        ),
        ParsedBlock(
            kind=BlockKind.PARAGRAPH,
            text="Second paragraph",
            locator=second_locator,
        ),
    ]

    chunks = build_chunks(
        blocks, ChunkingConfig(max_codepoints=100, overlap_codepoints=10)
    )

    assert chunks == [
        ChunkDraft(
            ordinal=0,
            kind=BlockKind.HEADING,
            text="First heading",
            normalized_text="first heading",
            locator=first_locator,
        ),
        ChunkDraft(
            ordinal=1,
            kind=BlockKind.PARAGRAPH,
            text="Second paragraph",
            normalized_text="second paragraph",
            locator=second_locator,
        ),
    ]
    assert chunks[0].locator is first_locator
    assert chunks[1].locator is second_locator


def test_chunk_normalization_is_search_friendly_without_rewriting_display_text() -> None:
    """Break caught: normalization must not overwrite human-readable source text."""
    source_text = "  ＡＢＣ\tStraße\n中文  "
    locator = TextLocator(type="text", headingPath=[], lineStart=1, lineEnd=2)

    chunks = build_chunks(
        [ParsedBlock(kind=BlockKind.TEXT, text=source_text, locator=locator)],
        ChunkingConfig(max_codepoints=100, overlap_codepoints=10),
    )

    assert normalize_chunk_text(source_text) == "abc strasse 中文"
    assert chunks[0].text == source_text
    assert chunks[0].normalized_text == "abc strasse 中文"


def test_oversized_block_prefers_the_rightmost_newline_boundary() -> None:
    """Break caught: a later newline must preserve the largest bounded structure."""
    locator = TextLocator(type="text", headingPath=[], lineStart=1, lineEnd=2)
    block = ParsedBlock(
        kind=BlockKind.PARAGRAPH,
        text="alpha\nbeta\ngamma delta",
        locator=locator,
    )

    chunks = build_chunks(
        [block], ChunkingConfig(max_codepoints=16, overlap_codepoints=2)
    )

    assert [chunk.text for chunk in chunks] == [
        "alpha\nbeta",
        "ta\ngamma delta",
    ]


def test_oversized_block_uses_rightmost_whitespace_then_hard_boundary() -> None:
    """Break caught: splitting must prefer words but bound unspaced CJK input."""
    ascii_locator = TextLocator(
        type="text", headingPath=["ASCII"], lineStart=1, lineEnd=1
    )
    cjk_locator = TextLocator(
        type="text", headingPath=["CJK"], lineStart=2, lineEnd=2
    )

    ascii_chunks = build_chunks(
        [
            ParsedBlock(
                kind=BlockKind.TEXT,
                text="one two three",
                locator=ascii_locator,
            )
        ],
        ChunkingConfig(max_codepoints=9, overlap_codepoints=2),
    )
    cjk_chunks = build_chunks(
        [
            ParsedBlock(
                kind=BlockKind.TEXT,
                text="甲乙丙丁戊己庚辛",
                locator=cjk_locator,
            )
        ],
        ChunkingConfig(max_codepoints=5, overlap_codepoints=2),
    )

    assert [chunk.text for chunk in ascii_chunks] == ["one two", "wo three"]
    assert [chunk.text for chunk in cjk_chunks] == ["甲乙丙丁戊", "丁戊己庚辛"]


def test_separator_that_cannot_advance_past_overlap_uses_hard_boundary() -> None:
    """Break caught: an early separator must not cause an overlap loop."""
    locator = TextLocator(type="text", headingPath=[], lineStart=1, lineEnd=1)

    chunks = build_chunks(
        [ParsedBlock(kind=BlockKind.CODE, text="a bcdef", locator=locator)],
        ChunkingConfig(max_codepoints=4, overlap_codepoints=3),
    )

    assert [chunk.text for chunk in chunks] == ["a bc", "bcd", "bcde", "cdef"]
    assert all(chunk.text for chunk in chunks)
    assert all(len(chunk.text) <= 4 for chunk in chunks)


def test_overlap_is_bounded_inside_each_source_block_and_preserves_structure() -> None:
    """Break caught: overlap must never borrow text or citation truth across blocks."""
    first_locator = TextLocator(
        type="text", headingPath=["First"], lineStart=1, lineEnd=1
    )
    second_locator = TextLocator(
        type="text", headingPath=["Second"], lineStart=2, lineEnd=2
    )
    blocks = [
        ParsedBlock(
            kind=BlockKind.PARAGRAPH,
            text="甲乙丙丁戊己庚辛",
            locator=first_locator,
        ),
        ParsedBlock(
            kind=BlockKind.CODE,
            text="abcdefgh",
            locator=second_locator,
        ),
    ]
    config = ChunkingConfig(max_codepoints=5, overlap_codepoints=2)

    chunks = build_chunks(blocks, config)

    assert [chunk.text for chunk in chunks] == [
        "甲乙丙丁戊",
        "丁戊己庚辛",
        "abcde",
        "defgh",
    ]
    assert [chunk.kind for chunk in chunks] == [
        BlockKind.PARAGRAPH,
        BlockKind.PARAGRAPH,
        BlockKind.CODE,
        BlockKind.CODE,
    ]
    assert [chunk.locator for chunk in chunks] == [
        first_locator,
        first_locator,
        second_locator,
        second_locator,
    ]
    assert all(chunk.locator is first_locator for chunk in chunks[:2])
    assert all(chunk.locator is second_locator for chunk in chunks[2:])
    assert chunks[0].text[-2:] == chunks[1].text[:2]
    assert chunks[2].text[-2:] == chunks[3].text[:2]


def test_repeated_chunking_is_equal_with_sequential_zero_based_ordinals() -> None:
    """Break caught: equal parser output must not produce unstable index identities."""
    locator = TextLocator(type="text", headingPath=[], lineStart=1, lineEnd=1)
    blocks = [
        ParsedBlock(
            kind=BlockKind.TEXT,
            text="甲乙丙丁戊己庚辛",
            locator=locator,
        )
    ]
    config = ChunkingConfig(max_codepoints=5, overlap_codepoints=2)

    first = build_chunks(blocks, config)
    second = build_chunks(blocks, config)

    assert first == second
    assert [chunk.ordinal for chunk in first] == [0, 1]


def test_chunk_output_limit_allows_exactly_the_configured_number_of_drafts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: the safety limit must remain an inclusive output boundary."""
    monkeypatch.setattr(chunking_module, "MAX_CHUNKS_PER_DOCUMENT", 2)
    locator = TextLocator(type="text", headingPath=[], lineStart=1, lineEnd=1)

    chunks = build_chunks(
        [ParsedBlock(kind=BlockKind.TEXT, text="abcdef", locator=locator)],
        ChunkingConfig(max_codepoints=3, overlap_codepoints=0),
    )

    assert chunks == [
        ChunkDraft(
            ordinal=0,
            kind=BlockKind.TEXT,
            text="abc",
            normalized_text="abc",
            locator=locator,
        ),
        ChunkDraft(
            ordinal=1,
            kind=BlockKind.TEXT,
            text="def",
            normalized_text="def",
            locator=locator,
        ),
    ]


def test_chunk_output_limit_rejects_the_next_draft_with_permanent_bounded_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: a third draft must become a bounded permanent failure."""
    monkeypatch.setattr(chunking_module, "MAX_CHUNKS_PER_DOCUMENT", 2)
    locator = TextLocator(type="text", headingPath=[], lineStart=1, lineEnd=1)
    source_text = "secretx"

    with pytest.raises(WorkerFailure) as caught:
        build_chunks(
            [ParsedBlock(kind=BlockKind.TEXT, text=source_text, locator=locator)],
            ChunkingConfig(max_codepoints=3, overlap_codepoints=0),
        )

    assert caught.value.code == "parser_failed"
    assert caught.value.retryable is False
    assert caught.value.safe_detail == "worker handler or parser failed"
    assert source_text not in caught.value.safe_detail
    assert "3" not in caught.value.safe_detail


def test_high_overlap_skips_a_text_parser_whitespace_tail_within_work_budget(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: empty overlap windows must not amplify trailing whitespace work."""
    source_text = "visible" + " " * 64
    blocks = ParserRegistry().for_media_type("text/plain").parse(
        BytesIO(source_text.encode())
    )
    monkeypatch.setattr(
        chunking_module,
        "MAX_CHUNKING_WORK_CODEPOINTS",
        64,
    )

    chunks = build_chunks(
        blocks,
        ChunkingConfig(max_codepoints=8, overlap_codepoints=7),
    )

    assert blocks[0].text == source_text
    assert [chunk.text for chunk in chunks] == [
        "visible",
        "isible",
        "sible",
        "ible",
        "ble",
        "le",
        "e",
    ]
    assert [chunk.ordinal for chunk in chunks] == list(range(7))
    assert all(chunk.locator is blocks[0].locator for chunk in chunks)


def test_high_overlap_non_whitespace_fails_at_the_work_codepoint_budget(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Break caught: repeated nonblank windows must not amplify output without bound."""
    source_text = "abcdefghijkl"
    locator = TextLocator(type="text", headingPath=[], lineStart=1, lineEnd=1)
    monkeypatch.setattr(
        chunking_module,
        "MAX_CHUNKING_WORK_CODEPOINTS",
        24,
    )

    with pytest.raises(WorkerFailure) as caught:
        build_chunks(
            [ParsedBlock(kind=BlockKind.TEXT, text=source_text, locator=locator)],
            ChunkingConfig(max_codepoints=8, overlap_codepoints=7),
        )

    assert caught.value.code == "parser_failed"
    assert caught.value.retryable is False
    assert caught.value.safe_detail == "worker handler or parser failed"
    assert source_text not in caught.value.safe_detail
    assert "24" not in caught.value.safe_detail


def test_fixed_seed_mixed_text_always_produces_stable_bounded_drafts() -> None:
    """Break caught: arbitrary mixed text must terminate without unstable or empty drafts."""
    generator = random.Random(0)
    alphabet = "abcXYZ \t\n甲乙丙"
    config = ChunkingConfig(max_codepoints=12, overlap_codepoints=3)

    for case in range(100):
        text = "".join(
            generator.choice(alphabet) for _ in range(generator.randint(1, 80))
        )
        if not text.strip():
            text += "甲"
        locator = TextLocator(
            type="text", headingPath=[f"Case {case}"], lineStart=1, lineEnd=1
        )
        blocks = [ParsedBlock(kind=BlockKind.TEXT, text=text, locator=locator)]

        first = build_chunks(blocks, config)
        second = build_chunks(blocks, config)

        assert first == second
        assert first
        assert [chunk.ordinal for chunk in first] == list(range(len(first)))
        assert all(chunk.text for chunk in first)
        assert all(chunk.normalized_text for chunk in first)
        assert all(len(chunk.text) <= 12 for chunk in first)
        assert all(chunk.locator is locator for chunk in first)


def test_cjk_paragraph_breaks_at_sentence_and_clause_boundaries() -> None:
    """Break caught: unspaced Chinese prose must prefer sentence boundaries over mid-word cuts."""
    locator = TextLocator(type="text", headingPath=[], lineStart=1, lineEnd=1)
    sentence_text = (
        "第一句系统架构设计方案已经评审通过。"
        "第二句检索排序策略支持中英文混合，并且保持稳定。"
        "第三句生产发布计划定于下周执行。"
    )
    sentence_chunks = build_chunks(
        [ParsedBlock(kind=BlockKind.TEXT, text=sentence_text, locator=locator)],
        ChunkingConfig(max_codepoints=36, overlap_codepoints=6),
    )

    assert len(sentence_chunks) >= 2
    assert sentence_chunks[0].text == "第一句系统架构设计方案已经评审通过。"
    assert all(len(chunk.text) <= 36 for chunk in sentence_chunks)
    assert sentence_chunks[-1].text.endswith("第三句生产发布计划定于下周执行。")

    clause_text = "配置向量检索参数与混合召回权重，然后验证中文长文档切分效果、并检查索引稳定性"
    clause_chunks = build_chunks(
        [ParsedBlock(kind=BlockKind.TEXT, text=clause_text, locator=locator)],
        ChunkingConfig(max_codepoints=28, overlap_codepoints=4),
    )

    assert clause_chunks[0].text == "配置向量检索参数与混合召回权重，"
    assert all(len(chunk.text) <= 28 for chunk in clause_chunks)


def test_mixed_cjk_english_ignores_early_separators_to_avoid_sliver_chunks() -> None:
    """Break caught: an early space or newline must not snap back to produce sliver chunks."""
    locator = TextLocator(type="text", headingPath=[], lineStart=1, lineEnd=2)
    mixed_text = (
        "API 网关\n"
        + "这是一段连续的中文技术说明文档用于验证混合文本切分不会回退到窗口前半段的分隔符导致产生极短碎片"
    )
    config = ChunkingConfig(max_codepoints=40, overlap_codepoints=6)

    chunks = build_chunks(
        [ParsedBlock(kind=BlockKind.TEXT, text=mixed_text, locator=locator)],
        config,
    )

    assert len(chunks[0].text) == 40
    assert chunks[0].text.startswith("API 网关\n这是")
    assert len(chunks) <= 3


def test_overlap_start_avoids_mid_word_english_starts_within_slack() -> None:
    """Break caught: large overlaps should avoid starting follow-up chunks mid-English-word."""
    locator = TextLocator(type="text", headingPath=[], lineStart=1, lineEnd=1)
    text = (
        "Introductory paragraph describing distributed indexing configuration "
        "pipelines and deterministic worker lease recovery across nodes."
    )
    chunks = build_chunks(
        [ParsedBlock(kind=BlockKind.TEXT, text=text, locator=locator)],
        ChunkingConfig(max_codepoints=72, overlap_codepoints=24),
    )

    assert len(chunks) >= 2
    assert chunks[0].text == "Introductory paragraph describing distributed indexing configuration"
    assert chunks[1].text.startswith("indexing configuration ")
    assert not chunks[1].text.startswith("d indexing")


def test_ascii_sentence_punctuation_prefers_sentence_end_without_splitting_decimals() -> None:
    """Break caught: ASCII sentence endings split cleanly while decimals/versions stay intact."""
    locator = TextLocator(type="text", headingPath=[], lineStart=1, lineEnd=1)
    prose = "Release v1.2.3 passed checks. Next rollout stage begins tomorrow morning."
    chunks = build_chunks(
        [ParsedBlock(kind=BlockKind.TEXT, text=prose, locator=locator)],
        ChunkingConfig(max_codepoints=48, overlap_codepoints=6),
    )

    assert chunks[0].text == "Release v1.2.3 passed checks."
    assert "v1.2.3" in chunks[0].text


def test_split_plain_text_narrows_text_locator_line_ranges_accurately() -> None:
    """Break caught: split plain-text chunks must narrow lineStart/lineEnd instead of 1..EOF."""
    source = (
        "\n"
        "Line 2: alpha beta gamma\n"
        "Line 3: delta epsilon zeta\n"
        "\n"
        "Line 5: eta theta iota\n"
        "Line 6: kappa lambda mu\n"
        "Line 7: nu xi omicron\n"
    )
    blocks = ParserRegistry().for_media_type("text/plain").parse(BytesIO(source.encode()))
    assert len(blocks) == 1
    assert blocks[0].locator == TextLocator(type="text", headingPath=[], lineStart=2, lineEnd=7)

    chunks = build_chunks(
        blocks,
        ChunkingConfig(max_codepoints=55, overlap_codepoints=0),
    )

    assert len(chunks) == 3
    assert [chunk.text for chunk in chunks] == [
        "Line 2: alpha beta gamma\nLine 3: delta epsilon zeta",
        "Line 5: eta theta iota\nLine 6: kappa lambda mu",
        "Line 7: nu xi omicron",
    ]
    assert [chunk.locator for chunk in chunks] == [
        TextLocator(type="text", headingPath=[], lineStart=2, lineEnd=3),
        TextLocator(type="text", headingPath=[], lineStart=5, lineEnd=6),
        TextLocator(type="text", headingPath=[], lineStart=7, lineEnd=7),
    ]
    for chunk in chunks:
        assert isinstance(chunk.locator, TextLocator)
        assert 2 <= chunk.locator.line_start <= chunk.locator.line_end <= 7


def test_split_non_text_locator_is_preserved_verbatim() -> None:
    """Break caught: narrowing must apply only to TextLocator and keep PDF locators intact."""
    pdf_locator = PdfLocator(page=4)
    chunks = build_chunks(
        [ParsedBlock(kind=BlockKind.TEXT, text="a\nb\nc\nd\ne\nf\ng", locator=pdf_locator)],
        ChunkingConfig(max_codepoints=5, overlap_codepoints=0),
    )

    assert len(chunks) > 1
    assert all(chunk.locator is pdf_locator for chunk in chunks)
