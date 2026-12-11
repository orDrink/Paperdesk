"""Native LaTeX builds and journal submission archives."""

from __future__ import annotations

from datetime import date
import difflib
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path, PurePosixPath
import posixpath
import re
import shutil
import subprocess
import tempfile
import textwrap
import threading
from typing import Iterable
from zipfile import ZIP_DEFLATED, ZipFile


ENGINES = ("pdflatex", "xelatex", "lualatex", "tectonic")
MATERIALS = {
    "cover": "submission/cover-letter.md",
    "highlights": "submission/highlights.md",
    "reply": "revision/reply.md",
}
LETTER_DOCUMENTS = {"cover": "submission/cover-letter.tex", "reply": "revision/reply.tex"}
ROLES = {
    "figures": ("figures", "figs", "images", "graphics"),
    "tables": ("tables",),
    "supplement": ("supplement", "supplementary", "supporting-information"),
}
TEX_SOURCE = {
    ".tex", ".ltx", ".bib", ".bbl", ".bst", ".cls", ".clo", ".sty", ".def",
    ".cfg", ".fd", ".bbx", ".cbx", ".lbx", ".ist", ".ins",
}
IMAGE_TYPES = {".png", ".jpg", ".jpeg", ".pdf", ".eps", ".svg", ".tif", ".tiff", ".webp"}
FONT_TYPES = {".otf", ".ttf", ".tfm", ".enc", ".map"}
TABLE_TYPES = {".tex", ".csv", ".tsv", ".xlsx", ".txt", ".pdf"}
SUPPLEMENT_TYPES = TEX_SOURCE | IMAGE_TYPES | TABLE_TYPES | {".md", ".docx"}
EXCLUDED_PARTS = {
    "build", "data", "dist", "node_modules", "private", "raw-data", "secrets", "credentials",
    "review", "reviews", "author-notes", "internal",
}
PACKAGE_ITEMS = {
    "source", "figures", "tables", "cover", "highlights", "reply", "supplement",
    "clean_pdf", "marked_pdf", "revision_diff",
}
DEFAULT_ITEMS = ("source", "figures", "tables", "cover", "highlights", "clean_pdf")
MAX_PROJECT_BYTES = 160 * 1024 * 1024
MAX_LOG_BYTES = 48 * 1024
BUILD_FOLDER = Path(".paperdesk") / "build"
_lock_guard = threading.Lock()
_project_locks: dict[Path, threading.RLock] = {}


def material_templates() -> dict[str, str]:
    return {
        MATERIALS["cover"]: (
            "# Cover letter\n\n[Submission date]\n\nDear [Editor or Editorial Office],\n\n"
            "Please consider our manuscript “[Manuscript title]” for publication in "
            "*[Journal name]* as a [manuscript type].\n\n"
            "[State the research question, principal result, and contribution in two to three sentences.]\n\n"
            "[Explain how the work fits the journal’s scope and audience.]\n\n"
            "[Add the declarations required by the journal after confirming them with all authors.]\n\n"
            "Sincerely,\n\n[Corresponding author]  \n[Affiliation]  \n[Email]\n"
        ),
        MATERIALS["highlights"]: (
            "# Highlights\n\n"
            "- [State the new method or research contribution.]\n"
            "- [Report the principal result with a quantity and condition where appropriate.]\n"
            "- [Summarize the implication supported by the evidence.]\n"
        ),
        MATERIALS["reply"]: (
            "# Response to the editor and reviewers\n\n"
            "**Manuscript ID:** [ID]\n\n**Title:** [Title]\n\n"
            "Dear [Editor],\n\n[Summarize the main changes in this revision.]\n\n"
            "## Editor\n\n### Comment E1\n\n> [Quote the editor’s comment.]\n\n"
            "**Response.** [State the decision and rationale.]\n\n"
            "**Change in manuscript.** [Quote or summarize the change and give its page and line numbers.]\n\n"
            "## Reviewer 1\n\n### Comment R1.1\n\n> [Quote the reviewer’s comment.]\n\n"
            "**Response.** [Address the question and give supporting evidence.]\n\n"
            "**Change in manuscript.** [Section, page and line numbers in the revised version.]\n"
        ),
        "submission/checklist.md": (
            "# 投稿检查清单\n\n"
            "- [ ] 核对期刊对正文、摘要、参考文献、图与表的要求。\n"
            "- [ ] 核对作者署名、单位、通讯作者信息及匿名审稿文件。\n"
            "- [ ] 核对伦理、资金、利益冲突、数据与代码可用性声明。\n"
            "- [ ] 按投稿系统要求准备投稿信、亮点、图表和补充材料。\n"
            "- [ ] 检查清稿 PDF 和源文件包在当前版本下可使用。\n"
        ),
        "revision/reviewer-comments.md": (
            "# 编辑与审稿意见\n\n"
            "## 编辑\n\n### E1\n\n[粘贴原文]\n\n"
            "## 审稿人 1\n\n### R1.1\n\n[粘贴原文]\n"
        ),
    }


