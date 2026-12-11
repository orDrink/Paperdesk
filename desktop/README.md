# Paperdesk Windows 桌面版

从 [GitHub Releases](https://github.com/orDrink/Paperdesk/releases/latest) 下载并运行 `Paperdesk-Setup-x64.exe`。安装器在当前用户下安装程序，并在开始菜单和 Windows 的已安装应用列表登记 Paperdesk。安装目录为 `%LOCALAPPDATA%\Programs\Paperdesk`。

从开始菜单打开 Paperdesk，编辑器占满独立 Windows 窗口的内容区域。窗口按所在显示器的 DPI 绘制。桌面应用管理本机服务的启动和停止，关闭窗口后服务退出。

默认论文工作区为 `%LOCALAPPDATA%\Paperdesk\Workspace`。已有项目可通过左侧项目名打开项目窗口，点「切换论文工作区」选用原来的 `.paperdesk-workspace` 目录。切换后会记住选中的工作区。卸载程序保留论文工作区和用户数据。

作者、Agent、GitHub 和编辑器偏好保存在 `%LOCALAPPDATA%\Paperdesk\preferences.json`，模板库保存在同级 `templates`。安装升级时可继续沿用同一个工作区和用户目录。

## 运行条件

- Windows 10 或 11 x64，使用系统 .NET Framework 4.8 和 Microsoft Edge WebView2 Evergreen Runtime。Windows 11 通常已提供所需运行环境。[Microsoft 说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)
- 安装包内含 CPython。TeX PDF 编译使用本机的 MiKTeX 或 TeX Live，协作使用本机 Git。模型 API 及 Codex CLI 使用应用内配置或桌面进程继承的环境变量。
- 安装程序没有 Authenticode 签名。在 PowerShell 中运行 `Get-FileHash -Algorithm SHA256 .\Paperdesk-Setup-x64.exe` 并与同一 Release 的 `.sha256` 文件比对。

## 从源码构建

在 Windows x64 上准备 .NET Framework 4.8 和 Python 3.11 或更新版本，然后在项目根目录运行 `python desktop/build.py`。构建器下载并核验固定版本的官方 CPython 和 WebView2 SDK，再由 .NET Framework 的 C# 编译器生成应用和安装程序。安装包和 SHA-256 文件默认输出到 `dist/`。

安装包附带 Paperdesk、WebView2 SDK 和 CPython 的许可证，以及 WebView2 SDK 的第三方声明。需要访问 Python.org 和 NuGet.org 下载构建依赖。
