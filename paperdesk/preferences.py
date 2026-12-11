"""Local editor preferences and per-user credentials, separate from projects."""

from __future__ import annotations

import base64
import ctypes
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from . import assistant


DEFAULTS = {
    "agent": {"provider": "auto", "endpoint": "", "model": "", "codexModel": "", "context": "none"},
    "github": {"mode": "local", "username": "", "remote": ""},
    "author": {"name": "", "email": "", "displayName": "", "affiliation": ""},
    "editor": {"fontSize": 15, "fontFamily": "system", "theme": "light", "defaultView": "visual",
               "defaultEngine": "pdflatex", "autoSave": True},
}
CHOICES = {
    "provider": {"auto", "demo", "api", "codex"},
    "context": {"none", "selection", "document"},
    "mode": {"local", "token", "ssh"},
    "fontFamily": {"system", "serif", "sans"},
    "theme": {"light", "dark", "system"},
    "defaultView": {"visual", "source"},
    "defaultEngine": {"auto", "pdflatex", "xelatex", "lualatex", "tectonic"},
}
LIMITS = {"endpoint": 2048, "model": 160, "codexModel": 160, "username": 39, "remote": 500,
          "name": 120, "email": 180, "displayName": 120, "affiliation": 200}
GITHUB_LOGIN = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}\Z")
GITHUB_REPO_PATH = re.compile(r"/[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]+/?\Z")
GITHUB_SSH = re.compile(r"(?:git@github\.com:|ssh://git@github\.com/)[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]+\Z")
MAX_SETTINGS_BYTES = 64 * 1024


def default_path() -> Path:
    explicit = os.environ.get("PAPERDESK_SETTINGS_PATH")
    if explicit:
        return Path(explicit).expanduser()
    if os.name == "nt":
        parent = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "Paperdesk"
    else:
        parent = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "paperdesk"
    return parent / "preferences.json"


class _Blob(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.POINTER(ctypes.c_ubyte))]