def engine_status() -> dict:
    engines = [engine for engine in ENGINES if shutil.which(engine)]
    return {
        "engines": engines,
        "recommended": next(iter(engines), None),
        "latexdiff": shutil.which("latexdiff") is not None,
        "bibtex": shutil.which("bibtex") is not None,
        "biber": shutil.which("biber") is not None,
    }


def _relative_name(value: str) -> str:
    if not isinstance(value, str) or not value or "\\" in value or ":" in value:
        raise ValueError("文件名必须使用相对于项目的路径")
    parts = value.split("/")
    if any(
        part in {"", ".", ".."}
        or part.endswith((" ", "."))
        or re.search(r'[<>"|?*]', part)
        or any(ord(char) < 32 for char in part)
        for part in parts
    ):
        raise ValueError("文件路径不在项目内")
    return "/".join(parts)


def _public_path(name: str) -> bool:
    parts = PurePosixPath(name).parts
    if not parts:
        return False
    for part in parts:
        lower = part.lower()
        if lower.startswith(".") or lower in EXCLUDED_PARTS:
            return False
        pieces = set(re.split(r"[-_. ]+", lower))
        if pieces & {"password", "passwords", "credential", "credentials", "secret", "secrets", "token", "tokens"}:
            return False
    return PurePosixPath(name).suffix.lower() not in {".pem", ".key", ".pfx", ".p12", ".kdbx"}


def _reparse(path: Path) -> bool:
    info = path.lstat()
    return path.is_symlink() or bool(getattr(info, "st_file_attributes", 0) & 0x400)


def _ordinary_file(project: Path, name: str) -> Path:
    path = project
    for part in _relative_name(name).split("/"):
        path = path / part
        if _reparse(path):
            raise ValueError("项目材料不能使用符号链接或目录联接")
    if not path.is_file():
        raise FileNotFoundError(name)
    return path


def _project_files(project: Path) -> Iterable[str]:
    for directory, dirs, files in os.walk(project):
        parent = Path(directory)
        dirs[:] = sorted(
            name for name in dirs
            if _public_path(name) and not _reparse(parent / name)
        )
        for filename in sorted(files):
            name = (parent / filename).relative_to(project).as_posix()
            if _public_path(name) and not _reparse(parent / filename) and (parent / filename).is_file():
                yield name


def _role(name: str) -> str | None:
    path = PurePosixPath(name)
    folders = {part.lower() for part in path.parts[:-1]}
    suffix = path.suffix.lower()
    if folders.intersection(ROLES["supplement"]) and suffix in SUPPLEMENT_TYPES:
        return "supplement"
    if folders.intersection(ROLES["tables"]) and suffix in TABLE_TYPES:
        return "tables"
    figure_name = re.match(r"^(fig(?:ure)?|scheme|image|plot|graphical[-_]abstract)[-_ .0-9]", path.name.lower())
    if suffix in IMAGE_TYPES and (folders.intersection(ROLES["figures"]) or suffix != ".pdf" or figure_name):
        return "figures"
    return None


def _compile_source(name: str) -> bool:
    path = PurePosixPath(name)
    if any(part.lower() in {"submission", "revision", "review", "reviews"} for part in path.parts[:-1]):
        return False
    return path.suffix.lower() in TEX_SOURCE | IMAGE_TYPES | FONT_TYPES or _role(name) in {"tables", "supplement"}


def _document_compile_source(name: str, entry: str) -> bool:
    if name == entry or _compile_source(name):
        return True
    path, target = PurePosixPath(name), PurePosixPath(entry)
    return (target.parts[0].lower() in {"submission", "revision"} and path.is_relative_to(target.parent)
            and path.suffix.lower() in TEX_SOURCE | IMAGE_TYPES | FONT_TYPES)


def _document_snapshot(project: Path, entry: str) -> dict[str, bytes]:
    return _snapshot(project, (name for name in _project_files(project) if _document_compile_source(name, entry)))


def _compile_inputs(files: dict[str, bytes], manuscript: str, entry: str) -> tuple[dict[str, bytes], str]:
    if entry not in files:
        raise FileNotFoundError(entry)
    fingerprint = _fingerprint(files)
    if entry not in LETTER_DOCUMENTS.values() and b"paperdesk:" not in files[entry]:
        return files, fingerprint
    from .letters import resolve_letter

    try:
        text = files[entry].decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ValueError("信件须以 UTF-8 编码保存") from exc
    resolved = resolve_letter(text, files, manuscript).encode("utf-8")
    combined = hashlib.sha256(fingerprint.encode("ascii") + hashlib.sha256(resolved).digest())
    return files | {entry: resolved}, combined.hexdigest()


