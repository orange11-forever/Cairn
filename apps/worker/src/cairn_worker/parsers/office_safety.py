import re
import stat
import unicodedata
from io import BytesIO
from pathlib import PurePosixPath
from typing import Literal
from urllib.parse import unquote_to_bytes
from xml.parsers import expat
from zipfile import BadZipFile, ZipFile, ZipInfo

# These package-only limits are intentionally separate from the public 50 MiB source limit.
# They bound central-directory work and decompression before an Office library sees the package.
OPC_MAX_ENTRIES = 2_000
OPC_MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024
OPC_MAX_ENTRY_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
OPC_MAX_COMPRESSION_RATIO = 100
OPC_MAX_XML_DECODED_CHARACTERS = 100 * 1024 * 1024
OPC_MAX_XML_ELEMENTS = 2_000_000
OPC_MAX_XML_TEXT_CHARACTERS = 50 * 1024 * 1024
_OPC_READ_CHUNK_BYTES = 64 * 1024

_CONTENT_TYPES_MEMBER = "[Content_Types].xml"
_RELS_CONTENT_TYPE = "application/vnd.openxmlformats-package.relationships+xml"
_MACRO_MEMBER_NAMES = ("vbaproject.bin", "vbadata.xml")
_MACRO_CONTENT_MARKERS = ("macroenabled", "vnd.ms-office.vbaproject")
_ENCRYPTED_PACKAGE_MEMBERS = frozenset({"encryptioninfo", "encryptedpackage"})
_XML_ENTITY_MARKERS = ("<!doctype", "<!entity")
_XML_CONTENT_TYPES = frozenset({"application/xml", "text/xml"})
_XML_NAME_START_ASCII = frozenset(
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_:?!"
)
_UCS4_OR_EBCDIC_XML_PREFIXES = (
    b"\x00\x00\xfe\xff",
    b"\xff\xfe\x00\x00",
    b"\x00\x00\xff\xfe",
    b"\xfe\xff\x00\x00",
    b"\x00\x00\x00<",
    b"<\x00\x00\x00",
    b"\x00\x00<\x00",
    b"\x00<\x00\x00",
    b"\x4c\x6f\xa7\x94",
)
_UTF16_LE_WHITESPACE = frozenset({b" \x00", b"\t\x00", b"\r\x00", b"\n\x00"})
_UTF16_BE_WHITESPACE = frozenset({b"\x00 ", b"\x00\t", b"\x00\r", b"\x00\n"})
_ENCODING_DECLARATION = re.compile(r"<\?xml\s[^>]*encoding\s*=\s*['\"]([^'\"]+)", re.IGNORECASE)
_PERCENT_ESCAPE = re.compile(r"%[0-9a-fA-F]{2}")


def canonical_opc_path(name: str) -> str:
    if any(character == "%" for character in name):
        escapes = _PERCENT_ESCAPE.findall(name)
        if len(escapes) != name.count("%"):
            raise ValueError("invalid percent escape in OPC path")
        if re.search(r"%(?:2e|2f|5c)", name, re.IGNORECASE):
            raise ValueError("encoded separator or dot in OPC path")
    raw_path = name.removesuffix("/")
    if "//" in raw_path or any(
        part in {"", ".", ".."} for part in raw_path.split("/")
    ):
        raise ValueError("ambiguous OPC path")
    decoded = unquote_to_bytes(name).decode("utf-8", errors="strict")
    normalized = unicodedata.normalize("NFC", decoded).rstrip("/")
    if (
        not normalized
        or normalized.startswith(("/", "\\"))
        or "\\" in normalized
        or "\x00" in normalized
    ):
        raise ValueError("unsafe OPC path")
    path = PurePosixPath(normalized)
    if any(part in {"", ".", ".."} for part in path.parts) or (
        bool(path.parts) and path.parts[0].endswith(":")
    ):
        raise ValueError("unsafe OPC path")
    return normalized.casefold()


def _decode_xml(content: bytes) -> str:
    if content.startswith(b"\xef\xbb\xbf"):
        codec = "utf-8-sig"
        family = "utf-8"
    elif content.startswith(b"\xff\xfe"):
        codec = "utf-16"
        family = "utf-16-le"
    elif content.startswith(b"\xfe\xff"):
        codec = "utf-16"
        family = "utf-16-be"
    elif content.startswith(b"\x00<\x00?"):
        codec = "utf-16-be"
        family = "utf-16-be"
    elif content.startswith(b"<\x00?\x00"):
        codec = "utf-16-le"
        family = "utf-16-le"
    else:
        codec = "utf-8"
        family = "utf-8"
    decoded = content.decode(codec, errors="strict")
    declaration = _ENCODING_DECLARATION.search(decoded[:512])
    if declaration is not None:
        declared = declaration.group(1).casefold().replace("_", "-")
        allowed = {family}
        if family.startswith("utf-16"):
            allowed.add("utf-16")
        if declared not in allowed:
            raise ValueError("ambiguous or unsupported XML encoding")
    return decoded


