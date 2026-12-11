"""Loopback HTTP interface for the manuscript workbench."""

import argparse
import json
import mimetypes
import re
import secrets
import sys
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

from . import assistant, delivery, letters
from .core import CoreError, Workspace
from .preferences import Preferences, default_path
from .templates import TemplateLibrary


WEB = Path(__file__).with_name("web")
MAX_BODY = 100 * 1024 * 1024
STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/preferences-ui.js": ("preferences-ui.js", "text/javascript; charset=utf-8"),
    "/templates-ui.js": ("templates-ui.js", "text/javascript; charset=utf-8"),
    "/latex.js": ("latex.js", "text/javascript; charset=utf-8"),
    "/writing.js": ("writing.js", "text/javascript; charset=utf-8"),
    "/writing-ui.js": ("writing-ui.js", "text/javascript; charset=utf-8"),
    "/structure-edit.js": ("structure-edit.js", "text/javascript; charset=utf-8"),
    "/structure-ui.js": ("structure-ui.js", "text/javascript; charset=utf-8"),
    "/references.js": ("references.js", "text/javascript; charset=utf-8"),
    "/paperdesk.svg": ("paperdesk.svg", "image/svg+xml"),
}
PREVIEW_TYPES = {"image/png", "image/jpeg", "image/webp", "image/gif", "application/pdf"}


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, port, workspace, preferences=None, template_library=None):
        super().__init__(("127.0.0.1", port), Handler)
        self.workspace = workspace
        self.preferences = preferences or Preferences(default_path())
        self.template_library = template_library or TemplateLibrary(default_path().parent / "templates")
        self.token = secrets.token_urlsafe(32)