def _package_source(name: str, main: str) -> bool:
    if name == main:
        return True
    if not _compile_source(name):
        return False
    suffix = PurePosixPath(name).suffix.lower()
    if suffix == ".pdf" and _role(name) not in {"figures", "tables"}:
        return False
    return _role(name) != "supplement"


def _snapshot(project: Path, names: Iterable[str]) -> dict[str, bytes]:
    result = {}
    size = 0
    for name in names:
        path = _ordinary_file(project, name)
        size += path.stat().st_size
        if size > MAX_PROJECT_BYTES:
            raise ValueError("所选项目文件超过 160 MiB，请缩小组包或编译范围")
        result[name] = path.read_bytes()
    return result


def _fingerprint(files: dict[str, bytes]) -> str:
    digest = hashlib.sha256()
    for name, content in sorted(files.items()):
        digest.update(name.encode("utf-8"))
        digest.update(b"\0")
        digest.update(hashlib.sha256(content).digest())
    return digest.hexdigest()


def _validate_main(main: str) -> str:
    main = _relative_name(main)
    if not _public_path(main) or PurePosixPath(main).suffix.lower() not in {".tex", ".ltx"}:
        raise ValueError("请选择项目内的 LaTeX 文件")
    return main


def _build_dir(project: Path, *, entry: str | None = None, create: bool = False) -> Path:
    directory = project
    document = ("documents", hashlib.sha256(entry.encode("utf-8")).hexdigest()[:32]) if entry else ()
    for part in BUILD_FOLDER.parts + document:
        directory = directory / part
        try:
            unsafe = _reparse(directory)
        except FileNotFoundError:
            if not create:
                raise
            directory.mkdir(exist_ok=True)
            unsafe = _reparse(directory)
        if unsafe or not directory.is_dir():
            raise ValueError("项目编译目录必须是普通目录")
    return directory


def _lock(project: Path) -> threading.RLock:
    with _lock_guard:
        return _project_locks.setdefault(project.resolve(), threading.RLock())


def _variant(value: str) -> str:
    if value not in {"clean", "marked"}:
        raise ValueError("PDF 类型应为 clean 或 marked")
    return value


def _document_build(main: str, target: str | None, variant: str) -> tuple[str, str | None, str]:
    entry = _validate_main(target or main)
    separate = entry if entry != main else None
    if separate and variant == "marked":
        raise ValueError("标记稿仅用于论文正文")
    return entry, separate, f"{PurePosixPath(entry).stem if separate else variant}.pdf"


def compiled_pdf(project: Path, variant: str = "clean", *, main: str = "main.tex", target: str | None = None,
                 baseline: str | None = None, verify: bool = False) -> Path:
    variant = _variant(variant)
    main = _validate_main(main)
    entry, separate, artifact = _document_build(main, target, variant)
    with _lock(project):
        path = _ordinary_file(_build_dir(project, entry=separate), artifact)
        if verify:
            files = _document_snapshot(project, entry)
            _, fingerprint = _compile_inputs(files, main, entry)
            commit = _git_commit(project, baseline) if variant == "marked" and baseline else None
            content, reason, _ = _verified_pdf(project, variant, main, fingerprint, commit, target=entry)
            if content is None:
                raise ValueError(reason)
        return path


def artifact_status(project: Path, variant: str = "clean", *, main: str = "main.tex", target: str | None = None,
                    baseline: str | None = None) -> dict:
    variant = _variant(variant)
    main = _validate_main(main)
    entry, separate, artifact = _document_build(main, target, variant)
    with _lock(project):
        try:
            _ordinary_file(_build_dir(project, entry=separate), artifact)
        except FileNotFoundError:
            return {"ok": False, "status": "not_built", "target": entry}
        try:
            files = _document_snapshot(project, entry)
            _, fingerprint = _compile_inputs(files, main, entry)
            commit = _git_commit(project, baseline) if variant == "marked" and baseline else None
            content, reason, method = _verified_pdf(project, variant, main, fingerprint, commit, target=entry)
        except (FileNotFoundError, ValueError) as exc:
            return {"ok": False, "status": "stale", "target": entry, "reason": str(exc)}
        if content is None:
            return {"ok": False, "status": "stale", "target": entry, "reason": reason}
        return {"ok": True, "status": "compiled", "target": entry, "filename": artifact, "method": method}


def _stage(files: dict[str, bytes], destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)


def _tail(path: Path, limit: int = MAX_LOG_BYTES) -> str:
    with path.open("rb") as stream:
        stream.seek(max(0, path.stat().st_size - limit))
        return stream.read().decode("utf-8", errors="replace").strip()


def _command(args: list[str], *, cwd: Path, env: dict[str, str], log: Path, timeout: int = 35) -> int:
    with log.open("ab") as output:
        try:
            result = subprocess.run(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=output,
                                    stderr=subprocess.STDOUT, timeout=timeout, check=False)
        except subprocess.TimeoutExpired:
            output.write(b"\nCompilation step timed out.\n")
            return 124
    return result.returncode


