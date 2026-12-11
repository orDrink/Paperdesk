"""Local, portable LaTeX template library."""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import io
import json
from pathlib import Path, PurePosixPath
import re
import stat
import threading
from uuid import uuid4
import zipfile
import zlib

from .core import (
    BLANK, ENGINES, MANAGED_IGNORE, MAX_TEMPLATE, MAX_TEXT, MAX_UPLOAD,
    CoreError, Workspace, _atomic_write, _decoded_upload, _is_link, _parts, _string,
)


MANIFEST = "paperdesk-template.json"
BUILTIN = "academic-article"
TEMPLATE_ID = re.compile(r"[0-9a-f]{32}\Z")
MAX_MEMBERS = 1000
MAX_MANIFEST = 32768
TEX_FILES = {
    ".tex", ".ltx", ".cls", ".clo", ".sty", ".def", ".fd", ".bib", ".bst",
    ".bbx", ".cbx", ".dbx", ".lbx", ".ist", ".tikz", ".pgf",
}
IMAGE_FILES = {".png", ".jpg", ".jpeg", ".pdf", ".svg", ".eps"}
FONT_FILES = {".otf", ".ttf", ".tfm", ".vf", ".pfb", ".enc", ".map"}
DATA_FILES = {".csv", ".tsv", ".dat"}
ASSET_FOLDERS = {"assets", "artwork", "fig", "figure", "figures", "figs", "graphics", "image", "images", "plots", "tables"}
EXCLUDED_FOLDERS = {
    "build", "cache", "comments", "config", "configs", "credentials", "dist",
    "logs", "review", "reviews", "revision", "revisions", "secrets", "submission",
    "temp", "tmp", "__macosx", "__pycache__",
}
PRIVATE_NAMES = re.compile(
    r"(?:^|[_.-])(?:credential[s]?|secret[s]?|token[s]?|reviewer-comments|"
    r"review-comments|reply|response-to-reviewers|api-key)(?:$|[_.-])",
    re.I,
)


def _zip_path(name: str) -> tuple[str, ...]:
    parts = name.split("/")
    # Validate even discarded members, without giving application metadata a usable path.
    _parts("/".join("excluded" if part.lower() in {".git", ".paperdesk"} else part for part in parts))
    return tuple(parts)


def _included(path: str, *, from_project: bool = False) -> bool:
    file = PurePosixPath(path)
    folders = {part.casefold() for part in file.parts[:-1]}
    if (any(part.startswith(".") for part in file.parts)
            or folders & EXCLUDED_FOLDERS or PRIVATE_NAMES.search(file.stem)):
        return False
    suffix = file.suffix.lower()
    if (file.stem.casefold() in {"license", "licence", "copying"}
            and suffix in {"", ".txt", ".md"}):
        return True
    if suffix in TEX_FILES or suffix in FONT_FILES:
        return True
    if suffix in IMAGE_FILES:
        return not from_project or suffix != ".pdf" or bool(folders & ASSET_FOLDERS)
    return suffix in DATA_FILES and bool(folders & ASSET_FOLDERS)


def _checked_engine(value: object) -> str:
    engine = _string(value, "编译引擎", 20) or "auto"
    if engine not in ENGINES:
        raise CoreError(400, "请选择受支持的 LaTeX 引擎。")
    return engine


def _entry_file(files: dict[str, bytes], requested: object = None) -> str:
    if requested:
        match = "/".join(_parts(requested))
        candidates = {name.casefold(): name for name in files if name.lower().endswith(".tex")}
        entry = candidates.get(match.casefold())
        if not entry:
            raise CoreError(400, "模板入口须是 ZIP 内的一份 .tex 文件。")
        return entry
    documents = [name for name in sorted(files, key=str.casefold) if name.lower().endswith(".tex")]
    if not documents:
        raise CoreError(400, "模板 ZIP 中没有 .tex 文件。")
    complete = [name for name in documents if re.search(rb"(?m)^[ \t]*\\documentclass\b", files[name])]
    if complete:
        documents = complete
    priorities = {"main.tex": 0, "manuscript.tex": 1, "article.tex": 2}
    return min(documents, key=lambda name: (
        priorities.get(PurePosixPath(name).name.casefold(), 3), name.count("/"), name.casefold(),
    ))


def _choose_archive_entry(files: dict[str, bytes], wrapper: str, requested: str) -> str:
    relative = requested
    if requested and wrapper and requested.casefold().startswith(wrapper.casefold() + "/"):
        relative = requested[len(wrapper) + 1:]
    return _entry_file(files, relative)


def _validate_names(files: dict[str, bytes]) -> None:
    names = {name.casefold() for name in files}
    if len(files) != len(names):
        raise CoreError(400, "模板 ZIP 包含重名路径。")
    for name in names:
        parts = name.split("/")
        if any("/".join(parts[:index]) in names for index in range(1, len(parts))):
            raise CoreError(400, "模板 ZIP 中存在同名文件和目录。")


