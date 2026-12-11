"""Managed LaTeX projects, Git handoffs and review records."""

from __future__ import annotations

import base64
import binascii
from datetime import datetime, timezone
import difflib
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import tempfile
import threading
from typing import TYPE_CHECKING
from urllib.parse import urlsplit
from uuid import uuid4
import zipfile

if TYPE_CHECKING:
    from .preferences import Preferences


TEXT_SUFFIXES = set(".tex .bib .cls .sty .bst .dtx .ins .ltx .bbx .cbx .lbx .def .cfg .latexmkrc .md .txt .csv .tsv .json .yaml .yml .toml .svg .xml .rst .py .r .m .jl .sh .dat .tikz .pgf .log".split())
TEXT_FILENAMES = {".gitignore", ".gitattributes", ".latexmkrc", "latexmkrc", "license", "readme", "makefile"}
ENGINES = {"auto", "pdflatex", "xelatex", "lualatex", "tectonic"}
MAX_TEXT = 4 * 1024 * 1024
MAX_UPLOAD = 50 * 1024 * 1024
MAX_TEMPLATE = 160 * 1024 * 1024
PROJECT_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,79}\Z")
VALID_REF = re.compile(r"(?:HEAD(?:~[0-9]{1,5})?|[0-9a-fA-F]{7,64})\Z")
BAD_WINDOWS = re.compile(r"(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)", re.I)
SEED = Path(__file__).parent / "seed"
DEMO_ID = "electrothermal-charging"
DEMO_NAME = "快充与电热约束"
HISTORY_LIMIT = 35
MAX_COMMIT_DIFF = 512 * 1024
VERSIONED_METADATA = ("project.json", "review.json")
COMMIT_FORMAT = "%H%x1f%h%x1f%an%x1f%aI%x1f%s"
MANAGED_IGNORE = "/.paperdesk/build/\n__pycache__/\n*.aux\n*.blg\n*.fdb_latexmk\n*.fls\n*.log\n*.out\n*.synctex.gz\n*.toc\n"
BLANK = r"""\documentclass[11pt]{article}
\usepackage{graphicx}
\usepackage{amsmath}
\title{Untitled manuscript}
\author{Author names}
\date{}

\begin{document}
\maketitle

\begin{abstract}
Summarize the research question, approach, key results, and conclusion.
\end{abstract}

\section{Introduction}
Introduce the research question and the contribution of this study.

\section{Methods}
Describe the materials, methods, and analysis.

\section{Results and discussion}
Present the evidence and discuss its implications.

\section{Conclusions}
State the main conclusions and their scope.

\end{document}
"""


class CoreError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _string(value: object, label: str, maximum: int, default: str = "", *, strip: bool = True) -> str:
    if value is None:
        return default
    if not isinstance(value, str) or len(value) > maximum or "\0" in value:
        raise CoreError(400, f"{label}格式无效或超过长度限制。")
    return value.strip() if strip else value


def _is_link(path: Path) -> bool:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def _parts(value: object) -> tuple[str, ...]:
    path = _string(value, "路径", 800)
    parts = tuple(path.split("/"))
    for name in parts:
        if (not name or name in {".", ".."} or name != name.rstrip(". ")
                or len(name) > 180 or name.lower() in {".git", ".paperdesk"}
                or BAD_WINDOWS.match(name)
                or any(char in name for char in '\\:<>"|?*')
                or any(ord(char) < 32 for char in name)):
            raise CoreError(400, "项目路径无效，请使用项目内的相对路径。")
    return parts


def _contained(project: Path, parts: tuple[str, ...]) -> Path:
    target = project
    for part in parts:
        target /= part
        if _is_link(target):
            raise CoreError(400, "项目文件不能通过符号链接访问。")
    if not target.resolve().is_relative_to(project):
        raise CoreError(400, "路径必须位于项目目录内。")
    return target