def _tool_env() -> dict[str, str]:
    env = os.environ.copy()
    for key in list(env):
        upper = key.upper()
        if upper.endswith(("_TOKEN", "_API_KEY", "_SECRET")) or upper in {
            "GIT_ASKPASS", "SSH_ASKPASS", "TEXMFCNF", "TEXINPUTS", "BIBINPUTS", "BSTINPUTS",
        }:
            env.pop(key)
    env["openin_any"] = "p"
    env["openout_any"] = "p"
    env["shell_escape"] = "f"
    env["MIKTEX_CORE_ALLOWUNSAFEINPUTFILES"] = "false"
    env["MIKTEX_CORE_ALLOWUNSAFEOUTPUTFILES"] = "false"
    return env


def _is_miktex(executable: str) -> bool:
    return "miktex" in executable.lower() or Path(executable).with_name("miktex.exe").is_file()


def _tex_engine(
    name: str, executable: str, source: Path, main: str, output: Path, log: Path, env: dict[str, str]
) -> Path | None:
    output.mkdir()
    for directory, dirs, _ in os.walk(source):
        for folder in dirs:
            (output / (Path(directory) / folder).relative_to(source)).mkdir(parents=True, exist_ok=True)
    if name == "tectonic":
        args = [executable, "--untrusted", "--only-cached", "--keep-logs", "--outdir", str(output), f"./{main}"]
        if _command(args, cwd=source, env=env, log=log, timeout=45) == 0:
            return output / f"{PurePosixPath(main).stem}.pdf"
        return None

    miktex = _is_miktex(executable)
    security = ["--disable-installer", "--disable-write18"] if miktex else ["-no-shell-escape"]
    job = PurePosixPath(main).stem
    job_option = "-job-name" if miktex else "-jobname"
    entry_directory = source / PurePosixPath(main).parent
    env = env | {"TEXINPUTS": f"{entry_directory}{os.pathsep}"}
    args = [executable, *security, "-interaction=nonstopmode", "-halt-on-error", "-file-line-error",
            f"{job_option}={job}", f"-output-directory={output}", f"./{main}"]
    if _command(args, cwd=source, env=env, log=log) != 0:
        return None

    aux = output / f"{job}.aux"
    bibliography = None
    if (output / f"{job}.bcf").is_file():
        bibliography = "biber"
    elif (
        aux.is_file()
        and b"\\bibdata" in aux.read_bytes()
        and not (output / f"{job}.bbl").is_file()
        and not (entry_directory / f"{job}.bbl").is_file()
    ):
        bibliography = "bibtex"
    if bibliography:
        compiler = shutil.which(bibliography)
        if not compiler:
            with log.open("ab") as stream:
                stream.write(f"\n{bibliography} not found on PATH.\n".encode())
            return None
        search_path = f"{source}{os.pathsep}{entry_directory}{os.pathsep}"
        bib_env = env | {"BIBINPUTS": search_path, "BSTINPUTS": search_path}
        if bibliography == "biber":
            rc = _command([compiler, "--input-directory", str(output), "--output-directory",
                           str(output), job], cwd=source, env=bib_env, log=log)
        else:
            bib_options = ["--disable-installer"] if _is_miktex(compiler) else []
            rc = _command([compiler, *bib_options, job], cwd=output, env=bib_env, log=log)
        if rc != 0:
            return None

    for _ in range(2 if bibliography else 1):
        if _command(args, cwd=source, env=env, log=log) != 0:
            return None
    return output / f"{job}.pdf"


def _git_ref(project: Path, baseline: str) -> tuple[list[str], str]:
    if not isinstance(baseline, str) or not re.fullmatch(r"(?:HEAD|[A-Fa-f0-9]{7,64})", baseline):
        raise ValueError("请使用 HEAD 或 Git 提交 ID 作为返修基线")
    git = shutil.which("git")
    if not git:
        raise ValueError("未找到 Git，无法读取返修基线")
    command = [git, "-c", f"safe.directory={project.resolve().as_posix()}", "-C", str(project),
               "-c", "core.fsmonitor=false"]
    ref = subprocess.run([*command, "rev-parse", "--verify", f"{baseline}^{{commit}}"],
                         capture_output=True, timeout=12, check=False)
    if ref.returncode:
        raise ValueError("返修基线提交不存在，请从项目历史中选择有效提交")
    return command, ref.stdout.decode("ascii").strip()


def _git_commit(project: Path, baseline: str) -> str:
    return _git_ref(project, baseline)[1]