def _relationship_source(member_name: str) -> PurePosixPath:
    path = PurePosixPath(member_name)
    if path.name == ".rels" and str(path.parent) == "_rels":
        return PurePosixPath("")
    if path.parent.name != "_rels" or not path.name.endswith(".rels"):
        raise ValueError("invalid relationship part name")
    return path.parent.parent / path.name.removesuffix(".rels")


def resolve_opc_relationship_target(member_name: str, target: str) -> str:
    if re.search(r"%(?:2e|2f|5c)", target, re.IGNORECASE):
        raise ValueError("encoded separator or dot in relationship target")
    target_path = target.removeprefix("/")
    if "//" in target_path or any(part == "." for part in target_path.split("/")):
        raise ValueError("ambiguous relationship target")
    decoded = unicodedata.normalize(
        "NFC", unquote_to_bytes(target).decode("utf-8", errors="strict")
    )
    if "\\" in decoded or "\x00" in decoded:
        raise ValueError("unsafe relationship target")
    if decoded.startswith("/"):
        return canonical_opc_path(decoded.removeprefix("/"))
    source = _relationship_source(member_name)
    parts = list(source.parent.parts)
    for part in PurePosixPath(decoded).parts:
        if part in {"", "."}:
            continue
        if part == "..":
            if not parts:
                raise ValueError("relationship target escapes package")
            parts.pop()
        else:
            parts.append(part)
    return canonical_opc_path("/".join(parts))


def _is_xml_content_type(content_type: str | None) -> bool:
    if content_type is None:
        return False
    return content_type.endswith("+xml") or content_type in _XML_CONTENT_TYPES


def _effective_content_type(
    canonical_name: str,
    default_types: dict[str, str],
    override_types: dict[str, str],
) -> str | None:
    if canonical_name in override_types:
        return override_types[canonical_name]
    extension = PurePosixPath(canonical_name).suffix.lstrip(".").casefold()
    return default_types.get(extension)


def _classify_xml_prefix(data: bytes) -> Literal["xml", "binary", "undecided"]:
    if not data:
        return "undecided"
    if len(data) < 4:
        if any(prefix.startswith(data) for prefix in _UCS4_OR_EBCDIC_XML_PREFIXES):
            return "undecided"
        if b"\xef\xbb\xbf".startswith(data):
            return "undecided"
        if data.startswith((b"\xff\xfe", b"\xfe\xff")):
            return "undecided"
    if data.startswith(_UCS4_OR_EBCDIC_XML_PREFIXES):
        return "xml"
    if data.startswith(b"\xff\xfe"):
        offset = 2
        while offset + 2 <= len(data) and data[offset : offset + 2] in _UTF16_LE_WHITESPACE:
            offset += 2
        if offset + 2 > len(data):
            return "undecided"
        return "xml" if data[offset : offset + 2] == b"<\x00" else "binary"
    if data.startswith(b"\xfe\xff"):
        offset = 2
        while offset + 2 <= len(data) and data[offset : offset + 2] in _UTF16_BE_WHITESPACE:
            offset += 2
        if offset + 2 > len(data):
            return "undecided"
        return "xml" if data[offset : offset + 2] == b"\x00<" else "binary"
    if len(data) >= 2 and data[1] == 0:
        offset = 0
        while offset + 2 <= len(data) and data[offset : offset + 2] in _UTF16_LE_WHITESPACE:
            offset += 2
        if offset + 4 > len(data):
            return "undecided"
        if data[offset : offset + 2] == b"<\x00" and (
            data[offset + 3] != 0 or data[offset + 2] in _XML_NAME_START_ASCII
        ):
            return "xml"
        return "binary"
    if len(data) >= 2 and data[0] == 0:
        offset = 0
        while offset + 2 <= len(data) and data[offset : offset + 2] in _UTF16_BE_WHITESPACE:
            offset += 2
        if offset + 4 > len(data):
            return "undecided"
        if data[offset : offset + 2] == b"\x00<" and (
            data[offset + 2] != 0 or data[offset + 3] in _XML_NAME_START_ASCII
        ):
            return "xml"
        return "binary"
    body = data[3:] if data.startswith(b"\xef\xbb\xbf") else data
    stripped = body.lstrip(b" \t\r\n")
    if not stripped or stripped == b"<":
        return "undecided"
    if stripped[0] == ord("<") and (
        stripped[1] in _XML_NAME_START_ASCII or stripped[1] >= 0xC0
    ):
        return "xml"
    return "binary"


