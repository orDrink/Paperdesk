"""LaTeX letters and live manuscript citations used by Paperdesk."""

from __future__ import annotations

import hashlib
import posixpath
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import PurePosixPath
from uuid import uuid4


LETTER_PATHS = {"reply": "revision/reply.tex", "cover": "submission/cover-letter.tex"}
Files = Mapping[str, bytes | str]
_IDENTIFIER = r"[A-Za-z0-9_.:+/-]+"
_ANCHOR_ID = r"[A-Za-z0-9_-]{1,80}"
_ENV = re.compile(r"\\(begin|end)\s*\{\s*([a-zA-Z*]+)\s*\}")
_HEADING = re.compile(r"\\(?:chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^]\n]*\])?\s*\{([^{}\r\n]+)\}")
_INCLUDE = re.compile(r"\\(?:input|include|subfile)\s*\{([^{}\r\n]+)\}")
_TEX_ESCAPE = str.maketrans({
    "\\": r"\textbackslash{}", "{": r"\{", "}": r"\}", "&": r"\&", "%": r"\%",
    "$": r"\$", "#": r"\#", "_": r"\_", "~": r"\textasciitilde{}", "^": r"\textasciicircum{}",
})
_COMMENT_BEGIN = "% paperdesk:reply-comments-begin"
_COMMENT_END = "% paperdesk:reply-comments-end"
_EXCERPT_MARK = re.compile(rf"(?m)^% paperdesk:excerpt-(begin|end) ({_ANCHOR_ID})[ \t]*\r?$")
_DIRECTIVE = re.compile(rf"(?m)^[ \t]*% paperdesk:(quote|figure) ({_IDENTIFIER})[ \t]*\r?$")
_OPINION = re.compile(
    rf"(?m)^(% paperdesk:opinion ({_ANCHOR_ID}) ([0-9a-f]{{64}})\r?\n)([\s\S]*?)"
    r"(?=^% paperdesk:opinion-end \2[ \t]*\r?$)"
)
_GROUPS = {"document", "abstract", "frontmatter"}
_PREAMBLE = r"""\documentclass[11pt,a4paper]{article}
\usepackage[margin=2.6cm]{geometry}
\usepackage{iftex}
\ifPDFTeX
  \usepackage[T1]{fontenc}
\else
  \IfFileExists{ctex.sty}{\usepackage[UTF8,scheme=plain]{ctex}}{}
\fi
\usepackage{amsmath}
\usepackage{graphicx}
\usepackage{xcolor}
\usepackage{booktabs}
\setlength{\parindent}{0pt}
"""
_BIB_PREAMBLE = "% paperdesk:bibliography-preamble"
_BIB_ORDER = "% paperdesk:bibliography-order"
_BIB_END = "% paperdesk:bibliography"


def _latex_text(value: object) -> str:
    if not isinstance(value, str):
        return ""
    return re.sub(r"[\x00-\x09\x0b-\x1f\x7f]", " ", value.replace("\r\n", "\n").replace("\r", "\n")).strip().translate(_TEX_ESCAPE)


def _legacy_draft(text: str) -> str:
    chunks = [r"\section*{Imported draft}"]
    for paragraph in re.split(r"\r?\n[ \t]*\r?\n", text.strip()):
        heading = re.fullmatch(r"#{1,6}[ \t]+(.+)", paragraph)
        if heading:
            chunks.append(r"\subsection*{" + _latex_text(heading[1]) + "}")
        else:
            chunks.append(_latex_text(paragraph))
    return "\n\n".join(chunks) + "\n\n"


def _comment_records(comments: Iterable[Mapping]) -> dict[str, str]:
    records = {}
    for record in comments:
        identifier = record.get("id", "")
        if (
            record.get("kind", "comment") == "comment" and isinstance(identifier, str)
            and re.fullmatch(_ANCHOR_ID, identifier) and (body := _latex_text(record.get("body")))
        ):
            records[identifier] = body
    return records


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _opinion(identifier: str, body: str) -> str:
    return (
        f"% paperdesk:opinion {identifier} {_digest(body)}\n"
        f"{body}\n\n% paperdesk:opinion-end {identifier}\n"
    )