def _git_archive(project: Path, baseline: str) -> tuple[str, dict[str, bytes]]:
    command, commit = _git_ref(project, baseline)
    with tempfile.TemporaryFile() as archive:
        run = subprocess.run([*command, "archive", "--format=zip", commit], stdout=archive,
                             stderr=subprocess.PIPE, timeout=35, check=False)
        if run.returncode:
            raise ValueError("无法读取返修基线文件")
        if archive.tell() > MAX_PROJECT_BYTES:
            raise ValueError("Git 返修基线超过 160 MiB")
        archive.seek(0)
        with ZipFile(archive) as zipped:
            members = []
            for entry in zipped.infolist():
                if entry.is_dir() or (entry.external_attr >> 16) & 0o170000 == 0o120000:
                    continue
                try:
                    name = _relative_name(entry.filename)
                except ValueError:
                    continue
                if _public_path(name) and _compile_source(name):
                    members.append((name, entry))
            if sum(entry.file_size for _, entry in members) > MAX_PROJECT_BYTES:
                raise ValueError("Git 返修基线源文件超过 160 MiB")
            files = {name: zipped.read(entry) for name, entry in members}
    return commit, files


def _source_diff(old: dict[str, bytes], new: dict[str, bytes]) -> str:
    chunks = []
    for name in sorted(old.keys() | new.keys()):
        if PurePosixPath(name).suffix.lower() not in TEX_SOURCE | {".csv", ".tsv", ".txt"}:
            continue
        before, after = old.get(name, b""), new.get(name, b"")
        if before == after:
            continue
        left = before.decode("utf-8", errors="replace").splitlines()
        right = after.decode("utf-8", errors="replace").splitlines()
        lines = difflib.unified_diff(left, right, f"a/{name}" if name in old else "/dev/null",
                                     f"b/{name}" if name in new else "/dev/null", lineterm="")
        chunks.extend(lines)
    return "\n".join(chunks) + ("\n" if chunks else "")


def _latexdiff(
    previous: Path, source: Path, main: str, log: Path, env: dict[str, str]
) -> bool:
    executable = shutil.which("latexdiff")
    if not executable or not (previous / main).is_file():
        return False
    previous_entry = Path(os.path.relpath(previous / main, source)).as_posix()
    # Color marks keep the revised prose searchable and retain the current figure display.
    args = [executable, "--flatten", "--type=CFONT", "--graphics-markup=none", previous_entry, f"./{main}"]
    with tempfile.TemporaryFile() as output, log.open("ab") as errors:
        try:
            result = subprocess.run(args, cwd=source, env=env, stdin=subprocess.DEVNULL,
                                    stdout=output, stderr=errors, timeout=30, check=False)
        except subprocess.TimeoutExpired:
            return False
        if result.returncode != 0 or output.tell() > MAX_PROJECT_BYTES:
            return False
        output.seek(0)
        generated = output.read()
    if b"\\begin{document}" not in generated or b"\\end{document}" not in generated:
        return False
    (source / main).write_bytes(generated)
    return True


def _append_diff(source: Path, main: str, patch: str, commit: str) -> bool:
    entry = source / main
    original = entry.read_bytes()
    marker = re.search(rb"(?m)^[ \t]*\\end\s*\{document\}", original)
    if marker is None:
        marker = re.search(rb"\\end\s*\{document\}", original)
    if marker is None:
        return False
    latex = [
        r"\clearpage\section*{Revision changes}",
        r"\noindent Source comparison against Git baseline " + commit[:12] + ".",
        r"\par\smallskip\noindent Lines prefixed with + are additions. Lines prefixed with - are deletions.",
        r"\par\smallskip",
    ]
    # Hexadecimal characters avoid LaTeX control syntax while rendering each diff line literally.
    for line in patch.splitlines() or ["No changes in manuscript source files."]:
        readable = line.expandtabs(4).encode("ascii", "backslashreplace").decode("ascii")
        readable = "".join(char if 32 <= ord(char) <= 126 else " " for char in readable)
        for row in textwrap.wrap(readable, width=78, replace_whitespace=False, drop_whitespace=False) or [" "]:
            characters = "".join(f'\\char"{ord(char):02X}{{}}' for char in row)
            latex.append(r"\noindent{\ttfamily\scriptsize " + characters + r"}\par")
    appendix = ("\n" + "\n".join(latex) + "\n").encode("ascii")
    entry.write_bytes(original[:marker.start()] + appendix + original[marker.start():])
    return True