def _scan_xml(
    content: bytes,
    *,
    member_name: str,
    totals: list[int],
    is_rels: bool = False,
    default_types: dict[str, str] | None = None,
    override_types: dict[str, str] | None = None,
) -> str:
    decoded = _decode_xml(content)
    totals[0] += len(decoded)
    if totals[0] > OPC_MAX_XML_DECODED_CHARACTERS:
        raise ValueError("OPC XML exceeds decoded-character limit")
    lowered = decoded.casefold()
    if any(marker in lowered for marker in _XML_ENTITY_MARKERS):
        raise ValueError("unsafe XML entity declaration")

    parser = expat.ParserCreate()
    check_rels = is_rels or member_name.endswith(".rels")

    def start(name: str, attributes: dict[str, str]) -> None:
        totals[1] += 1
        if totals[1] > OPC_MAX_XML_ELEMENTS:
            raise ValueError("OPC XML exceeds element limit")
        local_name = name.rsplit(":", 1)[-1]
        if (
            member_name == _CONTENT_TYPES_MEMBER.casefold()
            and local_name in {"Default", "Override"}
        ):
            raw_content_type = attributes.get("ContentType", "")
            content_type = raw_content_type.casefold()
            if any(marker in content_type for marker in _MACRO_CONTENT_MARKERS):
                raise ValueError("macro-bearing OPC package")
            normalized_ct = raw_content_type.partition(";")[0].strip().casefold()
            if local_name == "Default" and default_types is not None:
                extension = attributes.get("Extension", "").strip().lstrip(".").casefold()
                if extension and normalized_ct:
                    default_types[extension] = normalized_ct
            elif local_name == "Override" and override_types is not None:
                part_name = attributes.get("PartName", "")
                if part_name and normalized_ct:
                    override_types[canonical_opc_path(part_name.removeprefix("/"))] = normalized_ct
        if check_rels and local_name == "Relationship":
            mode = attributes.get("TargetMode", "").strip()
            target = attributes.get("Target")
            relationship_type = attributes.get("Type", "").strip().casefold().rstrip("/")
            if mode.casefold() != "external" and relationship_type.endswith("/vbaproject"):
                raise ValueError("macro-bearing OPC package")
            if target is not None and mode.casefold() != "external":
                resolve_opc_relationship_target(member_name, target)

    def text(data: str) -> None:
        totals[2] += len(data)
        if totals[2] > OPC_MAX_XML_TEXT_CHARACTERS:
            raise ValueError("OPC XML exceeds text limit")

    def reject_declaration(*args: object) -> None:
        del args
        raise ValueError("unsafe XML declaration")

    parser.StartElementHandler = start
    parser.CharacterDataHandler = text
    parser.StartDoctypeDeclHandler = reject_declaration
    parser.EntityDeclHandler = reject_declaration

    def reject_external_entity(
        context: str,
        base: str | None,
        system_id: str | None,
        public_id: str | None,
    ) -> int:
        del context, base, system_id, public_id
        return 0

    parser.ExternalEntityRefHandler = reject_external_entity
    parser.Parse(content, True)
    return lowered


def _read_member_checked(
    package: ZipFile,
    member: ZipInfo,
    actual_aggregate: list[int],
    *,
    retain: bool,
    sniff_xml: bool = False,
) -> tuple[bytes, bool]:
    retained = bytearray()
    actual_entry = 0
    xml_state: Literal["xml", "binary", "undecided"] = (
        "xml" if retain else ("undecided" if sniff_xml else "binary")
    )
    with package.open(member, "r") as source:
        while chunk := source.read(_OPC_READ_CHUNK_BYTES):
            actual_entry += len(chunk)
            actual_aggregate[0] += len(chunk)
            if actual_entry > OPC_MAX_ENTRY_UNCOMPRESSED_BYTES:
                raise ValueError("OPC entry exceeds actual expansion limit")
            if actual_aggregate[0] > OPC_MAX_UNCOMPRESSED_BYTES:
                raise ValueError("OPC package exceeds actual expansion limit")
            if xml_state == "xml":
                retained.extend(chunk)
            elif xml_state == "undecided":
                retained.extend(chunk)
                xml_state = _classify_xml_prefix(bytes(retained))
                if xml_state == "binary":
                    retained.clear()
    is_xml = xml_state == "xml"
    return (bytes(retained) if is_xml else b""), is_xml