def _response_card(number: int, identifier: str, body: str) -> str:
    return (
        rf"\subsection*{{Comment {number}}}" + "\n"
        r"\subsubsection*{Reviewer comment}" + "\n\n" + _opinion(identifier, body) + "\n"
        r"\subsubsection*{Response}" + "\n\n"
        "[Write your point-by-point response here.]\n\n"
        r"\subsubsection*{Change in the manuscript}" + "\n\n"
        "[State where the manuscript changed and insert linked evidence as needed.]\n\n"
    )


_MANUAL_CARD = (
    r"\subsection*{Additional reviewer comment}" + "\n"
    r"\subsubsection*{Reviewer comment}" + "\n\n"
    "[Paste the reviewer comment here.]\n\n"
    r"\subsubsection*{Response}" + "\n\n"
    "[Write your response here.]\n\n"
)


def create_letter(
    kind: str, *, manuscript_title: str = "", comments: Iterable[Mapping] = (), legacy_text: str = "",
    corresponding_author: str = "", affiliation: str = "",
) -> str:
    """Create a standalone, editable author draft. Existing drafts are never modified here."""
    if kind not in LETTER_PATHS:
        raise ValueError("信件类型应为 cover 或 reply")
    title = "Response to the Editor and Reviewers" if kind == "reply" else "Cover Letter"
    manuscript = _latex_text(manuscript_title) or "[Manuscript title]"
    body = (
        _PREAMBLE + (_BIB_PREAMBLE + "\n" if kind == "reply" else "")
        + rf"\title{{{title}}}" + "\n"
        + r"\author{}" + "\n"
        + r"\date{}" + "\n\n"
        + r"\begin{document}" + "\n"
        + (_BIB_ORDER + "\n" if kind == "reply" else "")
        + r"\maketitle" + "\n\n"
        + f"Manuscript: {manuscript}\n\n"
    )
    if kind == "reply":
        body += (
            "[Manuscript ID]\n\nDear Editor and Reviewers,\n\n"
            "Thank you for your careful review. We have revised the manuscript and respond to each comment below.\n\n"
            r"\section*{Point-by-point response}" + "\n\n"
            + _COMMENT_BEGIN + "\n"
        )
        records = _comment_records(comments)
        body += "".join(_response_card(i, key, text) for i, (key, text) in enumerate(records.items(), 1)) or _MANUAL_CARD
        body += _COMMENT_END + "\n\n"
        closing = "Thank you for considering our revised manuscript."
    else:
        body += (
            "[Submission date]\n\nDear Editor,\n\n"
            "Please consider the above manuscript for publication in [Journal name] as a [Manuscript type].\n\n"
            "[State the research question, principal result, and contribution.]\n\n"
            "[Explain the fit with the journal and include any declarations required by the editor.]\n\n"
        )
        closing = "Thank you for considering our manuscript."
    if legacy_text.strip():
        body += _legacy_draft(legacy_text)
    name_line = _latex_text(corresponding_author) or "[Corresponding author]"
    affiliation_line = _latex_text(affiliation) or "[Affiliation]"
    body += (
        r"\section*{Closing}" + "\n\n" + closing + "\n\n"
        f"Sincerely,\n\n{name_line}\n\n{affiliation_line}\n\n[Email]\n\n"
        + (_BIB_END + "\n\n" if kind == "reply" else "")
        + r"\end{document}" + "\n"
    )
    return body


