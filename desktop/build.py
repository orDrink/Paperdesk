"""Build the Windows x64 desktop installer with verified upstream runtimes."""

from __future__ import annotations

import argparse
import hashlib
from pathlib import Path
import os
import shutil
import struct
import subprocess
import tempfile
import zlib
from urllib.request import Request, urlopen
from zipfile import ZIP_DEFLATED, ZipFile


DESKTOP = Path(__file__).resolve().parent
ROOT = DESKTOP.parent
BUILD = DESKTOP / ".build"
CACHE = BUILD / "cache"
DIST = ROOT / "dist"
PYTHON_PACKAGE = "python-3.13.17-embed-amd64.zip"
WEBVIEW_PACKAGE = "microsoft.web.webview2.1.0.4370.26.nupkg"
DEPENDENCIES = {
    PYTHON_PACKAGE: (
        "https://www.python.org/ftp/python/3.13.17/" + PYTHON_PACKAGE,
        "9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38",
    ),
    WEBVIEW_PACKAGE: (
        "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4370.26/" + WEBVIEW_PACKAGE,
        "1c0dacac84b70109b3fd42f90c53a0ba942abc3a87590d7a4e0ccd86e4a06cf4",
    ),
}


def sha256(path: Path) -> str:
    with path.open("rb") as content:
        return hashlib.file_digest(content, "sha256").hexdigest()


def download(name: str) -> Path:
    url, expected = DEPENDENCIES[name]
    target = CACHE / name
    if target.is_file() and sha256(target) == expected:
        return target
    partial = target.with_suffix(".pending")
    try:
        request = Request(url, headers={"User-Agent": "Paperdesk desktop builder"})
        with urlopen(request, timeout=45) as response, partial.open("wb") as content:
            shutil.copyfileobj(response, content)
        if sha256(partial) != expected:
            raise ValueError(f"Checksum mismatch: {name}")
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)
    return target


def desktop_icon(path: Path) -> None:
    size = 48

    def pixel(x, y):
        dx, dy = max(7 - x, x - 33, 0), max(7 - y, y - 33, 0)
        if dx * dx + dy * dy > 49:
            return (0, 0, 0, 0)
        outline = ((10.5, 30, 29.25, 30), (12.5, 26.5, 12.5, 9.5), (12.5, 9.5, 23, 9.5),
                   (23, 9.5, 27.5, 14), (27.5, 14, 27.5, 26.5), (27.5, 26.5, 12.5, 26.5),
                   (23, 10, 23, 14.6), (23, 14.6, 27.3, 14.6),
                   (16.1, 18.4, 23.9, 18.4), (16.1, 22.5, 21.3, 22.5))
        for x1, y1, x2, y2 in outline:
            px, py = x2 - x1, y2 - y1
            part = min(1, max(0, ((x - x1) * px + (y - y1) * py) / (px * px + py * py)))
            if (x - x1 - part * px)**2 + (y - y1 - part * py)**2 < 0.64:
                return (255, 255, 255, 255)
        return (20, 62, 131, 255)

    def chunk(kind, contents):
        name = kind.encode("ascii")
        return struct.pack(">I", len(contents)) + name + contents + struct.pack(">I", zlib.crc32(name + contents))

    raw = b"".join(b"\0" + bytes(channel for x in range(size)
                                for channel in pixel((x + 0.5) * 40 / size, (y + 0.5) * 40 / size))
                   for y in range(size))
    png = b"\x89PNG\r\n\x1a\n" + chunk("IHDR", struct.pack(">2I5B", size, size, 8, 6, 0, 0, 0))
    png += chunk("IDAT", zlib.compress(raw)) + chunk("IEND", b"")
    path.write_bytes(struct.pack("<3H4B2H2I", 0, 1, 1, size, size, 0, 0, 1, 32, len(png), 22) + png)