def _atomic_write(path: Path, content: bytes) -> None:
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".write-", delete=False) as output:
        temporary = Path(output.name)
        try:
            output.write(content)
            output.flush()
            output.close()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def compile_pdf(
    project: Path, *, main: str = "main.tex", engine: str = "auto", trusted: bool = False,
    variant: str = "clean", baseline: str | None = None, target: str | None = None,
) -> dict:
    variant = _variant(variant)
    main = _validate_main(main)
    entry, separate, name = _document_build(main, target, variant)
    result = {"ok": False, "engine": engine, "variant": variant, "target": entry, "manuscript": main}
    if trusted is not True:
        return result | {"status": "trust_required", "log": "确认信任此项目后，才会调用本机 LaTeX 引擎。"}
    if variant == "marked" and not baseline:
        return result | {"status": "baseline_required", "log": "请先选择原投稿版本作为返修基线。"}
    with _lock(project):
        try:
            files, fingerprint = _compile_inputs(_document_snapshot(project, entry), main, entry)
        except ValueError as exc:
            return result | {"status": "source_invalid", "log": str(exc)}
        if engine == "auto":
            engine = _preferred_engine(files[entry], separate is not None)
        if not engine or engine not in ENGINES or not (executable := shutil.which(engine)):
            message = f"所选 LaTeX 引擎 {engine} 不在 PATH 上。" if engine else "未检测到可用的 LaTeX 引擎。"
            return result | {"status": "engine_unavailable", "engine": engine, "log": message}
        result["engine"] = engine
        artifact = _build_dir(project, entry=separate, create=True)
        return _build_pdf(project, artifact, main, entry, name, variant, baseline, engine, executable, files,
                          fingerprint, result)


def _preferred_engine(content: bytes, separate: bool) -> str | None:
    if separate:
        source = content.decode("utf-8", errors="replace")
        source = re.sub(r"(?<!\\)%[^\n]*", "", source)
        unicode_text = re.search(r"[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]", source)
        unicode_package = re.search(r"\\(?:documentclass|usepackage)(?:\[[^\]]*\])?\{(?:ctex\w*|xeCJK|fontspec)\}", source)
        if unicode_text or (unicode_package and r"\ifPDFTeX" not in source):
            for engine in ("xelatex", "lualatex"):
                if shutil.which(engine):
                    return engine
            return "xelatex"
    return engine_status()["recommended"]


def _build_pdf(project: Path, artifact: Path, main: str, entry: str, name: str, variant: str,
               baseline: str | None, engine: str, executable: str, files: dict[str, bytes], fingerprint: str,
               result: dict) -> dict:
    with tempfile.TemporaryDirectory(prefix="tex-", dir=artifact) as workspace:
        scratch = Path(workspace)
        source = scratch / "source"
        output = scratch / "output"
        log = scratch / "build.log"
        env = _tool_env()
        _stage(files, source)
        commit = None
        method = "clean"
        patch = ""
        if variant == "marked":
            commit, previous_files = _git_archive(project, baseline)
            previous = scratch / "baseline"
            _stage(previous_files, previous)
            patch = _source_diff(previous_files, files)
            if _latexdiff(previous, source, entry, log, env):
                method = "latexdiff"
            elif _append_diff(source, entry, patch, commit):
                method = "appendix"
            else:
                return result | {"status": "mark_unavailable", "log": "无法插入修订清单。仍可导出源文件差异。"}

        pdf = _tex_engine(engine, executable, source, entry, output, log, env)
        if (pdf is None or not pdf.is_file()) and method == "latexdiff":
            (source / entry).write_bytes(files[entry])
            if _append_diff(source, entry, patch, commit):
                with log.open("ab") as stream:
                    stream.write(b"\nInline diff did not compile. Trying the source comparison appendix.\n")
                shutil.rmtree(output)
                pdf = _tex_engine(engine, executable, source, entry, output, log, env)
                method = "appendix"
        if pdf is None or not pdf.is_file():
            return result | {"status": "compile_failed", "log": _tail(log), "method": method}

        content = pdf.read_bytes()
        if not content.startswith(b"%PDF-"):
            return result | {"status": "compile_failed", "log": "LaTeX 引擎未生成有效 PDF。", "method": method}
        stamp = {
            "engine": engine, "method": method, "filename": name, "main": entry, "manuscript": main,
            "baseline": commit, "fingerprint": fingerprint, "sha256": hashlib.sha256(content).hexdigest(),
        }
        _atomic_write(artifact / name, content)
        _atomic_write(artifact / f"{variant}.json", json.dumps(stamp).encode("utf-8"))
        return result | {"ok": True, "status": "compiled", "log": _tail(log), **stamp}


def _verified_pdf(
    project: Path, variant: str, main: str, fingerprint: str, commit: str | None, *, target: str | None = None
) -> tuple[bytes | None, str, str]:
    entry, separate, filename = _document_build(main, target, variant)
    try:
        artifact = _ordinary_file(_build_dir(project, entry=separate), filename)
        stamp = json.loads(_ordinary_file(artifact.parent, f"{variant}.json").read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError, UnicodeDecodeError):
        return None, "尚未生成此 PDF", ""
    if (not isinstance(stamp, dict) or stamp.get("main") != entry or stamp.get("manuscript", main) != main
            or stamp.get("fingerprint") != fingerprint):
        return None, "项目源文件已更新，请重新编译", ""
    if variant == "marked" and commit and stamp.get("baseline") != commit:
        return None, "修订 PDF 使用了其他基线，请重新编译", ""
    content = artifact.read_bytes()
    if hashlib.sha256(content).hexdigest() != stamp.get("sha256"):
        return None, "PDF 文件与编译记录不一致，请重新编译", ""
    return content, "", stamp.get("method", "")