def sync_reply_comments(source: str, comments: Iterable[Mapping]) -> str:
    """Add opinions and refresh untouched ones without replacing anything authored."""
    records = _comment_records(comments)
    if not records:
        return source
    newline = "\r\n" if "\r\n" in source else "\n"

    def refresh(match: re.Match) -> str:
        _, key, digest, previous = match.groups()
        candidate = records.get(key)
        normalized = previous.rstrip("\r\n").replace("\r\n", "\n")
        if candidate is None or digest != _digest(normalized) or _digest(candidate) == digest:
            return match[0]
        return _opinion(key, candidate).rsplit("% paperdesk:opinion-end", 1)[0].replace("\n", newline)

    source = _OPINION.sub(refresh, source)
    # Detect even a damaged opinion block by its opening ID so an edited response is never duplicated.
    existing = set(re.findall(rf"(?m)^% paperdesk:opinion ({_ANCHOR_ID})\s", source))
    new = [(key, body) for key, body in records.items() if key not in existing]
    if not new:
        return source
    numbers = [int(number) for number in re.findall(r"\\subsection\*\{Comment ([0-9]+)\}", source)]
    next_number = max(numbers, default=0) + 1
    appendix = "".join(
        _response_card(i, key, body) for i, (key, body) in enumerate(new, next_number)
    ).replace("\n", newline)
    begin = re.search(r"(?m)^" + re.escape(_COMMENT_BEGIN) + r"[ \t]*\r?\n", source)
    end = re.search(r"(?m)^" + re.escape(_COMMENT_END) + r"[ \t]*\r?$", source)
    if begin and end and begin.end() <= end.start():
        start = end.start()
        if source[begin.end():start] == _MANUAL_CARD.replace("\n", newline):
            start = begin.end()
        return source[:start] + appendix + source[end.start():]
    if begin or end:
        raise ValueError("回复信的意见标记不完整，请先修复标记")
    bottom = list(re.finditer(r"\\end\s*\{\s*document\s*\}", _mask(source)))
    if len(bottom) != 1:
        raise ValueError("回复信必须包含一个完整的 LaTeX document 环境")
    at = bottom[0].start()
    generated = (
        "\n\n" + r"\section*{Point-by-point response}" + "\n\n"
        + _COMMENT_BEGIN + "\n"
    ).replace("\n", newline) + appendix + (_COMMENT_END + "\n\n").replace("\n", newline)
    return source[:at] + generated + source[at:]


def _text(files: Files, name: str) -> str:
    try:
        content = files[name]
    except KeyError:
        raise ValueError(f"找不到项目文件：{name}") from None
    if isinstance(content, bytes):
        try:
            return content.decode("utf-8-sig")
        except UnicodeDecodeError:
            raise ValueError(f"链接的 LaTeX 文件需要 UTF-8 编码：{name}") from None
    return content


def _blank(fragment: str) -> str:
    return re.sub(r"[^\r\n]", " ", fragment)


_LITERAL_OR_COMMENT = re.compile(
    r"\\begin\s*\{\s*(verbatim\*?|Verbatim|lstlisting|minted|comment)\s*\}|"
    r"\\verb\*?(?![A-Za-z])([^\s])|\\[\\%]|%[^\r\n]*"
)


def _mask(source: str) -> str:
    """Hide TeX comments and literal environments while preserving source offsets."""
    pieces = []
    cursor = 0
    while token := _LITERAL_OR_COMMENT.search(source, cursor):
        pieces.append(source[cursor:token.start()])
        cursor = token.end()
        if token[1]:
            close = re.compile(r"\\end\s*\{\s*" + re.escape(token[1]) + r"\s*\}").search(source, cursor)
            cursor = close.end() if close else len(source)
        elif token[2]:
            close = source.find(token[2], cursor)
            newline = source.find("\n", cursor)
            if close >= 0 and (newline < 0 or close < newline):
                cursor = close + 1
        pieces.append(token[0] if token[0] == r"\%" else _blank(source[token.start():cursor]))
    pieces.append(source[cursor:])
    return "".join(pieces)


def requires_unicode_engine(source: str) -> bool:
    """Detect East Asian text that needs Unicode TeX in the supplied standalone template."""
    return bool(re.search(r"[\u2e80-\u2fff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7ff\uf900-\ufaff\U00020000-\U000323af]", _mask(source)))