class Handler(BaseHTTPRequestHandler):
    server_version = "Paperdesk"
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def do_PUT(self):
        self.route("PUT")

    def do_PATCH(self):
        self.route("PATCH")

    def do_DELETE(self):
        self.route("DELETE")

    def packet(self, status, body, mime, disposition=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self'; img-src 'self' blob:; object-src 'self'; base-uri 'none'; frame-ancestors 'self'")
        if disposition:
            self.send_header("Content-Disposition", disposition)
        self.end_headers()
        self.wfile.write(body)

    def json(self, payload, status=200):
        self.packet(status, json.dumps(payload, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def body(self):
        if self.headers.get_content_type() != "application/json":
            raise CoreError(415, "请求应为 JSON。")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise CoreError(400, "请求长度无效。") from None
        if not 0 < length <= MAX_BODY:
            raise CoreError(413, "请求为空或超过 100 MB。")
        try:
            data = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeError):
            raise CoreError(400, "JSON 格式无效。") from None
        if not isinstance(data, dict):
            raise CoreError(400, "请求应为 JSON 对象。")
        return data

    def route(self, method):
        try:
            self.dispatch(method)
        except CoreError as exc:
            self.close_connection = True
            self.json({"error": exc.message}, exc.status)
        except FileNotFoundError:
            self.json({"error": "找不到文件或对应的编译产物。"}, 404)
        except (assistant.AssistantError, ValueError) as exc:
            self.json({"error": str(exc)}, 422)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True
        except Exception as exc:
            print(f"Paperdesk request failed ({type(exc).__name__})", file=sys.stderr, flush=True)
            self.json({"error": "本地服务处理失败。请检查文件权限和启动窗口。"}, 500)

    def dispatch(self, method):
        authority = self.headers.get("Host", "")
        port = self.server.server_port
        legal_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        origin = self.headers.get("Origin")
        if authority not in legal_hosts or self.headers.get("Sec-Fetch-Site") == "cross-site" or (origin and origin != f"http://{authority}"):
            self.close_connection = True
            return self.json({"error": "只接受本机工作台请求。"}, 403)

        url = urlsplit(self.path)
        if method == "GET" and url.path in STATIC:
            file, mime = STATIC[url.path]
            content = (WEB / file).read_bytes()
            if url.path == "/":
                content = content.replace(b"__PAPERDESK_TOKEN__", self.server.token.encode("ascii"))
            return self.packet(200, content, mime)
        if not url.path.startswith("/api/"):
            return self.json({"error": "页面不存在。"}, 404)
        if method != "GET" and not secrets.compare_digest(self.headers.get("X-Paperdesk-Token", ""), self.server.token):
            self.close_connection = True
            return self.json({"error": "工作台会话已变更。请刷新页面。"}, 403)

        parts = [unquote(part) for part in url.path[5:].split("/") if part]
        query = {key: values[-1] for key, values in parse_qs(url.query).items()}
        data = self.body() if method != "GET" else {}
        workspace = self.server.workspace
        if parts == ["health"] and method == "GET":
            return self.json({"ok": True})
        if parts == ["assistant", "config"] and method == "GET":
            return self.json(assistant.configuration())
        if parts == ["assistant"] and method == "POST":
            return self.json(assistant.generate(self.server.preferences.agent_request(data)))
        if parts == ["preferences"]:
            if method == "GET":
                return self.json(self.server.preferences.read())
            if method == "PATCH":
                return self.json(self.server.preferences.update(data))
        if parts == ["preferences", "github-check"] and method == "POST":
            return self.json(self.server.preferences.check_github())
        if parts == ["preferences", "agent-check"] and method == "POST":
            request = self.server.preferences.agent_request({
                "task": "custom", "prompt": "Reply with one word: READY.", "context": "",
            })
            completed = assistant.generate(request)
            return self.json({"provider": completed["provider"], "model": completed["model"]})
        if parts and parts[0] == "templates":
            return self.template(method, parts[1:], data, workspace)
        if parts == ["engines"] and method == "GET":
            return self.json(delivery.engine_status())
        if len(parts) == 3 and parts[0] == "projects":
            project_id, action = parts[1:]
            if action in {"raw", "pdf", "pdf-status", "compile", "package", "materials"}:
                return self.delivery(method, workspace, project_id, action, query, data)
            if action in {"letter", "manuscript-links", "reply-link"}:
                return self.letter(method, workspace, project_id, action, data)
        result = workspace.dispatch(method, parts, query, data)
        if result is None:
            return self.json({"error": "接口不存在。"}, 404)
        return self.json(result)

    def template(self, method, parts, data, workspace):
        library = self.server.template_library
        if not parts:
            if method == "GET":
                return self.json({"templates": library.list()})
            if method == "POST":
                item = library.import_zip(name=data.get("name"), archive=data.get("archive"),
                                          description=data.get("description", ""), entry=data.get("entry", ""),
                                          engine=data.get("engine", ""))
                return self.json({"template": item}, 201)
        if parts == ["from-project"] and method == "POST":
            project_id = data.get("project")
            workspace.project_dir(project_id)
            item = library.save_project(workspace, project_id, name=data.get("name"),
                                        description=data.get("description", ""),
                                        include_contents=data.get("includeContents") is True)
            return self.json({"template": item}, 201)
        if len(parts) == 1 and method == "GET":
            return self.json({"template": library.detail(parts[0])})
        if len(parts) == 2 and parts[1] == "download" and method == "GET":
            content, name = library.archive(parts[0])
            return self.packet(200, content, "application/zip", self.disposition(name, False))
        if len(parts) == 2 and parts[1] == "project" and method == "POST":
            options = library.project_args(parts[0], name=data.get("name", ""))
            return self.json(workspace.dispatch("POST", ["projects"], {}, options), 201)
        return self.json({"error": "模板操作不可用。"}, 404)

    def delivery(self, method, workspace, project_id, action, query, data):
        project = workspace.project_dir(project_id)
        if action == "raw" and method == "GET":
            path = workspace.file_path(project_id, query.get("path", ""))
            mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
            inline = mime in PREVIEW_TYPES and query.get("download") != "1"
            return self.send_file(path, mime if inline else "application/octet-stream", inline)
        if action == "materials" and method == "GET":
            return self.json({"templates": delivery.material_templates()})
        descriptor = workspace.descriptor(project_id)
        entry = data.get("main") or descriptor.get("entry") or "main.tex"
        target = data.get("target") or query.get("target") or entry
        engine = data.get("engine") or (descriptor.get("engine") if target == entry else "auto") or "auto"
        baseline = data.get("baseline") or descriptor.get("baseline") or None
        variant = data.get("variant") or query.get("variant") or "clean"
        if action == "pdf-status" and method == "GET":
            return self.json(delivery.artifact_status(project, variant, main=entry, target=target, baseline=baseline))
        if action == "pdf" and method == "GET":
            pdf = delivery.compiled_pdf(project, variant, main=entry, target=target, baseline=baseline, verify=True)
            return self.send_file(pdf, "application/pdf", query.get("download") != "1")
        if action == "compile" and method == "POST":
            return self.json(delivery.compile_pdf(project, main=entry, target=target, engine=engine,
                                                  trusted=data.get("trusted") is True,
                                                  variant=variant, baseline=baseline))
        if action == "package" and method == "POST":
            content, name = delivery.build_submission(project, main=entry, include=data.get("include"), baseline=baseline,
                                                       extra_files=data.get("extra_files"))
            return self.packet(200, content, "application/zip", self.disposition(name, False))
        return self.json({"error": "此操作不可用。"}, 405)

    @staticmethod
    def manuscript_files(workspace, project_id):
        info = workspace.dispatch("GET", ["projects", project_id], {}, {})
        files = {}
        for item in info["files"]:
            path = item["path"]
            suffix = Path(path).suffix.lower()
            if item["type"] == "text" and suffix in {".tex", ".ltx", ".bib", ".bbl"}:
                files[path] = workspace.read_file(project_id, path)["text"]
            elif suffix in {".pdf", ".png", ".jpg", ".jpeg", ".eps", ".svg", ".webp"}:
                files[path] = b""
        return info["project"]["entry"], files

    def letter(self, method, workspace, project_id, action, data):
        with workspace._lock:
            if action == "manuscript-links" and method == "GET":
                main, files = self.manuscript_files(workspace, project_id)
                return self.json(letters.manuscript_links(files, main))
            if action == "reply-link" and method == "POST":
                return self.json(self.link_reply(workspace, project_id, data))
            if action != "letter" or method != "POST":
                return self.json({"error": "此操作不可用。"}, 405)
            kind = data.get("kind")
            operation = data.get("action", "create")
            if not isinstance(kind, str) or kind not in letters.LETTER_PATHS or operation not in {"create", "sync"}:
                raise CoreError(400, "请选择回复信或投稿信。")
            path = letters.LETTER_PATHS[kind]
            comment_records = workspace.dispatch("GET", ["projects", project_id, "comments"], {}, {})["comments"]
            comments = [comment for comment in comment_records if comment.get("kind") == "comment"
                        and Path(comment.get("path", "")).suffix.lower() in {".tex", ".ltx"}
                        and comment.get("path") not in letters.LETTER_PATHS.values()]
            if workspace.file_path(project_id, path).exists():
                current = workspace.read_file(project_id, path)
                if operation == "create":
                    return self.json({"file": current, "changed": False})
                if kind != "reply" or data.get("version") != current["version"]:
                    raise CoreError(409, "请重新打开并保存当前回复信后再同步批注。")
                text = letters.sync_reply_comments(current["text"], comments)
                if text == current["text"]:
                    return self.json({"file": current, "changed": False})
                saved = workspace.save_file(project_id, {"path": path, "text": text, "version": current["version"]})
                return self.json({"file": saved, "changed": True, "comments": len(comments)})
            if operation != "create":
                raise CoreError(404, "请先生成回复信。")
            main = workspace.descriptor(project_id)["entry"]
            source = workspace.read_file(project_id, main)["text"]
            title = re.search(r"\\title\s*\{([^{}\r\n]+)\}", source)
            legacy_path = path.removesuffix(".tex") + ".md"
            legacy = ""
            if data.get("migrate") is True and workspace.file_path(project_id, legacy_path).is_file():
                legacy = workspace.read_file(project_id, legacy_path)["text"]
            author = self.server.preferences.read()["author"]
            text = letters.create_letter(kind, manuscript_title=title.group(1) if title else "", comments=comments,
                                         legacy_text=legacy, corresponding_author=author["name"] or author["displayName"],
                                         affiliation=author["affiliation"])
            saved = workspace.save_file(project_id, {"path": path, "text": text})
            return self.json({"file": saved, "changed": True, "comments": len(comments)})

    def link_reply(self, workspace, project_id, data):
        path = letters.LETTER_PATHS["reply"]
        current = workspace.read_file(project_id, path)
        if data.get("version") != current["version"]:
            raise CoreError(409, "回复信已变化，请刷新后重试。")
        next_text, marker = data.get("text"), data.get("marker")
        if (not isinstance(next_text, str) or len(next_text.encode("utf-8")) > 4 * 1024 * 1024
                or not isinstance(marker, str) or not re.fullmatch(r"PaperdeskLink[A-Fa-f0-9]{32}", marker)
                or next_text.count(marker) != 1 or not re.search(r"(?m)^" + re.escape(marker) + r"$", next_text)):
            raise CoreError(400, "引用位置无效，请重新选择回复段落。")
        kind, item_id = data.get("kind"), data.get("id")
        if not isinstance(item_id, str) or len(item_id) > 400:
            raise CoreError(400, "引用标识无效。")
        main, files = self.manuscript_files(workspace, project_id)
        manuscript = None
        if kind == "excerpt":
            anchor = letters.add_excerpt_anchor(files, main, item_id)
            directive = anchor["directive"]
            origin = workspace.read_file(project_id, anchor["path"])
            if origin["text"] != files[origin["path"]]:
                raise CoreError(409, "正文已改变，请重新打开引用选择器。")
            if origin["text"] != anchor["text"]:
                manuscript = workspace.save_file(project_id, {"path": origin["path"], "text": anchor["text"],
                                                               "version": origin["version"]})
        elif kind == "figure":
            figures = letters.manuscript_links(files, main)["figures"]
            if not any(item["id"] == item_id for item in figures):
                raise CoreError(404, "正文中找不到这张带标签的图。")
            directive = letters.figure_directive(item_id)
        else:
            raise CoreError(400, "请选择正文节选或图件。")
        file = workspace.save_file(project_id, {"path": path, "text": next_text.replace(marker, directive, 1),
                                                "version": current["version"]})
        return {"file": file, "manuscript": manuscript}

    @staticmethod
    def disposition(name, inline):
        return f"{'inline' if inline else 'attachment'}; filename*=UTF-8''{quote(name, safe='')}"

    def send_file(self, path, mime, inline):
        return self.packet(200, path.read_bytes(), mime, self.disposition(path.name, inline))


def main():
    parser = argparse.ArgumentParser(description="启动 Paperdesk 论文工作台")
    parser.add_argument("--port", type=int, default=17865)
    parser.add_argument("--workspace", type=Path, default=Path(__file__).resolve().parent.parent / ".paperdesk-workspace")
    parser.add_argument("--open", action="store_true", help="启动后打开默认浏览器")
    parser.add_argument("--no-demo", action="store_true", help="跳过创建示例项目")
    args = parser.parse_args()
    settings_path = default_path()
    preferences = Preferences(settings_path)
    workspace = Workspace(args.workspace.resolve(), preferences=preferences)
    with Server(args.port, workspace, preferences, TemplateLibrary(settings_path.parent / "templates")) as server:
        if not args.no_demo:
            workspace.ensure_demo()
        url = f"http://127.0.0.1:{server.server_port}"
        print(f"Paperdesk  {url}", flush=True)
        print(f"Workspace  {args.workspace.resolve()}", flush=True)
        if args.open:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