def _folder_entry(role: str, name: str) -> str:
    return name if PurePosixPath(name).parts[0] == role else f"{role}/{name}"


def _standalone(content: bytes) -> bool:
    source = re.sub(rb"(?<!\\)%[^\n]*", b"", content)
    return bool(re.search(rb"\\documentclass\b", source) and re.search(rb"\\begin\s*\{\s*document\s*\}", source))


def _add_entry(entries: dict[str, bytes], name: str, content: bytes) -> None:
    if name in entries and entries[name] != content:
        raise ValueError(f"投稿包内出现重名材料 {name}")
    entries[name] = content


def _pdf_destination(entries: dict[str, bytes], entry: str, content: bytes) -> str:
    path = PurePosixPath(entry)
    for number in range(1, 1000):
        suffix = "" if number == 1 else "-compiled" if number == 2 else f"-compiled-{number - 1}"
        name = path.with_name(path.stem + suffix + ".pdf").as_posix()
        if name not in entries or entries[name] == content:
            return name
    raise ValueError(f"无法为编译产物分配文件名 {entry}")


def _material_dependencies(files: dict[str, bytes], entry: str) -> set[str]:
    declarations = re.compile(
        r"\\(input|include|includegraphics|bibliography|addbibresource|bibliographystyle|"
        r"documentclass|usepackage)\*?\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}"
    )
    extensions = {"input": (".tex", ".ltx"), "include": (".tex", ".ltx"),
                  "includegraphics": (".pdf", ".png", ".jpg", ".jpeg", ".eps", ".svg"),
                  "bibliography": (".bib",), "addbibresource": (".bib",), "bibliographystyle": (".bst",),
                  "documentclass": (".cls",), "usepackage": (".sty",)}
    visited = {entry}
    remaining = [entry]
    while remaining:
        current = remaining.pop()
        source = re.sub(r"(?<!\\)%[^\n]*", "", files[current].decode("utf-8", errors="replace"))
        parent = PurePosixPath(current).parent.as_posix()
        graphics = re.search(r"\\graphicspath\s*\{\s*((?:\{[^{}]+\}\s*)+)\}", source)
        image_folders = re.findall(r"\{([^{}]+)\}", graphics.group(1)) if graphics else []
        for match in declarations.finditer(source):
            command, paths = match.groups()
            folders = ["", parent] + (image_folders if command == "includegraphics" else [])
            for raw in paths.split(","):
                value = raw.strip()
                if not value or value.startswith("/") or "\\" in value or ":" in value:
                    continue
                possible = (value,) + tuple(value + suffix for suffix in extensions[command])
                for folder in folders:
                    for candidate in possible:
                        name = posixpath.normpath(posixpath.join(folder, candidate))
                        if name not in files or name in visited:
                            continue
                        visited.add(name)
                        if PurePosixPath(name).suffix.lower() in {".tex", ".ltx", ".cls", ".sty"}:
                            remaining.append(name)
    return visited - {entry}