def _project_path(path: str) -> str | None:
    normalized = posixpath.normpath(path.strip().replace("\\", "/"))
    if normalized in {"", ".", ".."} or normalized.startswith(("/", "../", "~")) or ":" in normalized:
        return None
    return normalized


def _resolve_path(
    raw: str, files: Files, parents: Iterable[str], extensions: tuple[str, ...], *, casefold: bool = False,
) -> str | None:
    directories = dict.fromkeys(("", *parents))
    insensitive = {key.casefold(): key for key in files} if casefold else {}
    for directory in directories:
        candidate = _project_path(posixpath.join(directory, raw))
        if candidate is None:
            continue
        choices = (candidate, *(candidate + suffix for suffix in extensions if not candidate.lower().endswith(suffix)))
        for possible in choices:
            if possible in files:
                return possible
            if casefold and possible.casefold() in insensitive:
                return insensitive[possible.casefold()]
    return None


def _source_graph(files: Files, main: str) -> dict[str, str]:
    """Find manuscript files actually composed into the entry point."""
    sources: dict[str, str] = {}
    main_parent = str(PurePosixPath(main).parent)

    def visit(path: str) -> None:
        if path in sources:
            return
        source = _text(files, path)
        sources[path] = source
        for include in _INCLUDE.finditer(_mask(source)):
            child = _resolve_path(include[1], files, (str(PurePosixPath(path).parent), main_parent), (".tex",))
            if child is not None and PurePosixPath(child).suffix.lower() in {".tex", ".ltx"}:
                visit(child)

    visit(main)
    return sources


def _source_order(sources: Mapping[str, str], main: str) -> Iterable[tuple[str, str]]:
    main_parent = str(PurePosixPath(main).parent)

    def walk(path: str, stack: frozenset[str]) -> Iterable[tuple[str, str]]:
        source = sources[path]
        cursor = 0
        for include in _INCLUDE.finditer(_mask(source)):
            yield path, source[cursor:include.start()]
            child = _resolve_path(include[1], sources, (str(PurePosixPath(path).parent), main_parent), (".tex",))
            if child and child not in stack:
                yield from walk(child, stack | {child})
            cursor = include.end()
        yield path, source[cursor:]

    yield from walk(main, frozenset({main}))


@dataclass(frozen=True)
class _Excerpt:
    identifier: str
    path: str
    start: int
    end: int
    text: str
    section: str
    anchored: bool

    def payload(self, source: str) -> dict:
        return {
            "id": self.identifier, "path": self.path, "line": source.count("\n", 0, self.start) + 1,
            "text": self.text, "section": self.section, "anchored": self.anchored,
        }


def _section_before(source: str, at: int) -> str:
    sections = list(_HEADING.finditer(_mask(source[:at])))
    return sections[-1][1] if sections else ""


def _anchored_excerpts(path: str, source: str) -> list[_Excerpt]:
    result = []
    active = None
    for match in _EXCERPT_MARK.finditer(source):
        event, key = match.groups()
        if event == "begin":
            active = (key, match.end())
        elif active and active[0] == key:
            start = active[1] + 1  # start after the marker's newline
            excerpt = source[start:match.start()].strip()
            if excerpt and _mask(excerpt).strip():
                result.append(_Excerpt(key, path, start, match.start(), excerpt, _section_before(source, start), True))
            active = None
        else:
            active = None
    return result


