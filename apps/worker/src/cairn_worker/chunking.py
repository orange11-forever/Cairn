import unicodedata
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass

from cairn_api.knowledge.schemas import KnowledgeLocator, TextLocator

from cairn_worker.errors import WorkerFailure
from cairn_worker.parsers import BlockKind, ParsedBlock

MAX_CHUNKS_PER_DOCUMENT = 50_000
MAX_CHUNKING_WORK_CODEPOINTS = 100_000_000
_CJK_SENTENCE_END = frozenset("。！？；")
_ASCII_SENTENCE_END = frozenset(".!?")
_CJK_CLAUSE_PUNCTUATION = frozenset("，、")
_LEADING_SKIP_PUNCTUATION = (
    _CJK_SENTENCE_END | _CJK_CLAUSE_PUNCTUATION | _ASCII_SENTENCE_END
)
_MAX_OVERLAP_ALIGN_SLACK = 32


def _required_int(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("invalid chunking profile")  # noqa: TRY004
    return value


@dataclass(frozen=True)
class ChunkingConfig:
    max_codepoints: int
    overlap_codepoints: int

    @classmethod
    def from_profile(cls, value: Mapping[str, object]) -> "ChunkingConfig":
        try:
            maximum = _required_int(value["maxCodepoints"])
            overlap = _required_int(value["overlapCodepoints"])
        except (KeyError, TypeError, ValueError):
            raise ValueError("invalid chunking profile") from None
        if maximum <= 0 or overlap < 0 or overlap >= maximum:
            raise ValueError("invalid chunking profile")
        return cls(max_codepoints=maximum, overlap_codepoints=overlap)


@dataclass(frozen=True)
class ChunkDraft:
    ordinal: int
    kind: BlockKind
    text: str
    normalized_text: str
    locator: KnowledgeLocator


def normalize_chunk_text(text: str) -> str:
    compatible = unicodedata.normalize("NFKC", text).casefold()
    return " ".join(compatible.split())


def _validate_config(config: ChunkingConfig) -> None:
    maximum = _required_int(config.max_codepoints)
    overlap = _required_int(config.overlap_codepoints)
    if maximum <= 0 or overlap < 0 or overlap >= maximum:
        raise ValueError("invalid chunking profile")


def _is_ascii_word_char(char: str) -> bool:
    return char.isascii() and (char.isalnum() or char == "_")


def _rightmost_boundary(text: str, start: int, hard_end: int, overlap: int) -> int:
    min_boundary = max(start + overlap + 1, start + (hard_end - start) // 2)
    if min_boundary > hard_end:
        return hard_end

    newline_search_end = hard_end + 1 if hard_end < len(text) else hard_end
    newline = text.rfind("\n", min_boundary, newline_search_end)
    if newline >= min_boundary:
        return newline

    for end in range(hard_end, min_boundary - 1, -1):
        char = text[end - 1]
        if char in _CJK_SENTENCE_END:
            return end
        if char in _ASCII_SENTENCE_END and end < len(text) and text[end].isspace():
            return end

    for end in range(hard_end, min_boundary - 1, -1):
        if text[end - 1] in _CJK_CLAUSE_PUNCTUATION:
            return end
        if end < len(text) and text[end].isspace():
            return end

    return hard_end


def _align_overlap_start(text: str, candidate: int, end: int, overlap: int) -> int:
    max_slack = min(_MAX_OVERLAP_ALIGN_SLACK, overlap // 3)
    if max_slack <= 0 or candidate <= 0 or candidate >= end:
        return candidate
    limit = min(end - 1, candidate + max_slack)
    if _is_ascii_word_char(text[candidate - 1]) and _is_ascii_word_char(text[candidate]):
        position = candidate
        while position <= limit and _is_ascii_word_char(text[position]):
            position += 1
        while position <= limit and text[position].isspace():
            position += 1
        if position <= limit and position < end and not text[position].isspace():
            return position
        return candidate
    if text[candidate] in _LEADING_SKIP_PUNCTUATION:
        position = candidate
        while position <= limit and (
            text[position] in _LEADING_SKIP_PUNCTUATION or text[position].isspace()
        ):
            position += 1
        if position <= limit and position < end and not text[position].isspace():
            return position
    return candidate


def _narrow_locator(
    locator: KnowledgeLocator,
    *,
    newlines_before: int,
    newlines_in_chunk: int,
) -> KnowledgeLocator:
    if not isinstance(locator, TextLocator) or locator.line_start >= locator.line_end:
        return locator
    chunk_line_start = min(locator.line_end, locator.line_start + newlines_before)
    chunk_line_end = min(locator.line_end, chunk_line_start + newlines_in_chunk)
    if chunk_line_start == locator.line_start and chunk_line_end == locator.line_end:
        return locator
    return TextLocator(
        type=locator.type,
        headingPath=list(locator.heading_path),
        lineStart=chunk_line_start,
        lineEnd=chunk_line_end,
    )


def _split_block_text(
    text: str, config: ChunkingConfig
) -> Iterator[tuple[str | None, int, int | None]]:
    if len(text) <= config.max_codepoints:
        yield text, len(text), None
        return

    start = 0
    while start < len(text):
        previous_start = start
        hard_end = min(start + config.max_codepoints, len(text))
        end = hard_end
        if hard_end < len(text):
            end = _rightmost_boundary(
                text,
                start,
                hard_end,
                config.overlap_codepoints,
            )
        raw_chunk = text[start:end]
        chunk_text = raw_chunk.strip()
        if chunk_text:
            leading_whitespace = len(raw_chunk) - len(raw_chunk.lstrip())
            yield chunk_text, hard_end - start, start + leading_whitespace
        else:
            yield None, hard_end - start, None
        if end == len(text):
            return
        next_start = max(previous_start + 1, end - config.overlap_codepoints)
        if chunk_text:
            next_start = _align_overlap_start(
                text,
                next_start,
                end,
                config.overlap_codepoints,
            )
        else:
            next_non_whitespace = end
            while (
                next_non_whitespace < len(text)
                and text[next_non_whitespace].isspace()
            ):
                next_non_whitespace += 1
            if next_non_whitespace == len(text):
                return
            next_start = max(
                next_start,
                next_non_whitespace - config.max_codepoints + 1,
            )
        start = next_start


def build_chunks(
    blocks: Sequence[ParsedBlock], config: ChunkingConfig
) -> list[ChunkDraft]:
    _validate_config(config)
    drafts: list[ChunkDraft] = []
    work_codepoints = 0
    for block in blocks:
        newline_cursor = 0
        newlines_before_cursor = 0
        for chunk_text, window_codepoints, content_start in _split_block_text(
            block.text, config
        ):
            work_codepoints += window_codepoints
            if work_codepoints > MAX_CHUNKING_WORK_CODEPOINTS:
                raise WorkerFailure(
                    "parser_failed",
                    "chunk output exceeds safety limit",
                    retryable=False,
                )
            if chunk_text is None:
                continue
            if len(drafts) >= MAX_CHUNKS_PER_DOCUMENT:
                raise WorkerFailure(
                    "parser_failed",
                    "chunk output exceeds safety limit",
                    retryable=False,
                )
            locator = block.locator
            if content_start is not None and isinstance(locator, TextLocator):
                if content_start >= newline_cursor:
                    newlines_before_cursor += block.text.count(
                        "\n", newline_cursor, content_start
                    )
                else:
                    newlines_before_cursor -= block.text.count(
                        "\n", content_start, newline_cursor
                    )
                newline_cursor = content_start
                locator = _narrow_locator(
                    locator,
                    newlines_before=newlines_before_cursor,
                    newlines_in_chunk=chunk_text.count("\n"),
                )
            drafts.append(
                ChunkDraft(
                    ordinal=len(drafts),
                    kind=block.kind,
                    text=chunk_text,
                    normalized_text=normalize_chunk_text(chunk_text),
                    locator=locator,
                )
            )
    return drafts


__all__ = [
    "MAX_CHUNKING_WORK_CODEPOINTS",
    "MAX_CHUNKS_PER_DOCUMENT",
    "ChunkDraft",
    "ChunkingConfig",
    "build_chunks",
    "normalize_chunk_text",
]