def _manifest_metadata(content: bytes) -> dict:
    if len(content) > MAX_MANIFEST:
        raise CoreError(400, "模板清单过大。")
    try:
        value = json.loads(content.decode("utf-8"))
    except (ValueError, UnicodeError) as exc:
        raise CoreError(400, "模板清单格式无效。") from exc
    if not isinstance(value, dict) or type(value.get("format")) is not int or value["format"] != 1:
        raise CoreError(400, "不支持该 Paperdesk 模板格式。")
    return value


def _read_zip(payload: bytes | Path, *, include_contents: bool = True) -> tuple[dict[str, bytes], dict, str]:
    try:
        with zipfile.ZipFile(io.BytesIO(payload) if isinstance(payload, bytes) else payload) as archive:
            members = archive.infolist()
            if len(members) > MAX_MEMBERS or sum(member.file_size for member in members) > MAX_TEMPLATE:
                raise CoreError(413, "模板最多包含 1,000 项，解压后最多 160 MB。")
            files: dict[str, bytes] = {}
            manifest: dict = {}
            for member in members:
                if stat.S_ISLNK((member.external_attr >> 16) & 0xFFFF):
                    raise CoreError(400, "模板 ZIP 不能包含符号链接。")
                if getattr(member, "orig_filename", member.filename) != member.filename:
                    raise CoreError(400, "模板 ZIP 包含无效路径。")
                parts = _zip_path(member.filename.removesuffix("/") if member.is_dir() else member.filename)
                if member.is_dir():
                    continue
                name = "/".join(parts)
                if name == MANIFEST:
                    if manifest or member.file_size > MAX_MANIFEST:
                        raise CoreError(400, "模板清单重复或过大。")
                    manifest = _manifest_metadata(archive.read(member))
                elif _included(name):
                    if name in files:
                        raise CoreError(400, "模板 ZIP 包含重名路径。")
                    files[name] = archive.read(member) if include_contents else b""
    except (zipfile.BadZipFile, NotImplementedError, RuntimeError, OSError, EOFError, zlib.error) as exc:
        raise CoreError(400, "模板无法读取，请检查 ZIP 文件。") from exc
    wrapper = ""
    if not manifest and files:
        first = next(iter(files)).split("/")[0]
        if all(name.startswith(first + "/") for name in files):
            files = {name[len(first) + 1:]: content for name, content in files.items()}
            wrapper = first
    _validate_names(files)
    return files, manifest, wrapper


def _record(template_id: str, name: str, description: str, entry: str, engine: str, source: str,
            files: dict[str, bytes], created_at: str = "") -> dict:
    return {
        "id": template_id, "name": name, "description": description, "entry": entry,
        "engine": engine, "source": source, "fileCount": len(files),
        "files": sorted(files, key=str.casefold), "createdAt": created_at,
    }


def _to_zip(files: dict[str, bytes], record: dict | None = None) -> bytes:
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        if record is not None:
            meta = {"format": 1, **{key: record[key] for key in (
                "name", "description", "entry", "engine", "source", "createdAt",
            )}}
            archive.writestr(MANIFEST, json.dumps(meta, ensure_ascii=False, indent=2) + "\n")
        else:
            archive.writestr(".gitignore", MANAGED_IGNORE)
        for path in sorted(files, key=str.casefold):
            archive.writestr(path, files[path])
    if stream.tell() > MAX_UPLOAD:
        raise CoreError(413, "模板 ZIP 最大为 50 MB。")
    return stream.getvalue()