def _candidate_excerpts(path: str, source: str, anchored: list[_Excerpt]) -> Iterable[_Excerpt]:
    masked = _mask(source)
    needs_document = bool(re.search(r"\\begin\s*\{\s*document\s*\}", masked))
    stack: list[str] = []
    section = ""
    cursor = 0
    start = None
    end = None

    def collect() -> _Excerpt | None:
        if start is None or end is None or any(start < item.end and end > item.start for item in anchored):
            return None
        text = source[start:end].strip()
        if not re.search(r"[A-Za-z\u3400-\u9fff]{2,}", _mask(text)):
            return None
        identifier = "candidate-" + _digest(f"{path}\0{start}\0{text}")[:24]
        return _Excerpt(identifier, path, start, end, text, section, False)

    for line in masked.splitlines(keepends=True):
        heading = _HEADING.search(line)
        environments = tuple(_ENV.finditer(line))
        in_prose = (not needs_document or "document" in stack) and all(item in _GROUPS for item in stack)
        structural = environments or heading or re.match(
            r"^\s*(?:\\(?:[a-zA-Z]+)?(?:rule\b|item\b|label\b|keywords?\b|(?:print)?bibliography\w*\b|include\w*\b|input\b|maketitle\b|begin\b|end\b|noindent\s*\\textbf\s*\{Keywords\b)|"
            r"\\\[|\\\]|\$\$)", line, re.IGNORECASE,
        )
        if not line.strip() or not in_prose or structural:
            if item := collect():
                yield item
            start = end = None
        else:
            if start is None:
                start = cursor
            end = cursor + len(line)
        if heading:
            section = heading[1]
        for match in environments:
            action, name = match.groups()
            if action == "begin":
                stack.append(name)
            elif stack and stack[-1] == name:
                stack.pop()
        if line.lstrip().startswith((r"\[", "$$")) and not re.search(r"\\\]\s*$|\$\$$", line.rstrip()[2:]):
            stack.append("displaymath")
        elif stack and stack[-1] == "displaymath" and (r"\]" in line or "$$" in line):
            stack.pop()
        cursor += len(line)
    if item := collect():
        yield item


def _excerpts(sources: Mapping[str, str]) -> list[_Excerpt]:
    result = []
    for path, source in sources.items():
        anchored = _anchored_excerpts(path, source)
        result.extend(sorted([*anchored, *_candidate_excerpts(path, source, anchored)], key=lambda item: item.start))
    return result


def add_excerpt_anchor(files: Files, main: str, excerpt_id: str) -> dict:
    """Add invisible TeX comment boundaries around a specific manuscript paragraph."""
    sources = _source_graph(files, main)
    choices = [item for item in _excerpts(sources) if item.identifier == excerpt_id]
    if len(choices) != 1:
        raise ValueError("正文节选已移动、删除或出现重复，请刷新后重新选择")
    item = choices[0]
    source = sources[item.path]
    identifier = item.identifier
    if not item.anchored:
        identifier = uuid4().hex
        newline = "\r\n" if "\r\n" in source else "\n"
        excerpt = source[item.start:item.end]
        if not excerpt.endswith(("\n", "\r")):
            excerpt += newline
        source = (
            source[:item.start] + f"% paperdesk:excerpt-begin {identifier}" + newline
            + excerpt + f"% paperdesk:excerpt-end {identifier}" + newline + source[item.end:]
        )
    return {"path": item.path, "text": source, "id": identifier, "directive": f"% paperdesk:quote {identifier}"}


def _group_end(source: str, start: int) -> int:
    depth = 0
    cursor = start
    while cursor < len(source):
        char = source[cursor]
        if char == "\\" and source[cursor + 1:cursor + 2] in {"\\", "{", "}"}:
            cursor += 2
            continue
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return cursor
        cursor += 1
    return -1


def _caption(source: str) -> str:
    match = re.search(r"\\caption(?:\[[^\]]*\])?\s*\{", _mask(source))
    if match is None:
        return ""
    stop = _group_end(_mask(source), match.end() - 1)
    return source[match.end():stop] if stop >= 0 else ""


@dataclass(frozen=True)
class _Figure:
    path: str
    start: int
    label: str
    source: str
    images: tuple[str, ...]
    missing_images: bool


_GRAPHIC = re.compile(r"\\includegraphics\*?\s*(?:\[[^]\r\n]*\]\s*){0,2}\{([^{}\r\n]+)\}")
_LABEL = re.compile(r"\\label\s*\{([^{}\r\n]+)\}")