def _atomic_write(path: Path, content: bytes):
    if path.exists() and not path.is_file():
        raise CoreError(409, "目标路径已被目录占用。")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".paperdesk-{uuid4().hex}.tmp")
    try:
        temporary.write_bytes(content)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def _sha(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def _text(content: bytes) -> str:
    if len(content) > MAX_TEXT or b"\0" in content:
        raise CoreError(415, "在线编辑支持 4 MB 以内的 UTF-8 文本文件。")
    try:
        return content.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
    except UnicodeDecodeError as exc:
        raise CoreError(415, "该文件不是 UTF-8 文本。") from exc


def _is_text(path: Path) -> bool:
    return path.suffix.lower() in TEXT_SUFFIXES or path.name.lower() in TEXT_FILENAMES


def _decoded_upload(value: object) -> bytes:
    if not isinstance(value, str) or len(value) > 4 * ((MAX_UPLOAD + 2) // 3):
        raise CoreError(413, "单次上传最大 50 MB。")
    try:
        content = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise CoreError(400, "上传内容无效。") from exc
    if len(content) > MAX_UPLOAD:
        raise CoreError(413, "单次上传最大 50 MB。")
    return content


def _remote_url(value: object) -> str:
    remote = _string(value, "远程仓库地址", 600)
    # GitHub supports both common forms; scp-like URLs use a fixed Git account.
    if re.fullmatch(r"git@[A-Za-z0-9.-]+:[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)+", remote):
        return remote
    try:
        url = urlsplit(remote)
        port = url.port
    except ValueError as exc:
        raise CoreError(400, "无法识别远程仓库地址。") from exc
    if (url.scheme in {"https", "ssh"} and url.hostname and not url.password
            and (url.username is None or url.scheme == "ssh" and url.username == "git")
            and not url.query and not url.fragment and (port is None or 0 < port <= 65535)
            and re.fullmatch(r"/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)+/?", url.path)
            and not any(char.isspace() for char in remote)):
        return remote
    raise CoreError(400, "请输入不含凭据的 HTTPS 或 Git SSH 仓库地址。")


def _query(query: dict, key: str, default: str = "") -> str:
    value = query.get(key, default)
    return value[0] if isinstance(value, list) and value else value


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _commit_record(value: str) -> dict:
    values = value.rstrip("\r\n").split("\x1f", 4)
    return dict(zip(("id", "short", "author", "date", "subject"), values)) if len(values) == 5 else {}


class Workspace:
    def __init__(self, root: Path, preferences: Preferences | None = None):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.preferences = preferences
        self._lock = threading.RLock()

    def project_dir(self, project_id: str) -> Path:
        if not isinstance(project_id, str) or not PROJECT_ID.fullmatch(project_id):
            raise CoreError(404, "找不到该论文项目。")
        project = self.root / project_id
        if _is_link(project) or not project.is_dir():
            raise CoreError(404, "找不到该论文项目。")
        return project

    def file_path(self, project_id: str, path: str) -> Path:
        return _contained(self.project_dir(project_id), _parts(path))

    def _metadata_path(self, project: Path, name: str) -> Path:
        return _contained(project, (".paperdesk", name))

    def _read_json(self, project: Path, name: str) -> dict:
        return self._read_json_file(self._metadata_path(project, name))

    def _read_json_file(self, file: Path) -> dict:
        if not file.exists():
            return {}
        try:
            value = json.loads(file.read_text(encoding="utf-8"))
            if isinstance(value, dict):
                return value
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise CoreError(409, f"项目元数据 {file.name} 无法读取。") from exc
        raise CoreError(409, f"项目元数据 {file.name} 格式不正确。")

    def _write_json(self, project: Path, name: str, data: dict):
        self._write_json_file(self._metadata_path(project, name), data)

    def _write_json_file(self, file: Path, data: dict):
        _atomic_write(file, (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))

    def _clone_config_path(self, project: Path) -> Path:
        return _contained(project, (".git", "paperdesk-project.json"))

    def _review(self, project: Path) -> dict:
        return self._read_json(project, "review.json")

    def _review_author(self, value: str | None) -> str:
        default = self.preferences.author() if self.preferences else {}
        return (_string(value, "审阅者", 120) or default.get("displayName")
                or default.get("name") or "本地作者")

    def _git(self, project: Path, *args: str, check: bool = True, timeout: int = 30,
             stdout_limit: int | None = None, credential_remote: str = ""):
        if _is_link(project / ".git"):
            raise CoreError(400, "Git 元数据不能通过符号链接访问。")
        env = {key: value for key, value in os.environ.items() if key not in {
            "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_NAMESPACE"
        }}
        env.update(GIT_TERMINAL_PROMPT="0", GIT_LITERAL_PATHSPECS="1")
        uses_pat = bool(credential_remote and self.preferences and self.preferences.git_environment(credential_remote, env))
        command = ["git", "-c", f"safe.directory={project.as_posix()}",
                   "-c", "core.hooksPath=/dev/null", "-c", "core.quotepath=false",
                   "-c", "protocol.file.allow=never", "-c", "protocol.ext.allow=never", *args]
        options = {"cwd": project, "env": env, "timeout": timeout,
                   "creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}
        try:
            if stdout_limit is None:
                result = subprocess.run(command, capture_output=True, **options)
            else:
                with tempfile.TemporaryFile() as output:
                    result = subprocess.run(command, stdout=output, stderr=subprocess.PIPE, **options)
                    output.seek(0)
                    result.stdout = output.read(stdout_limit + 1)
        except FileNotFoundError as exc:
            raise CoreError(503, "未找到 Git，请安装 Git 后重试。") from exc
        except subprocess.TimeoutExpired as exc:
            raise CoreError(504, "Git 操作超时，请检查网络或仓库状态。") from exc
        if check and result.returncode:
            if uses_pat:
                raise CoreError(409, "GitHub HTTPS 操作失败。请检查令牌权限、目标仓库和网络。")
            detail = (result.stderr or result.stdout).decode("utf-8", errors="replace").strip()
            raise CoreError(409, detail[:2500] or "Git 操作失败。")
        return result

    def _git_initialized(self, project: Path) -> bool:
        return (project / ".git").is_dir() and not _is_link(project / ".git")

    def _remote(self, project: Path, *, push: bool = False) -> str:
        if not self._git_initialized(project) or not shutil.which("git"):
            return ""
        operation = ["remote", "get-url", "--push" if push else "--all", "origin"]
        result = self._git(project, *operation, check=False)
        if result.returncode:
            return ""
        try:
            remote, *_ = result.stdout.decode("utf-8", errors="replace").strip().split("\n")
            return _remote_url(remote.strip())
        except CoreError:
            return ""

    def descriptor(self, project_id: str) -> dict:
        project = self.project_dir(project_id)
        meta = self._read_json(project, "project.json")
        if self._git_initialized(project):
            local = self._read_json_file(self._clone_config_path(project))
            meta = {**local.get("defaults", {}), **meta, **local.get("overrides", {})}
        return {
            "id": project_id,
            "name": meta.get("name") or project_id,
            "entry": meta.get("entry") or "main.tex",
            "engine": meta.get("engine") or "pdflatex",
            "remote": self._remote(project),
            "baseline": self._review(project).get("baseline", ""),
        }

    def list_projects(self) -> list[dict]:
        projects = []
        for child in sorted(self.root.iterdir(), key=lambda item: (item.name != DEMO_ID, item.name.lower())):
            if PROJECT_ID.fullmatch(child.name) and child.is_dir() and not _is_link(child):
                try:
                    projects.append(self.descriptor(child.name))
                except CoreError:
                    projects.append({"id": child.name, "name": child.name, "entry": "main.tex",
                                     "engine": "pdflatex", "remote": "", "baseline": ""})
        return projects

    def _files(self, project: Path) -> list[dict]:
        files = []
        for directory, subdirs, names in os.walk(project):
            current = Path(directory)
            subdirs[:] = [name for name in subdirs if name.lower() not in {
                ".git", ".paperdesk", "__pycache__"
            } and not _is_link(current / name)]
            for name in names:
                file = current / name
                if (name.startswith(".paperdesk-") or name.lower() in {".git", ".paperdesk"}
                        or _is_link(file) or not file.is_file()):
                    continue
                path = file.relative_to(project).as_posix()
                try:
                    _parts(path)
                except CoreError:
                    continue
                size = file.stat().st_size
                files.append({"path": path, "size": size,
                              "type": "text" if _is_text(file) and size <= MAX_TEXT else "asset"})
        return sorted(files, key=lambda item: item["path"].casefold())

    def _entry(self, target: Path, requested: object = None) -> str:
        if requested:
            parts = _parts(requested)
            entry = _contained(target, parts)
            if entry.is_file() and entry.suffix.lower() == ".tex":
                return PurePosixPath(*parts).as_posix()
            raise CoreError(400, "指定入口必须是项目内现有的 .tex 文件。")
        documents = [item["path"] for item in self._files(target)
                     if item["path"].lower().endswith(".tex") and item["type"] == "text"]
        for name in ("main.tex", "manuscript.tex", "article.tex"):
            if name in documents:
                return name
        for name in documents:
            candidate = _contained(target, _parts(name))
            if b"\\documentclass" in candidate.read_bytes():
                return name
        if documents:
            return documents[0]
        raise CoreError(400, "未找到 .tex 文件，请选择含 LaTeX 稿件的模板或仓库。")

    def _install_ignore(self, project: Path):
        ignore = _contained(project, (".gitignore",))
        if not ignore.exists():
            _atomic_write(ignore, MANAGED_IGNORE.encode("utf-8"))
        else:
            existing = ignore.read_bytes()
            if b"/.paperdesk/build/" not in existing.splitlines():
                addition = b"\n" if existing and not existing.endswith(b"\n") else b""
                _atomic_write(ignore, existing + addition + b"/.paperdesk/build/\n")

    def _install_clone_exclude(self, project: Path):
        exclude = _contained(project, (".git", "info", "exclude"))
        existing = exclude.read_bytes() if exclude.exists() else b""
        rule = b"/.paperdesk/build/"
        if rule not in existing.splitlines():
            addition = b"\n" if existing and not existing.endswith(b"\n") else b""
            _atomic_write(exclude, existing + addition + rule + b"\n")

    def _metadata_paths(self, project: Path) -> list[str]:
        return [f".paperdesk/{name}" for name in VERSIONED_METADATA
                if self._metadata_path(project, name).is_file()]

    def _stage(self, project: Path):
        self._git(project, "add", "--all", "--", ".")
        metadata = self._metadata_paths(project)
        if metadata:
            self._git(project, "add", "--force", "--", *metadata)

    def _install_template(self, target: Path, payload: object):
        try:
            with zipfile.ZipFile(io.BytesIO(_decoded_upload(payload))) as archive:
                members = [member for member in archive.infolist() if not member.is_dir()]
                if (len(members) > 1000 or sum(member.file_size for member in members) > MAX_TEMPLATE):
                    raise CoreError(413, "模板解压后最多包含 1,000 个文件和 160 MB 数据。")
                entries = []
                for member in members:
                    if stat.S_ISLNK((member.external_attr >> 16) & 0xFFFF):
                        raise CoreError(400, "模板 ZIP 不能包含符号链接。")
                    parts = _parts(member.filename)
                    if parts[0] != "__MACOSX" and parts[-1] != ".DS_Store":
                        entries.append((member, parts))
                if entries and all(len(parts) > 1 and parts[0] == entries[0][1][0] for _, parts in entries):
                    entries = [(member, parts[1:]) for member, parts in entries]
                names: set[str] = set()
                for member, parts in entries:
                    relative = "/".join(parts).casefold()
                    if relative in names:
                        raise CoreError(400, "模板 ZIP 包含重复路径。")
                    names.add(relative)
                    location = _contained(target, parts)
                    _atomic_write(location, archive.read(member))
        except (zipfile.BadZipFile, NotImplementedError, RuntimeError, OSError) as exc:
            raise CoreError(400, "模板无法解压，请检查 ZIP 内容与路径。") from exc

    def _discard(self, target: Path):
        if target.exists() and not _is_link(target) and target.resolve().parent == self.root:
            shutil.rmtree(target)

    def ensure_demo(self) -> dict:
        with self._lock:
            if (self.root / DEMO_ID).exists():
                return self.descriptor(DEMO_ID)
            return self._create({"kind": "demo", "name": DEMO_NAME}, project_id=DEMO_ID)

    def _create(self, data: dict, project_id: str | None = None) -> dict:
        kind = _string(data.get("kind"), "项目类型", 20, "blank")
        if kind not in {"blank", "demo", "template", "clone"}:
            raise CoreError(400, "项目类型无效。")
        remote = _remote_url(data.get("remote")) if kind == "clone" else ""
        fallback = remote.rstrip("/").rsplit("/", 1)[-1].removesuffix(".git") if remote else "新论文"
        if kind == "demo":
            fallback = DEMO_NAME
        name = _string(data.get("name"), "项目名称", 120) or fallback
        engine = _string(data.get("engine"), "LaTeX 引擎", 20)
        if engine and engine not in ENGINES:
            raise CoreError(400, "请选择受支持的 LaTeX 引擎。")
        slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:50] or "paper"
        identifier = project_id or f"{slug}-{uuid4().hex[:6]}"
        target = self.root / identifier
        target.mkdir()
        try:
            if kind == "clone":
                self._git(target, "clone", "--no-recurse-submodules", "--", remote, ".", timeout=90,
                          credential_remote=remote)
            if kind == "template":
                self._install_template(target, data.get("archive"))
            if kind == "blank":
                _atomic_write(target / "main.tex", BLANK.encode("utf-8"))
            if kind == "demo":
                for source in SEED.rglob("*"):
                    if source.is_file():
                        _atomic_write(target / source.relative_to(SEED), source.read_bytes())

            meta = self._read_json(target, "project.json")
            explicit_entry = data.get("entry")
            entry = self._entry(target, explicit_entry or meta.get("entry"))
            default_engine = self.preferences.default_engine() if self.preferences else "pdflatex"
            if kind == "clone":
                overrides = {"name": name} if data.get("name") else {}
                if explicit_entry:
                    overrides["entry"] = entry
                if engine:
                    overrides["engine"] = engine
                self._write_json_file(self._clone_config_path(target), {
                    "defaults": {"name": name, "entry": entry, "engine": default_engine},
                    "overrides": overrides,
                })
                self._install_clone_exclude(target)
            else:
                self._write_json(target, "project.json", {
                    "name": name, "entry": entry, "engine": engine or meta.get("engine") or default_engine,
                })
                self._install_ignore(target)
            if kind != "clone" and shutil.which("git"):
                self._git(target, "init", "-b", "main")
                self._stage(target)
                self._git(target, "-c", "user.name=Paperdesk", "-c", "user.email=paperdesk@example.invalid",
                          "-c", "commit.gpgsign=false", "commit", "-m", "Initialize manuscript project")
            if kind == "demo":
                self._finish_demo(identifier, entry)
            return self.descriptor(identifier)
        except BaseException:
            self._discard(target)
            raise

    def _finish_demo(self, project_id: str, entry: str):
        project = self.project_dir(project_id)
        if self._git_initialized(project):
            self._write_json(project, "review.json", {"baseline": self._resolve_ref(project, "HEAD")})
        manuscript = self.read_file(project_id, entry)
        new_text = manuscript["text"].replace(
            "The protocol ends at 80\\% state of charge.",
            "The protocol ends at 80\\% state of charge; charging time is measured from 10\\% state of charge."
        )
        self.save_file(project_id, {**manuscript, "text": new_text})
        lines = new_text.split("\n")
        for number, line in enumerate(lines, 1):
            if line.startswith("The protocol ends at 80"):
                self._add_comment(project_id, {"path": entry, "line": number, "quote": line,
                    "body": "补充 10% 至 80% SOC 的计时口径后，请同步核对图注和投稿 Highlights。",
                    "author": "合作者", "kind": "mark"})
            if line.startswith("All parameters in this demonstration"):
                self._add_comment(project_id, {"path": entry, "line": number, "quote": line,
                    "body": "正式用于投稿前，请将本段的演示参数替换为实测数据或可追溯的模型参数。",
                    "author": "课题组", "kind": "comment"})
            if line.startswith("The maximum simulated temperature"):
                self._add_revision(project_id, {"path": entry, "line": number, "original": line,
                    "replacement": line.replace("maximum simulated temperature", "simulated peak temperature"),
                    "body": "统一结果段和图注中的峰值温度术语。", "author": "课题组"})

    def read_file(self, project_id: str, path: str) -> dict:
        file = self.file_path(project_id, path)
        if not file.is_file():
            raise CoreError(404, "找不到该文件。")
        if not _is_text(file) or file.stat().st_size > MAX_TEXT:
            raise CoreError(415, "该文件请使用素材预览或下载。")
        raw = file.read_bytes()
        return {"path": PurePosixPath(*_parts(path)).as_posix(), "text": _text(raw), "version": _sha(raw)}

    def save_file(self, project_id: str, data: dict) -> dict:
        with self._lock:
            filename = data.get("path")
            file = self.file_path(project_id, filename)
            if not _is_text(file):
                raise CoreError(415, "该扩展名不支持文本编辑，请通过素材上传。")
            if not isinstance(data.get("text"), str):
                raise CoreError(400, "请提供要保存的文本。")
            content = _string(data["text"], "文本", MAX_TEXT, strip=False).encode("utf-8")
            if len(content) > MAX_TEXT:
                raise CoreError(413, "文本文件最大 4 MB。")
            version = data.get("version")
            if version is not None and (not file.is_file() or self.read_file(project_id, filename)["version"] != version):
                raise CoreError(409, "文件已有其他修改，请刷新并核对差异后再保存。")
            _atomic_write(file, content)
            return self.read_file(project_id, filename)

    def _asset(self, project_id: str, data: dict) -> dict:
        path = data.get("path")
        file = self.file_path(project_id, path)
        if file.exists() and data.get("overwrite") is not True:
            raise CoreError(409, "已有同名项目文件。")
        content = _decoded_upload(data.get("content"))
        _atomic_write(file, content)
        return {"path": PurePosixPath(*_parts(path)).as_posix(), "size": len(content)}

    def _pending(self, project: Path) -> list[dict]:
        raw = self._git(project, "status", "--porcelain=v1", "-z", "--untracked-files=all").stdout
        entries = iter(raw.decode("utf-8", "replace").split("\0"))
        changes = []
        for entry in entries:
            if not entry:
                continue
            status = entry[:2]
            change = {"path": entry[3:], "status": status.strip()}
            if "R" in status or "C" in status:
                change["oldPath"] = next(entries, "")
            changes.append(change)
        metadata = self._metadata_paths(project)
        if metadata:
            ignored = self._git(project, "ls-files", "--others", "--ignored", "--exclude-standard",
                                "-z", "--", *metadata).stdout.decode("utf-8", "replace")
            changes.extend({"path": path, "status": "??"} for path in ignored.split("\0") if path)
        return changes

    def _git_state(self, project: Path, offset: int = 0) -> dict:
        state = {"available": bool(shutil.which("git")), "initialized": self._git_initialized(project),
                 "branch": "", "changes": [], "commits": [], "remote": "", "ahead": None, "behind": None,
                 "historyOffset": offset, "historyLimit": HISTORY_LIMIT, "hasMore": False,
                 "baseline": self._review(project).get("baseline", "")}
        if not (state["available"] and state["initialized"]):
            return state
        state["remote"] = self._remote(project)
        state["branch"] = self._git(project, "branch", "--show-current").stdout.decode("utf-8", "replace").strip()
        state["changes"] = self._pending(project)
        if state["remote"] and state["branch"]:
            tracking = self._git(project, "rev-list", "--left-right", "--count", "HEAD...@{upstream}",
                                 check=False)
            if not tracking.returncode:
                state["ahead"], state["behind"] = map(int, tracking.stdout.split())
        log = self._git(project, "log", "-n", str(HISTORY_LIMIT + 1), f"--skip={offset}", "-z",
                        f"--format={COMMIT_FORMAT}", check=False)
        if log.returncode == 0:
            values = log.stdout.decode("utf-8", "replace").strip("\0").split("\0")
            commits = [entry for value in values if (entry := _commit_record(value))]
            state["commits"] = commits[:HISTORY_LIMIT]
            state["hasMore"] = len(commits) > HISTORY_LIMIT
        return state

    def _resolve_ref(self, project: Path, base: object) -> str:
        ref = _string(base, "比较版本", 80, "HEAD")
        if ref == "baseline":
            ref = self._review(project).get("baseline") or "HEAD"
        if not isinstance(ref, str) or not VALID_REF.fullmatch(ref):
            raise CoreError(400, "请选择 HEAD、审阅基准或提交版本。")
        result = self._git(project, "rev-parse", "--verify", "--end-of-options", f"{ref}^{{commit}}", check=False)
        if result.returncode:
            raise CoreError(404, "找不到所选的 Git 版本。")
        return result.stdout.decode("ascii").strip()

    def _diff(self, project_id: str, path: str, base: str) -> dict:
        project = self.project_dir(project_id)
        ref = self._resolve_ref(project, base)
        if not path:
            diff = self._git(project, "diff", "--no-ext-diff", "--no-textconv", ref, "--").stdout
            return {"path": "", "base": ref, "diff": diff.decode("utf-8", "replace"), "before": "", "after": ""}
        filename = self.file_path(project_id, path)
        normalized_path = filename.relative_to(project).as_posix()
        old = self._git(project, "show", f"{ref}:{normalized_path}", check=False)
        before = _text(old.stdout) if old.returncode == 0 else ""
        after = self.read_file(project_id, path)["text"] if filename.is_file() else ""
        diff = "\n".join(difflib.unified_diff(before.split("\n"), after.split("\n"),
                                          f"a/{normalized_path}", f"b/{normalized_path}", lineterm=""))
        return {"path": normalized_path, "base": ref, "diff": diff, "before": before, "after": after}

    def _show_commit(self, project_id: str, ref: str) -> dict:
        project = self.project_dir(project_id)
        commit = self._resolve_ref(project, ref)
        info = self._git(project, "show", "-s", f"--format={COMMIT_FORMAT}", commit, "--").stdout
        patch = self._git(project, "show", "-m", "--first-parent", "--format=", "--patch", "--no-color",
                          "--no-ext-diff", "--no-textconv", commit, "--",
                          stdout_limit=MAX_COMMIT_DIFF).stdout
        truncated = len(patch) > MAX_COMMIT_DIFF
        diff = patch[:MAX_COMMIT_DIFF]
        if truncated and b"\n" in diff:
            diff = diff.rsplit(b"\n", 1)[0]
        return {"commit": _commit_record(info.decode("utf-8", "replace")),
                "diff": diff.decode("utf-8", "replace"), "truncated": truncated}

    def _git_action(self, project_id: str, data: dict) -> dict:
        project = self.project_dir(project_id)
        action = data.get("action")
        if action == "init":
            if not self._git_initialized(project):
                self._git(project, "init", "-b", "main")
            return self._git_state(project)
        if not self._git_initialized(project):
            raise CoreError(409, "请先初始化 Git。")
        if action == "commit":
            message = _string(data.get("message"), "提交说明", 1500)
            if not message:
                raise CoreError(400, "请输入提交说明。")
            flags = []
            author = self.preferences.author() if self.preferences else {}
            for field, git_key, preference_key in [("authorName", "user.name", "name"), ("authorEmail", "user.email", "email")]:
                value = _string(data.get(field) or author.get(preference_key), "提交者信息", 180)
                if value and ("\n" in value or "\r" in value):
                    raise CoreError(400, "提交者信息只能包含一行。")
                if value:
                    flags.extend(["-c", f"{git_key}={value}"])
            self._git(project, *flags, "var", "GIT_AUTHOR_IDENT")
            self._stage(project)
            self._git(project, *flags, "commit", "-m", message)
        elif action == "remote":
            remote = _remote_url(data.get("remote"))
            configured = self._git(project, "remote", "get-url", "origin", check=False)
            operation = "set-url" if configured.returncode == 0 else "add"
            self._git(project, "remote", operation, "origin", remote)
        elif action in {"pull", "push"}:
            remote = self._remote(project, push=action == "push")
            if not remote:
                raise CoreError(400, "请先填写远程 Git 仓库地址。")
            branch = self._git(project, "branch", "--show-current").stdout.decode("utf-8", "replace").strip()
            if not branch:
                raise CoreError(409, "当前未检出可协作的分支。")
            if action == "pull":
                if self._pending(project):
                    raise CoreError(409, "请先提交工作区的修改，再拉取协作者版本。")
                self._git(project, "pull", "--ff-only", "--no-recurse-submodules", "origin", branch, timeout=90,
                          credential_remote=remote)
            else:
                self._git(project, "push", "--recurse-submodules=no", "-u", "origin",
                          f"HEAD:refs/heads/{branch}", timeout=90, credential_remote=remote)
        elif action == "baseline":
            review = self._review(project)
            review["baseline"] = self._resolve_ref(project, data.get("base") or "HEAD")
            self._write_json(project, "review.json", review)
        elif action == "revert-file":
            path = data.get("path")
            filename = self.file_path(project_id, path)
            if not _is_text(filename):
                raise CoreError(415, "恢复操作支持文本文件。")
            ref = self._resolve_ref(project, data.get("base") or "HEAD")
            blob = self._git(project, "show", f"{ref}:{filename.relative_to(project).as_posix()}", check=False)
            if blob.returncode:
                raise CoreError(404, "所选版本没有该文件。")
            _text(blob.stdout)
            _atomic_write(filename, blob.stdout)
        else:
            raise CoreError(400, "不支持的 Git 操作。")
        return self._git_state(project)

    def _anchor(self, project_id: str, data: dict) -> tuple[dict, list[str], int, int]:
        file = self.read_file(project_id, data.get("path"))
        lines = file["text"].split("\n")
        first = data.get("line", 1)
        last = data.get("endLine", first)
        if (type(first) is not int or type(last) is not int or not 1 <= first <= last <= len(lines)):
            raise CoreError(400, "请指定文件内有效的行号范围。")
        return file, lines, first, last

    def _records(self, project_id: str, key: str) -> dict:
        review = self._review(self.project_dir(project_id))
        records = review.get(key, [])
        if not isinstance(records, list):
            raise CoreError(409, "审阅记录格式无效。")
        return {key: records}

    def _add_comment(self, project_id: str, data: dict) -> dict:
        file, lines, first, last = self._anchor(project_id, data)
        body = _string(data.get("body"), "批注", 5000)
        kind = _string(data.get("kind"), "批注类型", 15, "comment")
        if not body or kind not in {"comment", "mark"}:
            raise CoreError(400, "请输入批注或标记内容。")
        project = self.project_dir(project_id)
        review = self._review(project)
        comments = self._records(project_id, "comments")["comments"]
        comments.append({"id": uuid4().hex, "path": file["path"], "line": first, "endLine": last,
                         "quote": _string(data.get("quote"), "引用", 5000, "\n".join(lines[first - 1:last])[:5000]),
                         "body": body, "author": self._review_author(data.get("author")),
                         "kind": kind, "resolved": False, "createdAt": _now()})
        review["comments"] = comments
        self._write_json(project, "review.json", review)
        return {"comments": comments}

    def _change_comment(self, project_id: str, data: dict) -> dict:
        project = self.project_dir(project_id)
        review = self._review(project)
        comments = self._records(project_id, "comments")["comments"]
        for comment in comments:
            if comment["id"] != data.get("id"):
                continue
            updated = dict(comment)
            if "resolved" in data:
                if not isinstance(data["resolved"], bool):
                    raise CoreError(400, "批注解决状态无效。")
                updated["resolved"] = data["resolved"]
            if "body" in data:
                updated["body"] = _string(data["body"], "批注", 5000)
                if not updated["body"]:
                    raise CoreError(400, "请输入批注或标记内容。")
            if "kind" in data:
                updated["kind"] = _string(data["kind"], "批注类型", 15)
                if updated["kind"] not in {"comment", "mark"}:
                    raise CoreError(400, "批注类型无效。")
            if any(updated.get(key) != comment.get(key) for key in ("body", "kind")):
                updated["updatedAt"] = _now()
            if updated != comment:
                comment.update(updated)
                review["comments"] = comments
                self._write_json(project, "review.json", review)
            return {"comments": comments}
        raise CoreError(404, "找不到该批注。")

    def _add_revision(self, project_id: str, data: dict) -> dict:
        file, lines, first, last = self._anchor(project_id, data)
        original = "\n".join(lines[first - 1:last])
        submitted = _string(data.get("original"), "原文", 200_000, original, strip=False)
        if submitted != original:
            raise CoreError(409, "选区原文已经变化，请重新选择修改范围。")
        replacement = data.get("replacement")
        if not isinstance(replacement, str):
            raise CoreError(400, "请提供替换文字。")
        replacement = _string(replacement, "替换文字", 200_000, strip=False).replace("\r\n", "\n").replace("\r", "\n")
        if original == replacement:
            raise CoreError(400, "建议修改的内容与原文相同。")
        project = self.project_dir(project_id)
        review = self._review(project)
        records = self._records(project_id, "revisions")["revisions"]
        records.append({"id": uuid4().hex, "path": file["path"], "line": first, "endLine": last,
                        "original": original, "replacement": replacement,
                        "body": _string(data.get("body"), "说明", 5000),
                        "author": self._review_author(data.get("author")),
                        "status": "pending", "createdAt": _now()})
        review["revisions"] = records
        self._write_json(project, "review.json", review)
        return {"revisions": records}

    def _change_revision(self, project_id: str, data: dict) -> dict:
        action = data.get("action")
        if action not in {"accept", "reject"}:
            raise CoreError(400, "请选择接受或拒绝修订。")
        project = self.project_dir(project_id)
        review = self._review(project)
        records = self._records(project_id, "revisions")["revisions"]
        record = next((item for item in records if item["id"] == data.get("id")), None)
        if record is None:
            raise CoreError(404, "找不到该修订建议。")
        if record["status"] != "pending":
            raise CoreError(409, "该修订已经处理。")
        file = None
        if action == "accept":
            file = self.read_file(project_id, record["path"])
            lines = file["text"].split("\n")
            first, last = record["line"], record["endLine"]
            original = record["original"]
            if not (1 <= first <= last <= len(lines) and "\n".join(lines[first - 1:last]) == original):
                # A preceding edit can shift the anchor. Relocate only unique, unchanged whole lines.
                text = "\n" + file["text"] + "\n"
                needle = "\n" + original + "\n"
                found = text.find(needle) if original.strip() else -1
                if found < 0 or text.find(needle, found + 1) >= 0:
                    raise CoreError(409, "锚定位置的原文已经变化或有多处匹配，请重新提出修订。")
                first = text.count("\n", 0, found) + 1
                last = first + original.count("\n")
            replacement = record["replacement"].split("\n") if record["replacement"] else []
            updated = "\n".join(lines[:first - 1] + replacement + lines[last:])
            saved = self.save_file(project_id, {**file, "text": updated})
            record["line"] = first
            record["endLine"] = first + max(0, len(replacement) - 1)
        record["status"] = "accepted" if action == "accept" else "rejected"
        record["resolvedAt"] = _now()
        review["revisions"] = records
        try:
            self._write_json(project, "review.json", review)
        except (OSError, CoreError):
            if file is not None:
                self.save_file(project_id, {**file, "version": saved["version"]})
            raise
        return {"revisions": records}

    def dispatch(self, method: str, parts: list[str], query: dict, body: dict | None = None) -> dict | None:
        if not parts or parts[0] != "projects" or len(parts) > 3:
            return None
        data = body if body is not None else {}
        if not isinstance(data, dict):
            raise CoreError(400, "请求内容必须为 JSON 对象。")
        with self._lock:
            if len(parts) == 1:
                if method == "GET":
                    return {"projects": self.list_projects()}
                if method == "POST":
                    return {"project": self._create(data)}
                return None
            project_id = parts[1]
            project = self.project_dir(project_id)
            resource = parts[2] if len(parts) == 3 else ""
            if resource == "" and method == "GET":
                return {"project": self.descriptor(project_id), "files": self._files(project)}
            if resource == "" and method == "PATCH":
                current = self.descriptor(project_id)
                name = _string(data.get("name"), "项目名称", 120) or current["name"]
                engine = _string(data.get("engine"), "LaTeX 引擎", 20) or current["engine"]
                if engine not in ENGINES:
                    raise CoreError(400, "LaTeX 引擎无效。")
                entry = self._entry(project, data.get("entry") or current["entry"])
                self._write_json(project, "project.json", {"name": name, "entry": entry, "engine": engine})
                if self._git_initialized(project):
                    self._clone_config_path(project).unlink(missing_ok=True)
                return {"project": self.descriptor(project_id)}
            if resource == "file" and method == "GET":
                return self.read_file(project_id, _query(query, "path"))
            if resource == "file" and method == "PUT":
                return self.save_file(project_id, data)
            if resource == "asset" and method == "POST":
                return self._asset(project_id, data)
            if resource == "git" and method == "GET":
                offset = _query(query, "offset", "0")
                if not isinstance(offset, str) or not re.fullmatch(r"[0-9]{1,9}", offset):
                    raise CoreError(400, "提交历史偏移无效。")
                return self._git_state(project, int(offset))
            if resource == "git" and method == "POST":
                return self._git_action(project_id, data)
            if resource == "commit" and method == "GET":
                return self._show_commit(project_id, _query(query, "ref", "HEAD"))
            if resource == "diff" and method == "GET":
                return self._diff(project_id, _query(query, "path"), _query(query, "base", "HEAD"))
            if resource in {"comments", "revisions"} and method == "GET":
                return self._records(project_id, resource)
            if resource == "comments" and method == "POST":
                return self._add_comment(project_id, data)
            if resource == "comments" and method == "PATCH":
                return self._change_comment(project_id, data)
            if resource == "revisions" and method == "POST":
                return self._add_revision(project_id, data)
            if resource == "revisions" and method == "PATCH":
                return self._change_revision(project_id, data)
        return None