def build_submission(
    project: Path, *, main: str = "main.tex", include: list[str] | None = None,
    baseline: str | None = None, extra_files: list[str] | None = None,
) -> tuple[bytes, str]:
    main = _validate_main(main)
    if include is not None and (not isinstance(include, (list, tuple)) or any(not isinstance(item, str) for item in include)):
        raise ValueError("材料选择必须为列表")
    selected = tuple(dict.fromkeys(DEFAULT_ITEMS if include is None else include))
    if set(selected) - PACKAGE_ITEMS:
        raise ValueError("包含未知的投稿材料类型")
    if extra_files is not None and not isinstance(extra_files, (list, tuple)):
        raise ValueError("额外材料必须为项目相对路径列表")
    extra = tuple(dict.fromkeys(_relative_name(name) for name in (extra_files or [])))
    with _lock(project):
        names = list(_project_files(project))
        if main not in names:
            raise FileNotFoundError(main)
        for name in extra:
            if (
                name not in names
                or not _public_path(name)
                or name in {"submission/checklist.md", "revision/reviewer-comments.md"}
                or PurePosixPath(name).suffix.lower() not in SUPPLEMENT_TYPES
            ):
                raise ValueError(f"无法打包额外材料 {name}")

        missing = {}
        entries: dict[str, bytes] = {}
        methods = {}
        commit = None
        snapshot_names = set(extra)
        materials = {}
        for role, old_path in MATERIALS.items():
            if role in selected:
                source = LETTER_DOCUMENTS.get(role)
                materials[role] = source if source in names else old_path
        source_names = [name for name in names if _package_source(name, main)]
        if "source" in selected:
            snapshot_names.update(source_names)
        for role in ROLES.keys() & set(selected):
            snapshot_names.update(name for name in names if _role(name) == role)
        snapshot_names.update(path for path in materials.values() if path in names)
        material_entries = {path: (f"{role}_pdf", path) for role, path in materials.items()
                            if path in LETTER_DOCUMENTS.values()}
        if "supplement" in selected:
            material_entries.update({
                name: (f"supplement:{name}", _folder_entry("supplement", name))
                for name in names
                if name != main and _role(name) == "supplement" and PurePosixPath(name).suffix.lower() in {".tex", ".ltx"}
            })
        for name in extra:
            if name != main and PurePosixPath(name).suffix.lower() in {".tex", ".ltx"}:
                material_entries.setdefault(name, (f"extra:{name}", f"extra/{name}"))
        if material_entries:
            snapshot_names.update(name for name in names if _compile_source(name))
            for entry in material_entries:
                if not _compile_source(entry):
                    snapshot_names.update(name for name in names if _document_compile_source(name, entry))
        compiled_outputs = ("clean_pdf", "marked_pdf", "revision_diff")
        compile_names = (
            [name for name in names if _document_compile_source(name, main)]
            if any(item in selected for item in compiled_outputs) else []
        )
        snapshot_names.update(compile_names)
        files = _snapshot(project, sorted(snapshot_names))
        compile_files = {name: files[name] for name in compile_names}
        if baseline and ("revision_diff" in selected or "marked_pdf" in selected):
            commit, baseline_files = _git_archive(project, baseline)
        elif "revision_diff" in selected:
            missing["revision_diff"] = "请先选择返修基线"

        if "source" in selected:
            for name in source_names:
                entries[f"source/{name}"] = files[name]
        for role in ROLES.keys() & set(selected):
            matched = [name for name in names if _role(name) == role]
            if not matched:
                missing[role] = "项目内无此类材料"
            for name in matched:
                _add_entry(entries, _folder_entry(role, name), files[name])
        for key, path in materials.items():
            if path in files:
                _add_entry(entries, path, files[path])
            else:
                missing[key] = f"项目内未找到 {LETTER_DOCUMENTS.get(key, path)}"
        for name in extra:
            _add_entry(entries, f"extra/{name}", files[name])
        for entry, (item, destination) in sorted(material_entries.items()):
            if entry not in files or not _standalone(files[entry]):
                if entry in LETTER_DOCUMENTS.values():
                    missing[item] = "LaTeX 文件缺少可独立编译的文档结构"
                continue
            document_files = {name: content for name, content in files.items() if _document_compile_source(name, entry)}
            try:
                staged, fingerprint = _compile_inputs(document_files, main, entry)
            except ValueError as exc:
                missing[item] = str(exc)
                if b"paperdesk:" in files[entry]:
                    entries.pop(destination, None)
                continue
            entries[destination] = staged[entry]
            for name in _material_dependencies(staged, entry):
                _add_entry(entries, name, staged[name])
            content, reason, method = _verified_pdf(project, "clean", main, fingerprint, None, target=entry)
            if content is not None:
                stored = _pdf_destination(entries, destination, content)
                _add_entry(entries, stored, content)
                methods[item] = method
            else:
                missing[item] = reason
        if "revision_diff" in selected and commit:
            diff = _source_diff(baseline_files, compile_files)
            entries["revision/manuscript.diff"] = (diff or "# No source changes.\n").encode("utf-8")
        fingerprint = _compile_inputs(compile_files, main, main)[1] if compile_names else ""
        for variant in ("clean", "marked"):
            key = f"{variant}_pdf"
            if key not in selected:
                continue
            if variant == "marked" and not commit:
                missing[key] = "请先选择返修基线"
                continue
            content, reason, method = _verified_pdf(project, variant, main, fingerprint, commit)
            if content is not None:
                entries[f"manuscript/{variant}.pdf"] = content
                methods[key] = method
            else:
                missing[key] = reason

        manifest = {
            "schema": 1, "entry": main, "baseline": commit, "selected": selected,
            "missing": missing, "pdf_methods": methods,
            "entries": [
                {"path": name, "bytes": len(content), "sha256": hashlib.sha256(content).hexdigest()}
                for name, content in sorted(entries.items())
            ],
        }
        entries["manifest.json"] = json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8")
        archive = BytesIO()
        with ZipFile(archive, mode="w", compression=ZIP_DEFLATED, compresslevel=5) as output:
            for name, content in sorted(entries.items()):
                output.writestr(name, content)
        project_name = re.sub(r"[^A-Za-z0-9_-]", "-", project.name).strip("-") or "paperdesk"
        phase = "revision" if {"reply", "marked_pdf", "revision_diff"} & set(selected) else "submission"
        return archive.getvalue(), f"{project_name}-{phase}-{date.today():%Y%m%d}.zip"