class TemplateLibrary:
    """Version-independent template archives stored outside individual projects."""

    def __init__(self, root: Path):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()

    @staticmethod
    def _builtin() -> tuple[dict, dict[str, bytes]]:
        files = {"main.tex": BLANK.encode("utf-8")}
        return _record(
            BUILTIN, "科研论文 · LaTeX article", "含摘要、引言、方法、结果、讨论与结论的通用论文模板。",
            "main.tex", "pdflatex", "builtin", files,
        ), files

    def _load(self, template_id: str, *, include_contents: bool = True) -> tuple[dict, dict[str, bytes]]:
        if template_id == BUILTIN:
            return self._builtin()
        if not isinstance(template_id, str) or not TEMPLATE_ID.fullmatch(template_id):
            raise CoreError(404, "找不到该模板。")
        path = self.root / f"{template_id}.zip"
        if _is_link(path) or not path.is_file():
            raise CoreError(404, "找不到该模板。")
        if path.stat().st_size > MAX_UPLOAD:
            raise CoreError(413, "模板 ZIP 最大为 50 MB。")
        files, manifest, _ = _read_zip(path, include_contents=include_contents)
        if not manifest:
            raise CoreError(409, "模板清单缺失，请重新导入。")
        entry = _entry_file(files, manifest.get("entry"))
        source = manifest.get("source")
        return _record(
            template_id, _string(manifest.get("name"), "模板名称", 120) or "LaTeX 模板",
            _string(manifest.get("description"), "模板说明", 1000), entry,
            _checked_engine(manifest.get("engine")), source if source in ("imported", "project") else "imported",
            files, _string(manifest.get("createdAt"), "创建时间", 40),
        ), files

    def list(self) -> list[dict]:
        with self._lock:
            result = [self._builtin()[0]]
            for path in self.root.glob("*.zip"):
                try:
                    result.append(self._load(path.stem, include_contents=False)[0])
                except CoreError:
                    continue
            return result[:1] + sorted(result[1:], key=lambda item: item["createdAt"], reverse=True)

    def detail(self, template_id: str) -> dict:
        with self._lock:
            return self._load(template_id, include_contents=False)[0]

    def _store(self, name: str, description: str, entry: str, engine: str, source: str,
               files: dict[str, bytes]) -> dict:
        if (len(files) + 1 > MAX_MEMBERS or sum(map(len, files.values())) + MAX_MANIFEST > MAX_TEMPLATE):
            raise CoreError(413, "模板最多包含 1,000 项，解压后最多 160 MB。")
        _validate_names(files)
        if len(files[entry]) > MAX_TEXT:
            raise CoreError(413, "模板入口文件不能超过 4 MB。")
        with self._lock:
            template_id = uuid4().hex
            created_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
            record = _record(template_id, name, description, entry, engine, source, files, created_at)
            _atomic_write(self.root / f"{template_id}.zip", _to_zip(files, record))
            return record

    def import_zip(self, *, name: str = "", archive: str, description: str = "",
                   entry: str = "", engine: str = "") -> dict:
        files, manifest, wrapper = _read_zip(_decoded_upload(archive))
        title = _string(name or manifest.get("name"), "模板名称", 120) or "LaTeX 模板"
        summary = _string(description or manifest.get("description"), "模板说明", 1000)
        requested = _string(entry or manifest.get("entry"), "模板入口", 800)
        return self._store(
            title, summary, _choose_archive_entry(files, wrapper, requested),
            _checked_engine(engine or manifest.get("engine")), "imported", files,
        )

    def save_project(self, workspace: Workspace, project_id: str, *, name: str = "",
                     description: str = "", include_contents: bool = False,
                     paths: list[str] | None = None) -> dict:
        if type(include_contents) is not bool:
            raise CoreError(400, "是否包含项目内容应为布尔值。")
        summary = _string(description, "模板说明", 1000)
        with workspace._lock:
            result = workspace.dispatch("GET", ["projects", project_id], {})
            project = result["project"]
            entry = project["entry"]
            title = _string(name, "模板名称", 120) or (project["name"] + " 模板")[:120]
            if not include_contents:
                # Preserve the project entry path and use a fresh manuscript body.
                return self._store(title, summary, _entry_file({entry: BLANK.encode("utf-8")}, entry),
                                   "pdflatex", "project", {entry: BLANK.encode("utf-8")})
            candidates = {item["path"] for item in result["files"] if _included(item["path"], from_project=True)}
            if paths is not None:
                if not isinstance(paths, list) or any(not isinstance(path, str) for path in paths):
                    raise CoreError(400, "请选择有效的项目文件列表。")
                selected = set(paths) | {entry}
                if selected - candidates:
                    raise CoreError(400, "所选项目文件不适用于模板导出。")
                candidates = selected
            if entry not in candidates:
                raise CoreError(400, "项目入口不适用于模板导出。")
            files: dict[str, bytes] = {}
            total = 0
            for path in sorted(candidates, key=str.casefold):
                file = workspace.file_path(project_id, path)
                total += file.stat().st_size
                if total > MAX_TEMPLATE or len(files) + 2 > MAX_MEMBERS:
                    raise CoreError(413, "项目模板过大，请缩小导出范围。")
                files[path] = file.read_bytes()
        return self._store(title, summary, entry, _checked_engine(project.get("engine")), "project", files)

    def archive(self, template_id: str) -> tuple[bytes, str]:
        with self._lock:
            record, files = self._load(template_id)
            filename = re.sub(r'[<>:"/\\|?*]+', "-", record["name"]).rstrip(". ") or "Paperdesk 模板"
            return _to_zip(files, record), f"Paperdesk-{filename}.zip"

    def project_args(self, template_id: str, name: str = "") -> dict:
        with self._lock:
            record, files = self._load(template_id)
            return {
                "kind": "template", "name": _string(name, "项目名称", 120) or record["name"],
                "entry": record["entry"], "engine": record["engine"],
                "archive": base64.b64encode(_to_zip(files)).decode("ascii"),
            }