def _dpapi(data: bytes, *, decrypt: bool = False) -> bytes:
    """Use Windows current-user data protection, without a UI prompt."""
    if os.name != "nt":
        raise OSError("Windows Data Protection is unavailable.")
    crypto = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    fn = crypto.CryptUnprotectData if decrypt else crypto.CryptProtectData
    description_type = ctypes.POINTER(ctypes.c_wchar_p) if decrypt else ctypes.c_wchar_p
    fn.argtypes = [ctypes.POINTER(_Blob), description_type, ctypes.c_void_p, ctypes.c_void_p,
                   ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(_Blob)]
    fn.restype = ctypes.c_int
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    buffer = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    source = _Blob(len(data), buffer)
    output = _Blob()
    if not fn(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(output)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(output.data, output.size)
    finally:
        kernel.LocalFree(output.data)


def _git_https_url(remote: str) -> str:
    try:
        url = urlsplit(remote)
        if (url.scheme == "https" and url.hostname == "github.com" and url.port in {None, 443}
                and url.username is None and not url.query and not url.fragment
                and GITHUB_REPO_PATH.fullmatch(url.path)):
            if url.path.rstrip("/").rsplit("/", 1)[1] not in {".", ".."}:
                return "https://github.com" + url.path.rstrip("/")
    except (TypeError, ValueError):
        pass
    return ""


def _string(value: object, label: str, limit: int) -> str:
    if not isinstance(value, str) or len(value) > limit or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise ValueError(f"{label} 应为最多 {limit} 字的单行文本。")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise ValueError(f"{label} 包含无效字符。") from exc
    return value.strip()


def _normalize_field(key: str, value):
    if key in CHOICES:
        if not isinstance(value, str) or value not in CHOICES[key]:
            raise ValueError(f"设置 {key} 的选项无效。")
        return value
    if key == "fontSize":
        if type(value) is not int or not 13 <= value <= 22:
            raise ValueError("编辑字号应为 13 至 22。")
        return value
    if key == "autoSave":
        if type(value) is not bool:
            raise ValueError("自动保存设置无效。")
        return value
    normalized = _string(value, key, LIMITS[key])
    if key == "endpoint" and normalized:
        assistant._endpoint(normalized)
    if key == "username" and normalized and not GITHUB_LOGIN.fullmatch(normalized):
        raise ValueError("GitHub 用户名格式无效。")
    if key == "remote" and normalized and not (_git_https_url(normalized) or GITHUB_SSH.fullmatch(normalized)):
        raise ValueError("请输入 GitHub.com 的无凭据 HTTPS 或 SSH 仓库地址。")
    if key == "email" and normalized and not re.fullmatch(r"[^\s@<>]+@[^\s@<>]+", normalized):
        raise ValueError("作者邮箱格式无效。")
    return normalized


def _atomic_store(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".settings-", delete=False) as file:
        target = Path(file.name)
        try:
            file.write(payload)
            file.flush()
            os.fsync(file.fileno())
        except OSError:
            file.close()
            target.unlink(missing_ok=True)
            raise
        finally:
            file.close()
    try:
        os.replace(target, path)
    finally:
        target.unlink(missing_ok=True)


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _credential_from_git(username: str, remote: str) -> str:
    lines = ["protocol=https", "host=github.com"]
    if username:
        lines.append("username=" + username)
    if path := urlsplit(_git_https_url(remote)).path:
        lines.append("path=" + path.lstrip("/"))
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="never")
    for extra in ([], ["-c", "credential.helper=", "-c", "credential.helper=wincred"]):
        if extra and os.name != "nt":
            continue
        try:
            result = subprocess.run(
                ["git", *extra, "credential", "fill"],
                input=("\n".join(lines) + "\n\n").encode(),
                capture_output=True, env=env, timeout=10,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.TimeoutExpired):
            return ""
        if result.returncode == 0:
            sections = dict(line.split("=", 1) for line in result.stdout.decode("utf-8", "replace").splitlines() if "=" in line)
            key = sections.get("password", "")
            if key and all(33 <= ord(c) <= 126 for c in key):
                return key
    return ""