def _graphics_paths(sources: Mapping[str, str]) -> tuple[str, ...]:
    paths = []
    for path, source in sources.items():
        masked = _mask(source)
        for match in re.finditer(r"\\graphicspath\s*\{", masked):
            end = _group_end(masked, match.end() - 1)
            for name in re.findall(r"\{([^{}\r\n]+)\}", masked[match.end():end]) if end >= 0 else ():
                if location := _project_path(name):
                    paths.append(location)
                    if relative := _project_path(posixpath.join(str(PurePosixPath(path).parent), location)):
                        paths.append(relative)
    return tuple(dict.fromkeys(paths))


def _environment_ranges(source: str, names: set[str]) -> Iterable[tuple[int, int]]:
    stack: list[tuple[str, int]] = []
    for match in _ENV.finditer(_mask(source)):
        action, name = match.groups()
        if action == "begin":
            stack.append((name, match.start()))
        elif stack and stack[-1][0] == name:
            _, start = stack.pop()
            if name in names:
                yield start, match.end()


def _figures(files: Files, sources: Mapping[str, str], main: str) -> list[_Figure]:
    result = []
    graphics = _graphics_paths(sources)
    main_parent = str(PurePosixPath(main).parent)
    for path, source in sources.items():
        parents = (str(PurePosixPath(path).parent), main_parent, *graphics)
        for start, end in _environment_ranges(source, {"figure", "figure*"}):
            original = source[start:end]
            label = _LABEL.search(_mask(original))
            if not label or not re.fullmatch(_IDENTIFIER, label[1]):
                continue
            current = original
            matches = list(_GRAPHIC.finditer(_mask(original)))
            images = []
            for match in reversed(matches):
                image = _resolve_path(match[1], files, parents, (".pdf", ".png", ".jpg", ".jpeg", ".eps"), casefold=True)
                if image:
                    current = current[:match.start(1)] + image + current[match.end(1):]
                    images.insert(0, image)
            result.append(_Figure(path, start, label[1], current, tuple(images), len(images) != len(matches)))
    return result


def figure_directive(figure_id: str) -> str:
    if not re.fullmatch(_IDENTIFIER, figure_id):
        raise ValueError("图的 LaTeX 标签无效")
    return f"% paperdesk:figure {figure_id}"


@dataclass(frozen=True)
class _Bibliography:
    libraries: tuple[str, ...]
    keys: tuple[str, ...]
    style: str
    biblatex: str | None
    natbib: str | None
    manual: tuple[tuple[str, str], ...]


_BIB_STYLE = re.compile(r"\\bibliographystyle\s*\{([^{}\s]+)\}")
_BIB = re.compile(r"\\(bibliography|addbibresource)\s*(?:\[[^\]\r\n]*\]\s*)?\{([^{}\r\n]+)\}")
_CITES = re.compile(
    r"\\(?:nocite|cite[A-Za-z]*|parencite|Parencite|textcite|Textcite|autocite|supercite|footcite|"
    r"smartcite|fullcite)\*?(?:\s*\[[^]\r\n]*\]){0,2}\s*\{([^{}\r\n]+)\}"
)
_BIB_PACKAGES = re.compile(r"\\(?:usepackage|RequirePackage)\s*(\[[^\]\r\n]*\])?\s*\{([^{}\r\n]+)\}")