def compile_exe(csc: Path, output: Path, source: str, icon: Path, *, references=(), resource=None) -> None:
    options = ["/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/codepage:65001", f"/out:{output}",
               f"/win32icon:{icon}", f"/win32manifest:{DESKTOP / Path(source).with_suffix('.manifest')}",
               "/reference:System.Windows.Forms.dll", "/reference:System.Drawing.dll"]
    options.extend(f"/reference:{reference}" for reference in references)
    if resource:
        options.append(f"/resource:{resource},Paperdesk.Payload")
    subprocess.run([str(csc), *options, str(DESKTOP / source)], check=True, cwd=ROOT)


def copy_application(target: Path) -> None:
    origin = ROOT / "paperdesk"
    for path in sorted(origin.rglob("*")):
        relative = path.relative_to(origin)
        if path.is_symlink() or not path.is_file():
            continue
        if any(part.startswith(".") or part == "__pycache__" for part in relative.parts):
            continue
        if relative.parts[0] not in {"web", "seed"} and path.suffix != ".py":
            continue
        output = target / "app" / "paperdesk" / relative
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, output)


def package(stage: Path, output: Path) -> None:
    framework = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "Microsoft.NET" / "Framework64" / "v4.0.30319"
    compiler = framework / "csc.exe"
    if not compiler.is_file():
        raise FileNotFoundError("The Windows .NET Framework x64 compiler was not found.")
    distroot = stage / "app"
    distroot.mkdir()
    icon = stage / "Paperdesk.ico"
    desktop_icon(icon)
    runtime = distroot / "runtime"
    runtime.mkdir()
    with ZipFile(download(PYTHON_PACKAGE)) as python:
        python.extractall(runtime)
    (runtime / "python313._pth").write_text("python313.zip\n.\n../app\n", encoding="ascii")

    managed = ["Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll"]
    with ZipFile(download(WEBVIEW_PACKAGE)) as webview:
        for name in managed:
            (distroot / name).write_bytes(webview.read("lib/net462/" + name))
        (distroot / "WebView2Loader.dll").write_bytes(webview.read("runtimes/win-x64/native/WebView2Loader.dll"))
        (distroot / "WebView2-LICENSE.txt").write_bytes(webview.read("LICENSE.txt"))
        (distroot / "WebView2-NOTICE.txt").write_bytes(webview.read("NOTICE.txt"))

    shutil.copy2(ROOT / "LICENSE", distroot / "Paperdesk-LICENSE.txt")
    copy_application(distroot)
    compile_exe(compiler, distroot / "Paperdesk.exe", "Host.cs", icon, references=[distroot / name for name in managed])
    shutil.copy2(DESKTOP / "Host.config", distroot / "Paperdesk.exe.config")
    setup_references = [framework / "System.IO.Compression.dll", framework / "System.IO.Compression.FileSystem.dll",
                        "Microsoft.CSharp.dll"]
    compile_exe(compiler, distroot / "Uninstall.exe", "Setup.cs", icon, references=setup_references)
    runtime_check = [str(runtime / "python.exe"), "-B", "-m", "paperdesk", "--help"]
    subprocess.run(runtime_check, check=True, cwd=distroot, stdout=subprocess.DEVNULL)

    payload = stage / "paperdesk.zip"
    with ZipFile(payload, "w", compression=ZIP_DEFLATED, compresslevel=8) as bundle:
        for path in sorted(distroot.rglob("*")):
            if path.is_file():
                bundle.write(path, path.relative_to(distroot).as_posix())

    installer = stage / "Paperdesk-Setup-x64.exe"
    compile_exe(compiler, installer, "Setup.cs", icon, references=setup_references, resource=payload)
    output.parent.mkdir(parents=True, exist_ok=True)
    os.replace(installer, output)
    checksum = output.with_suffix(".sha256")
    checksum.write_text(f"{sha256(output)}  {output.name}\n", encoding="ascii")
    print(f"{output} ({output.stat().st_size:,} bytes)")
    print(checksum)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DIST / "Paperdesk-Setup-x64.exe")
    args = parser.parse_args()
    CACHE.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="package-", dir=BUILD) as stage:
        package(Path(stage), args.output.resolve())


if __name__ == "__main__":
    main()