def _ssh_login() -> str:
    try:
        result = subprocess.run(["ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
                                 "-o", "ConnectTimeout=8", "git@github.com"],
                                input=b"", capture_output=True, timeout=12,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ValueError("无法验证 GitHub SSH。请确认 SSH 已安装，可信主机密钥和账户密钥已在本机配置。") from exc
    response = (result.stdout + result.stderr).decode("utf-8", "replace")
    found = re.search(r"Hi ([A-Za-z0-9-]+)! You've successfully authenticated", response)
    if not found:
        raise ValueError("GitHub SSH 尚未验证。请先在本机配置 GitHub SSH 密钥和可信主机。")
    return found.group(1)


class Preferences:
    def __init__(self, path: Path | None = None):
        self.path = Path(path or default_path()).expanduser().resolve()
        self._lock = threading.RLock()
        self._session: dict[str, dict] = {}
        self._secure: dict[str, str] = {}
        self._sections = {group: dict(defaults) for group, defaults in DEFAULTS.items()}
        self._configured = False
        self._load()

    def _load(self):
        if not self.path.is_file():
            return
        try:
            with self.path.open("rb") as file:
                raw = file.read(MAX_SETTINGS_BYTES + 1)
            if len(raw) > MAX_SETTINGS_BYTES:
                raise ValueError("设置文件过长")
            stored = json.loads(raw)
            if not isinstance(stored, dict):
                raise ValueError("设置格式无效")
            for group, defaults in DEFAULTS.items():
                values = stored.get(group, {})
                if isinstance(values, dict):
                    for key in defaults.keys() & values.keys():
                        try:
                            self._sections[group][key] = _normalize_field(key, values[key])
                        except ValueError:
                            pass
            secure = stored.get("secure", {})
            if isinstance(secure, dict):
                self._secure = {key: secure[key] for key in {"agent", "github"} & secure.keys() if isinstance(secure[key], str)}
            self._configured = True
        except (OSError, UnicodeError, ValueError):
            # Keep defaults usable. A later explicit save can repair invalid settings.
            pass

    def _credential(self, key: str) -> tuple[dict, str]:
        if key in self._session:
            return self._session[key], "session"
        protected = self._secure.get(key)
        if protected:
            try:
                value = json.loads(_dpapi(base64.b64decode(protected, validate=True), decrypt=True))
                if isinstance(value, dict) and value.get("value"):
                    return value, "windows"
            except (OSError, UnicodeError, ValueError):
                pass
        return {}, "none"

    def author(self) -> dict:
        with self._lock:
            return dict(self._sections["author"])

    def default_engine(self) -> str:
        with self._lock:
            return self._sections["editor"]["defaultEngine"]

    def read(self) -> dict:
        with self._lock:
            result = {group: dict(values) for group, values in self._sections.items()}
            for group, field in (("agent", "key"), ("github", "token")):
                value, storage = self._credential(group)
                result[group].update({field + "Configured": bool(value), field + "Storage": storage})
            result.update(configured=self._configured, secureStorage=os.name == "nt")
            return result

    def _change_credential(self, group, incoming, previous_agent, sections, secure, session):
        field, clear, remember = ("apiKey", "clearKey", "rememberKey") if group == "agent" else ("token", "clearToken", "rememberToken")
        for switch in (clear, remember):
            if switch in incoming and type(incoming[switch]) is not bool:
                raise ValueError(f"凭据设置 {switch} 无效。")
        token = _string(incoming.get(field, ""), field, 4096)
        if any(ord(c) < 33 or ord(c) > 126 for c in token):
            raise ValueError("凭据包含无效字符。")
        endpoint = ""
        invalidate = False
        if group == "agent":
            default = assistant.configuration()["endpoint"]
            previous_endpoint = assistant._endpoint(previous_agent["endpoint"] or default)[0]
            endpoint = assistant._endpoint(sections[group]["endpoint"] or default)[0]
            invalidate = previous_endpoint != endpoint
        if not token and remember in incoming and not incoming.get(clear) and not invalidate:
            existing, storage = self._credential(group)
            if existing and incoming[remember] != (storage == "windows"):
                token = existing["value"]
        if incoming.get(clear) or token or invalidate:
            secure.pop(group, None)
            session.pop(group, None)
        if not token or incoming.get(clear):
            return
        record = {"value": token}
        if endpoint:
            record["endpoint"] = endpoint
        if incoming.get(remember) and os.name == "nt":
            try:
                secure[group] = base64.b64encode(_dpapi(json.dumps(record).encode())).decode("ascii")
                return
            except OSError:
                pass
        session[group] = record

    def update(self, updates: dict) -> dict:
        with self._lock:
            sections = {group: dict(values) for group, values in self._sections.items()}
            secure = dict(self._secure)
            session = dict(self._session)
            for group, values in sections.items():
                if group not in updates:
                    continue
                incoming = updates[group]
                if not isinstance(incoming, dict):
                    raise ValueError(f"设置 {group} 需要对象。")
                for key in values.keys() & incoming.keys():
                    values[key] = _normalize_field(key, incoming[key])
                if group in {"agent", "github"}:
                    self._change_credential(group, incoming, self._sections["agent"], sections, secure, session)
            _atomic_store(self.path, {"version": 1, **sections, "secure": secure})
            self._sections, self._secure, self._session = sections, secure, session
            self._configured = True
            return self.read()

    def agent_request(self, data: dict) -> dict:
        """Supply defaults and keep any stored key tied to the selected service URL."""
        with self._lock:
            settings = self._sections["agent"]
            runtime = assistant.configuration()
            result = dict(data)
            preferred = settings["provider"] if settings["provider"] != "auto" else runtime["default_provider"]
            result["provider"] = result.get("provider") or preferred
            if result["provider"] == "auto":
                result["provider"] = preferred
            if result["provider"] == "api":
                result["endpoint"] = result.get("endpoint") or settings["endpoint"] or runtime["endpoint"]
                result["model"] = result.get("model") or settings["model"] or runtime["model"]
                if not result.get("api_key"):
                    key, _ = self._credential("agent")
                    endpoint = assistant._endpoint(_string(result["endpoint"], "API 地址", 2048))[0]
                    if key.get("endpoint") == endpoint:
                        result["api_key"] = key["value"]
            elif result["provider"] == "codex":
                if not result.get("model") and settings["codexModel"]:
                    result["model"] = settings["codexModel"]
            return result

    def check_github(self) -> dict:
        with self._lock:
            config = dict(self._sections["github"])
            stored, _ = self._credential("github")
        method = config["mode"]
        if method == "ssh":
            login = _ssh_login()
        else:
            token = stored.get("value") if method == "token" else _credential_from_git(config["username"], config["remote"])
            if not token:
                raise ValueError("未找到 GitHub 凭据。请先在 Git 中登录，或在此设置访问令牌。")
            request = Request("https://api.github.com/user", headers={
                "Accept": "application/vnd.github+json", "Authorization": "Bearer " + token,
                "User-Agent": "Paperdesk", "X-GitHub-Api-Version": "2022-11-28",
            })
            try:
                with build_opener(_NoRedirect()).open(request, timeout=12) as response:
                    data = json.loads(response.read(256 * 1024))
                login = data.get("login") if isinstance(data, dict) else ""
            except HTTPError as exc:
                raise ValueError(f"GitHub 返回 HTTP {exc.code}。请检查身份凭据和访问权限。") from exc
            except (OSError, ValueError) as exc:
                raise ValueError("无法验证 GitHub，请检查网络和凭据。") from exc
        if not isinstance(login, str) or not GITHUB_LOGIN.fullmatch(login):
            raise ValueError("未取得可识别的 GitHub 用户名。")
        expected = config["username"]
        if expected and expected.lower() != login.lower():
            raise ValueError(f"当前凭据属于 {login}，与填写的 GitHub 用户名不一致。")
        return {"ok": True, "login": login, "method": method}

    def git_environment(self, remote: str, env: dict) -> bool:
        """Apply credentials only to a requested GitHub HTTPS repository, without touching Git config."""
        url = _git_https_url(remote)
        if not url:
            return False
        with self._lock:
            config = dict(self._sections["github"])
            stored, _ = self._credential("github")
        token = stored.get("value") if config["mode"] == "token" else ""
        if config["mode"] == "token" and not token:
            raise ValueError("请先在 GitHub 设置中填写并保存访问令牌。")
        config_values = {}
        if token:
            header = base64.b64encode(("x-access-token:" + token).encode("ascii")).decode("ascii")
            config_values.update({
                "credential.helper": "",
                f"http.{url}.extraHeader": "Authorization: Basic " + header,
                f"http.{url}.followRedirects": "false",
                f"http.{url}.sslVerify": "true",
            })
            for name in tuple(env):
                if (name.startswith("GIT_TRACE") or name.startswith(("GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_"))
                        or name in {"GIT_CURL_VERBOSE", "GIT_SSL_NO_VERIFY", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"}):
                    env.pop(name)
        elif config["mode"] == "local" and config["username"]:
            config_values["credential.https://github.com.username"] = config["username"]
        if config_values:
            try:
                count = max(0, int(env.get("GIT_CONFIG_COUNT", "0")))
            except ValueError:
                count = 0
            for index, (name, value) in enumerate(config_values.items(), count):
                env[f"GIT_CONFIG_KEY_{index}"], env[f"GIT_CONFIG_VALUE_{index}"] = name, value
            env["GIT_CONFIG_COUNT"] = str(count + len(config_values))
        return bool(token)