def _bibliography(files: Files, sources: Mapping[str, str], main: str, *, strict: bool) -> _Bibliography:
    libraries = []
    keys = []
    styles = []
    biblatex = None
    natbib = None
    missing = []
    main_parent = str(PurePosixPath(main).parent)
    for path, fragment in _source_order(sources, main):
        text = _mask(fragment)
        parents = (str(PurePosixPath(path).parent), main_parent)
        for package in _BIB_PACKAGES.finditer(text):
            packages = {name.strip() for name in package[2].split(",")}
            if "biblatex" in packages:
                biblatex = package[1] or ""
            if "natbib" in packages:
                natbib = package[1] or ""
        for style in _BIB_STYLE.finditer(text):
            name = _resolve_path(style[1], files, parents, (".bst",))
            styles.append(name[:-4] if name and name.lower().endswith(".bst") else style[1])
        for command in _BIB.finditer(text):
            for name in command[2].split(","):
                name = name.strip()
                if not name:
                    continue
                resolved = _resolve_path(name, files, parents, (".bib",), casefold=True)
                if resolved:
                    libraries.append(resolved)
                else:
                    missing.append(name)
            if command[1] == "addbibresource" and biblatex is None:
                biblatex = ""
        for citation in _CITES.finditer(text):
            for item in citation[1].split(","):
                key = item.strip()
                if key == "*" or re.fullmatch(_IDENTIFIER, key):
                    keys.append(key)
    if biblatex is not None and natbib is not None:
        natbib = None
    if natbib is None and biblatex is None and any(
        re.search(r"\\(?:citep|citet|citealp|citeauthor|citeyear)\*?(?:\s*\[|\s*\{)", _mask(source))
        for source in sources.values()
    ):
        natbib = ""
    manual = []
    if not libraries and biblatex is None:
        bibliographies = dict(sources)
        for path, source in sources.items():
            parents = (str(PurePosixPath(path).parent), main_parent)
            for command in _INCLUDE.finditer(_mask(source)):
                if command[1].lower().endswith(".bbl"):
                    if name := _resolve_path(command[1], files, parents, ()):
                        bibliographies[name] = _text(files, name)
        # Journal distributions may supply the already compiled bibliography under the main job name.
        if missing and len(bibliographies) == len(sources):
            compiled = str(PurePosixPath(main).with_suffix(".bbl"))
            if compiled in files:
                bibliographies[compiled] = _text(files, compiled)
        for path, source in bibliographies.items():
            for begin, end in _environment_ranges(source, {"thebibliography"}):
                manual.append((path, source[begin:end]))
    if strict and missing and (libraries or not manual):
        raise ValueError(f"正文文献库 {missing[0]} 在当前论文项目中找不到")
    return _Bibliography(
        tuple(dict.fromkeys(libraries)),
        ("*",) if "*" in keys else tuple(dict.fromkeys(keys)),
        styles[-1] if styles else "plain",
        None if biblatex is None else rf"\usepackage{biblatex}{{biblatex}}",
        None if natbib is None else rf"\usepackage{natbib}{{natbib}}",
        tuple(manual),
    )


def manuscript_links(files: Files, main: str) -> dict:
    """List eligible live links in a manuscript and the shared bibliography paths."""
    sources = _source_graph(files, main)
    figures = _figures(files, sources, main)
    figure_counts = {figure.label: 0 for figure in figures}
    for figure in figures:
        figure_counts[figure.label] += 1
    bibliography = _bibliography(files, sources, main, strict=False)
    return {
        "excerpts": [item.payload(sources[item.path]) for item in _excerpts(sources)],
        "figures": [{
            "id": figure.label, "label": figure.label, "path": figure.path,
            "line": sources[figure.path].count("\n", 0, figure.start) + 1,
            "caption": _caption(figure.source),
            "images": list(figure.images), "image": figure.images[0] if figure.images else "",
        } for figure in figures if figure_counts[figure.label] == 1 and not figure.missing_images],
        "bibliography": list(bibliography.libraries or tuple(dict.fromkeys(path for path, _ in bibliography.manual))),
    }


def _replace_marker(source: str, marker: str, content: str, *, where: str = "") -> str:
    pattern = re.compile(r"(?m)^[ \t]*" + re.escape(marker) + r"[ \t]*\r?$")
    if first := pattern.search(source):
        return pattern.sub(lambda match: content if match.start() == first.start() else "", source)
    if not content:
        return source
    match = re.search(r"\\begin\s*\{\s*document\s*\}", _mask(source))
    if not match or where not in {"before", "after"}:
        raise ValueError("回复信需要完整的 LaTeX document 环境")
    at = match.start() if where == "before" else match.end()
    return source[:at] + "\n" + content + "\n" + source[at:]