def validate_opc_package(content: bytes, *, required_member: str) -> None:
    try:
        with ZipFile(BytesIO(content), "r") as package:
            members = package.infolist()
            if not members or len(members) > OPC_MAX_ENTRIES:
                raise ValueError("invalid OPC entry count")

            seen: set[str] = set()
            exact_names: set[str] = set()
            entries: list[tuple[ZipInfo, str, str]] = []
            aggregate_size = 0
            for member in members:
                name = member.filename
                normalized_name = name.rstrip("/")
                canonical_name = canonical_opc_path(name)
                if canonical_name in seen:
                    raise ValueError("unsafe OPC entry")
                seen.add(canonical_name)
                exact_names.add(normalized_name)

                mode = (member.external_attr >> 16) & 0xFFFF
                if member.flag_bits & 1 or (mode and stat.S_ISLNK(mode)):
                    raise ValueError("hazardous OPC entry")
                if member.file_size > OPC_MAX_ENTRY_UNCOMPRESSED_BYTES:
                    raise ValueError("OPC entry exceeds expansion limit")
                aggregate_size += member.file_size
                if aggregate_size > OPC_MAX_UNCOMPRESSED_BYTES:
                    raise ValueError("OPC package exceeds expansion limit")
                if member.file_size and (
                    member.compress_size == 0
                    or member.file_size / member.compress_size > OPC_MAX_COMPRESSION_RATIO
                ):
                    raise ValueError("OPC entry exceeds compression-ratio limit")

                if canonical_name.endswith(_MACRO_MEMBER_NAMES):
                    raise ValueError("macro-bearing OPC package")
                if PurePosixPath(canonical_name).name in _ENCRYPTED_PACKAGE_MEMBERS:
                    raise ValueError("encrypted OPC package")
                entries.append((member, normalized_name, canonical_name))

            if _CONTENT_TYPES_MEMBER not in exact_names or required_member not in exact_names:
                raise ValueError("OPC package is missing a required member")

            actual_aggregate = [0]
            xml_totals = [0, 0, 0]
            default_types: dict[str, str] = {}
            override_types: dict[str, str] = {}
            scanned: set[str] = set()

            content_types_entry = next(
                (entry for entry in entries if entry[1] == _CONTENT_TYPES_MEMBER),
                None,
            )
            if content_types_entry is None:
                raise ValueError("OPC package is missing content types")
            ct_member, _ct_norm, ct_canonical = content_types_entry
            ct_bytes, _ = _read_member_checked(
                package,
                ct_member,
                actual_aggregate,
                retain=True,
            )
            content_types = _scan_xml(
                ct_bytes,
                member_name=ct_canonical,
                totals=xml_totals,
                default_types=default_types,
                override_types=override_types,
            )
            scanned.add(ct_canonical)
            if any(marker in content_types for marker in _MACRO_CONTENT_MARKERS):
                raise ValueError("macro-bearing OPC package")

            # Scan relationship parts next so every internal target is validated and known
            # before scanning remaining parts regardless of ZIP entry order.
            for member, _normalized_name, canonical_name in entries:
                if canonical_name in scanned:
                    continue
                effective_ct = _effective_content_type(
                    canonical_name, default_types, override_types
                )
                if canonical_name.endswith(".rels") or effective_ct == _RELS_CONTENT_TYPE:
                    rel_bytes, _ = _read_member_checked(
                        package,
                        member,
                        actual_aggregate,
                        retain=True,
                    )
                    _scan_xml(
                        rel_bytes,
                        member_name=canonical_name,
                        totals=xml_totals,
                        is_rels=True,
                    )
                    scanned.add(canonical_name)

            # Incrementally reading every remaining member validates local headers, overlap
            # boundaries, actual expansion, and CRC before any Office library sees the package.
            for member, _normalized_name, canonical_name in entries:
                if canonical_name in scanned:
                    continue
                effective_ct = _effective_content_type(
                    canonical_name, default_types, override_types
                )
                declared_xml = canonical_name.endswith((".xml", ".rels")) or _is_xml_content_type(
                    effective_ct
                )
                member_content, is_xml = _read_member_checked(
                    package,
                    member,
                    actual_aggregate,
                    retain=declared_xml,
                    sniff_xml=not declared_xml,
                )
                if is_xml:
                    _scan_xml(
                        member_content,
                        member_name=canonical_name,
                        totals=xml_totals,
                    )
                scanned.add(canonical_name)
    except (BadZipFile, EOFError, OSError, RuntimeError, ValueError):
        raise ValueError("unsafe or malformed OPC package") from None


__all__ = [
    "canonical_opc_path",
    "resolve_opc_relationship_target",
    "validate_opc_package",
]