def _linked_bibliography(source: str, bibliography: _Bibliography) -> str:
    if not re.search(r"(?m)^[ \t]*" + re.escape(_BIB_END) + r"[ \t]*\r?$", source):
        return source
    preamble = order = book = ""
    if bibliography.libraries:
        preamble = bibliography.biblatex or bibliography.natbib or ""
        if bibliography.biblatex:
            preamble += "\n" + "\n".join(r"\addbibresource{" + name + "}" for name in bibliography.libraries)
            book = r"\printbibliography"
        else:
            names = ",".join(name[:-4] for name in bibliography.libraries)
            book = rf"\bibliographystyle{{{bibliography.style}}}" + "\n" + rf"\bibliography{{{names}}}"
        if bibliography.keys:
            order = r"\nocite{" + ",".join(bibliography.keys) + "}"
    elif bibliography.manual:
        preamble = bibliography.natbib or ""
        book = "\n\n".join(section for _, section in bibliography.manual)
    result = _replace_marker(source, _BIB_PREAMBLE, preamble, where="before")
    result = _replace_marker(result, _BIB_ORDER, order, where="after")
    return _replace_marker(result, _BIB_END, book)


_MANUSCRIPT_XREF = re.compile(r"\\(?:ref|eqref|pageref|autoref|nameref|cref|Cref)\*?\s*\{([^{}\r\n]+)\}")


def _excerpt_reply(source: str) -> str:
    # The letter has its own counters; retain the target labels without inventing numbers.
    masked = _mask(source)
    matches = list(_MANUSCRIPT_XREF.finditer(masked))
    for match in reversed(matches):
        target = _latex_text(match[1])
        source = source[:match.start()] + rf"\texttt{{{target}}}" + source[match.end():]
    if re.search(r"\\(?:documentclass|begin\s*\{document\}|end\s*\{document\}|bibliography|printbibliography)\b", _mask(source)):
        raise ValueError("正文节选的范围包含文档结构命令，请缩小节选")
    return "\\begin{quote}\n\\small\n" + source + "\n\\end{quote}"


def _figure_reply(figure: _Figure) -> str:
    source = figure.source
    for label in reversed(list(_LABEL.finditer(_mask(source)))):
        source = source[:label.start()] + source[label.end():]
    # A double-column figure becomes a regular float in the standalone letter.
    return re.sub(r"(\\(?:begin|end)\s*\{\s*figure)\*(\s*\})", r"\1\2", source)


def resolve_letter(source: str, files: Files, main: str) -> str:
    """Expand live links using the current manuscript snapshot; the source stays unchanged."""
    links = list(_DIRECTIVE.finditer(source))
    has_bibliography = bool(re.search(r"(?m)^[ \t]*" + re.escape(_BIB_END) + r"[ \t]*\r?$", source))
    if not links and not has_bibliography:
        return source
    manuscript = _source_graph(files, main)
    excerpts = [item for path, text in manuscript.items() for item in _anchored_excerpts(path, text)]
    figures = _figures(files, manuscript, main) if any(link[1] == "figure" for link in links) else []
    result = source
    for link in reversed(links):
        kind, key = link.groups()
        if kind == "quote":
            selected = [item for item in excerpts if item.identifier == key]
            if len(selected) != 1:
                raise ValueError(f"回复信中的正文节选 {key} 已失效或重复，请重新选择")
            content = _excerpt_reply(selected[0].text)
        else:
            selected = [figure for figure in figures if figure.label == key]
            if len(selected) != 1 or selected[0].missing_images:
                raise ValueError(f"回复信中的图 {key} 或其图片文件已丢失、重复或未保存")
            content = _figure_reply(selected[0])
        result = result[:link.start()] + content + result[link.end():]
    if has_bibliography:
        result = _linked_bibliography(result, _bibliography(files, manuscript, main, strict=True))
    return result
