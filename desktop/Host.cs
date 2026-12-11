using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Paperdesk")]
[assembly: AssemblyDescription("科研论文工作台")]
[assembly: AssemblyCompany("Paperdesk")]
[assembly: AssemblyProduct("Paperdesk")]
[assembly: AssemblyVersion("1.3.0.0")]
[assembly: AssemblyFileVersion("1.3.0.0")]
[assembly: TargetFramework(".NETFramework,Version=v4.8", FrameworkDisplayName = ".NET Framework 4.8")]

internal sealed class DesktopOptions
{
    public string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Paperdesk");
    public string Workspace;
    public string SmokeResult;
    public bool NoDemo;
    public int Port = StablePort();

    private static int StablePort()
    {
        using (var sha = SHA256.Create())
        {
            var bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(Environment.UserDomainName + "\\" + Environment.UserName));
            return 18200 + BitConverter.ToUInt16(bytes, 0) % 2000;
        }
    }

    public static DesktopOptions Read(string[] args)
    {
        var options = new DesktopOptions();
        for (var i = 0; i < args.Length; i++)
        {
            if (args[i] == "--no-demo")
            {
                options.NoDemo = true;
                continue;
            }
            if (i + 1 >= args.Length) throw new ArgumentException("缺少启动参数值。");
            var name = args[i];
            var value = args[++i];
            if (name == "--workspace") options.Workspace = Path.GetFullPath(value);
            else if (name == "--data-dir") options.Data = Path.GetFullPath(value);
            else if (name == "--smoke-result") options.SmokeResult = Path.GetFullPath(value);
            else if (name == "--port")
            {
                int port;
                if (!int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out port) ||
                    (port != 0 && (port < 1024 || port > 65535))) throw new ArgumentException("本机端口必须在 1024–65535 内，或用 0 自动分配。");
                options.Port = port;
            }
            else throw new ArgumentException("无法识别的启动参数。");
        }
        Directory.CreateDirectory(options.Data);
        if (options.Workspace == null)
        {
            var preference = Path.Combine(options.Data, "workspace.txt");
            if (File.Exists(preference))
            {
                try
                {
                    var path = File.ReadAllText(preference).Trim();
                    if (Path.IsPathRooted(path))
                    {
                        options.Workspace = Path.GetFullPath(path);
                        options.NoDemo = true;
                    }
                }
                catch (ArgumentException) { }
            }
        }
        options.Workspace = options.Workspace ?? Path.Combine(options.Data, "Workspace");
        return options;
    }
}

internal static class Desktop
{
    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        DesktopOptions options = null;
        try
        {
            options = DesktopOptions.Read(args);
            using (var mutex = new Mutex(false, "Local\\PaperdeskDesktop-" + options.Port))
            {
                var acquired = false;
                try { acquired = options.Port == 0 || mutex.WaitOne(0); }
                catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) throw new InvalidOperationException("Paperdesk 已在运行。");
                try
                {
                    using (var window = new Workbench(options))
                    {
                        Application.Run(window);
                        return window.ExitCode;
                    }
                }
                finally { if (options.Port != 0) mutex.ReleaseMutex(); }
            }
        }
        catch (Exception exception)
        {
            if (options != null && options.SmokeResult != null) File.WriteAllText(options.SmokeResult, exception.Message);
            else MessageBox.Show(exception.Message, "Paperdesk", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}

internal sealed class Workbench : Form
{
    private static readonly IntPtr PerMonitorV2 = new IntPtr(-4);
    [DllImport("user32.dll")]
    private static extern IntPtr GetWindowDpiAwarenessContext(IntPtr window);
    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AreDpiAwarenessContextsEqual(IntPtr first, IntPtr second);
    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr window);

    private readonly DesktopOptions options;
    private readonly WebView2 browser;
    private readonly Label startup;
    private Process service;
    private Uri origin;
    private CancellationTokenSource serviceStartup;
    private bool started;
    private bool checking;
    private bool stopping;
    private bool checkingClose;
    private bool closeConfirmed;
    private bool switchingWorkspace;
    public int ExitCode { get; private set; }

    public Workbench(DesktopOptions options)
    {
        this.options = options;
        Text = "Paperdesk · 科研论文工作台";
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1380, 910);
        MinimumSize = new Size(700, 430);
        AutoScaleDimensions = new SizeF(96f, 96f);
        AutoScaleMode = AutoScaleMode.Dpi;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        if (options.SmokeResult != null)
        {
            ShowInTaskbar = false;
            Opacity = 0;
        }
        browser = new WebView2 {Dock = DockStyle.Fill, Visible = false, AllowExternalDrop = false};
        startup = new Label {
            Text = "正在启动 Paperdesk…", Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
            ForeColor = Color.FromArgb(20, 62, 158),
            BackColor = Color.FromArgb(246, 247, 248), Font = new Font("Segoe UI", 14f)
        };
        Controls.Add(browser);
        Controls.Add(startup);
        Shown += Initialize;
        FormClosing += ConfirmClose;
        FormClosed += delegate { stopping = true; StopService(); };
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        var area = Screen.FromHandle(Handle).WorkingArea;
        MinimumSize = new Size(Math.Min(MinimumSize.Width, area.Width), Math.Min(MinimumSize.Height, area.Height));
        if (Size.Width > area.Width || Size.Height > area.Height)
        {
            Size = new Size(Math.Min(Size.Width, area.Width), Math.Min(Size.Height, area.Height));
            Location = new Point(area.Left + (area.Width - Width) / 2, area.Top + (area.Height - Height) / 2);
        }
    }

    private async void Initialize(object sender, EventArgs e)
    {
        try
        {
            CoreWebView2Environment.GetAvailableBrowserVersionString();
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(options.Data, "WebView"));
            if (stopping) return;
            await browser.EnsureCoreWebView2Async(environment);
            if (stopping) return;
            browser.CoreWebView2.Settings.AreDevToolsEnabled = false;
            browser.CoreWebView2.Settings.IsStatusBarEnabled = false;
            browser.CoreWebView2.NavigationStarting += ProtectOrigin;
            browser.CoreWebView2.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs a) { a.Handled = true; };
            browser.CoreWebView2.NavigationCompleted += NavigationCompleted;
            browser.CoreWebView2.DownloadStarting += DownloadStarting;
            browser.CoreWebView2.WebMessageReceived += WorkspaceCommandReceived;
            await LaunchWorkspace();
        }
        catch (WebView2RuntimeNotFoundException)
        {
            Fail("找不到 Microsoft Edge WebView2 Runtime。请安装 WebView2 Evergreen Runtime 后再次启动。");
        }
        catch (Exception exception)
        {
            if (!stopping) Fail("Paperdesk 启动失败。\r\n" + exception.Message);
        }
    }

    private async Task LaunchWorkspace()
    {
        started = false;
        startup.Text = "正在载入论文工作区…";
        startup.Visible = true;
        browser.Visible = false;
        StopService();
        var python = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "runtime", "python.exe");
        if (!File.Exists(python)) throw new FileNotFoundException("Paperdesk 运行组件缺失，请重新安装。");
        Directory.CreateDirectory(options.Workspace);
        var process = new Process
        {
            StartInfo = new ProcessStartInfo(python)
            {
                Arguments = "-X utf8 -B -m paperdesk --port " + options.Port + " --workspace " + Quote(options.Workspace) + (options.NoDemo ? " --no-demo" : ""),
                WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            }
        };
        var errorText = new StringBuilder();
        AddInstalledTools(process.StartInfo);
        process.StartInfo.EnvironmentVariables["PAPERDESK_SETTINGS_PATH"] = Path.Combine(options.Data, "preferences.json");
        process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
        {
            if (e.Data == null) return;
            lock (errorText) if (errorText.Length < 6000) errorText.AppendLine(e.Data);
        };
        service = process;
        serviceStartup = new CancellationTokenSource();
        process.Start();
        process.BeginErrorReadLine();
        var line = process.StandardOutput.ReadLineAsync();
        var timeout = Task.Delay(TimeSpan.FromSeconds(25), serviceStartup.Token);
        var completed = await Task.WhenAny(line, timeout);
        if (stopping) return;
        if (completed != line) throw new InvalidOperationException("论文工作区在 25 秒内未完成启动。");
        var announcement = await line;
        const string prefix = "Paperdesk  ";
        Uri endpoint;
        if (announcement == null || !announcement.StartsWith(prefix, StringComparison.Ordinal) ||
            !Uri.TryCreate(announcement.Substring(prefix.Length), UriKind.Absolute, out endpoint) ||
            endpoint.Scheme != "http" || endpoint.Host != "127.0.0.1" ||
            (options.Port != 0 && endpoint.Port != options.Port))
        {
            if (process.HasExited) process.WaitForExit();
            lock (errorText) throw new InvalidOperationException("无法启动本机工作台服务。\r\n" + errorText.ToString().Trim());
        }
        origin = endpoint;
        browser.CoreWebView2.Navigate(origin.AbsoluteUri);
    }

    private void ProtectOrigin(object sender, CoreWebView2NavigationStartingEventArgs e)
    {
        Uri requested;
        if (origin == null || !Uri.TryCreate(e.Uri, UriKind.Absolute, out requested) ||
            requested.Scheme != origin.Scheme || requested.Host != origin.Host || requested.Port != origin.Port)
            e.Cancel = true;
    }

    private void WorkspaceCommandReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        var page = origin;
        if (!started || stopping || page == null ||
            !string.Equals(e.Source, page.AbsoluteUri, StringComparison.Ordinal)) return;
        string command;
        try { command = e.TryGetWebMessageAsString(); }
        catch (ArgumentException) { return; }
        catch (InvalidOperationException) { return; }
        if (command != "selectWorkspace" && command != "openWorkspace") return;
        // Run native dialogs after the WebView callback has returned.
        BeginInvoke(new Action(async delegate
        {
            if (!started || stopping || switchingWorkspace || page != origin || browser.Source != page) return;
            switchingWorkspace = true;
            try
            {
                if (command == "selectWorkspace") await SelectWorkspace();
                else OpenWorkspace();
            }
            catch (Exception exception)
            {
                if (!stopping) MessageBox.Show(this, exception.Message, "Paperdesk", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally { switchingWorkspace = false; }
        }));
    }

    private void DownloadStarting(object sender, CoreWebView2DownloadStartingEventArgs e)
    {
        var deferral = e.GetDeferral();
        e.Handled = true;
        // The event handler returns before the native file dialog starts its message loop.
        BeginInvoke(new Action(delegate
        {
            try
            {
                using (var dialog = new SaveFileDialog())
                {
                    dialog.FileName = Path.GetFileName(e.ResultFilePath);
                    dialog.Title = "保存 Paperdesk 导出文件";
                    dialog.OverwritePrompt = true;
                    if (dialog.ShowDialog(this) == DialogResult.OK) e.ResultFilePath = dialog.FileName;
                    else e.Cancel = true;
                }
            }
            finally { deferral.Complete(); }
        }));
    }

    private async void NavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (stopping || checking) return;
        if (!e.IsSuccess)
        {
            if (!started) Fail("编辑器未能载入本机工作区。");
            return;
        }
        started = true;
        startup.Visible = false;
        browser.Visible = true;
        browser.Focus();
        if (options.SmokeResult == null) return;
        checking = true;
        try
        {
            var value = "";
            for (var attempt = 0; attempt < 50 && !stopping; attempt++)
            {
                value = await browser.CoreWebView2.ExecuteScriptAsync("document.title.startsWith('Paperdesk') && document.querySelector('#projectName')?.innerText !== '选择项目' && document.querySelector('#center article') !== null");
                if (value == "true") break;
                await Task.Delay(200);
            }
            if (value != "true") throw new InvalidOperationException("未在原生窗口中找到已载入的 Paperdesk 示例稿。");
            await browser.CoreWebView2.ExecuteScriptAsync("document.getElementById('projectSelector')?.click()");
            for (var attempt = 0; attempt < 25 && !stopping; attempt++)
            {
                value = await browser.CoreWebView2.ExecuteScriptAsync(
                    "document.querySelector('dialog[open] [data-action=switch-workspace]') !== null && document.querySelector('dialog[open] [data-action=open-workspace]') !== null");
                if (value == "true") break;
                await Task.Delay(200);
            }
            if (value != "true") throw new InvalidOperationException("未找到已整合到项目菜单的工作区命令。");
            var nativeDpi = GetDpiForWindow(Handle);
            var webDpi = GetDpiForWindow(browser.Handle);
            var nativeAware = AreDpiAwarenessContextsEqual(GetWindowDpiAwarenessContext(Handle), PerMonitorV2);
            var webAware = AreDpiAwarenessContextsEqual(GetWindowDpiAwarenessContext(browser.Handle), PerMonitorV2);
            var scale = await browser.CoreWebView2.ExecuteScriptAsync("window.devicePixelRatio");
            double rasterScale;
            if (!nativeAware || !webAware || nativeDpi == 0 || webDpi != nativeDpi ||
                !double.TryParse(scale, NumberStyles.Float, CultureInfo.InvariantCulture, out rasterScale) ||
                Math.Abs(rasterScale - nativeDpi / 96d * browser.ZoomFactor) > 0.02)
                throw new InvalidOperationException(string.Format(CultureInfo.InvariantCulture,
                    "DPI verification failed: native={0}/{1}, WebView={2}/{3}, devicePixelRatio={4}, zoom={5}.",
                    nativeAware, nativeDpi, webAware, webDpi, scale, browser.ZoomFactor));
            File.WriteAllText(options.SmokeResult, string.Format(CultureInfo.InvariantCulture,
                "Native Paperdesk WebView and manuscript ready.{0}Workspace actions integrated in project menu.{0}PerMonitorV2: native window and WebView.{0}DPI={1}; WebViewDPI={2}; devicePixelRatio={3}; zoom={4}.",
                Environment.NewLine, nativeDpi, webDpi, scale, browser.ZoomFactor));
            Close();
        }
        catch (Exception exception) { Fail(exception.Message); }
    }

    private async Task SelectWorkspace()
    {
        if (!started) return;
        if (await HasUnsavedChanges())
        {
            MessageBox.Show(this, "请先保存当前编辑的稿件。", "切换论文工作区");
            return;
        }
        using (var dialog = new FolderBrowserDialog())
        {
            dialog.Description = "选择包含 Paperdesk 论文项目的工作区目录";
            dialog.SelectedPath = options.Workspace;
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            var oldWorkspace = options.Workspace;
            var oldNoDemo = options.NoDemo;
            options.Workspace = Path.GetFullPath(dialog.SelectedPath);
            options.NoDemo = true;
            try
            {
                await LaunchWorkspace();
                File.WriteAllText(Path.Combine(options.Data, "workspace.txt"), options.Workspace);
            }
            catch (Exception exception)
            {
                options.Workspace = oldWorkspace;
                options.NoDemo = oldNoDemo;
                Fail("无法切换论文工作区。\r\n" + exception.Message);
            }
        }
    }

    private async Task<bool> HasUnsavedChanges()
    {
        var state = await browser.CoreWebView2.ExecuteScriptAsync(
            "document.documentElement.dataset.unsaved === 'true' || document.querySelector('#editorTabs .unsaved-dot') !== null || /未保存|保存中|保存遇到问题/.test(document.getElementById('saveStatus')?.innerText ?? '')");
        return state == "true";
    }

    private async void ConfirmClose(object sender, FormClosingEventArgs e)
    {
        if (!started || closeConfirmed || ExitCode != 0 || options.SmokeResult != null ||
            e.CloseReason == CloseReason.WindowsShutDown || e.CloseReason == CloseReason.TaskManagerClosing) return;
        e.Cancel = true;
        if (checkingClose) return;
        checkingClose = true;
        try
        {
            if (await HasUnsavedChanges() &&
                MessageBox.Show(this, "当前稿件有待保存的更改。仍然退出 Paperdesk？", "Paperdesk",
                    MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
        }
        catch (InvalidOperationException) { }
        finally { checkingClose = false; }
        closeConfirmed = true;
        Close();
    }

    private void OpenWorkspace()
    {
        if (Directory.Exists(options.Workspace))
            Process.Start(new ProcessStartInfo(options.Workspace) {UseShellExecute = true});
    }

    private static void AddInstalledTools(ProcessStartInfo start)
    {
        var programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var userPrograms = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs");
        var path = start.EnvironmentVariables["PATH"] ?? string.Empty;
        foreach (var root in new[] { programFiles, userPrograms })
        {
            var git = Path.Combine(root, "Git", "cmd");
            var tex = Path.Combine(root, "MiKTeX", "miktex", "bin", "x64");
            if (File.Exists(Path.Combine(git, "git.exe"))) path += ";" + git;
            if (File.Exists(Path.Combine(tex, "pdflatex.exe"))) path += ";" + tex;
        }
        if (!HasGit(path))
        {
            var codexGit = FindCodexGit();
            if (codexGit != null) path += ";" + codexGit;
        }
        start.EnvironmentVariables["PATH"] = path;
    }

    private static bool HasGit(string path)
    {
        foreach (var directory in path.Split(Path.PathSeparator))
        {
            if (string.IsNullOrWhiteSpace(directory)) continue;
            try { if (File.Exists(Path.Combine(directory.Trim('"'), "git.exe"))) return true; }
            catch (ArgumentException) { }
        }
        return false;
    }

    private static string FindCodexGit()
    {
        var powershell = Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe");
        if (!File.Exists(powershell)) return null;
        try
        {
            var script = "Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' -ErrorAction SilentlyContinue | " +
                         "Sort-Object Version -Descending | Select-Object -ExpandProperty InstallLocation";
            using (var process = Process.Start(new ProcessStartInfo(powershell, "-NoProfile -NonInteractive -Command " + Quote(script))
            {
                UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true
            }))
            {
                if (!process.WaitForExit(2500))
                {
                    process.Kill();
                    return null;
                }
                foreach (var location in process.StandardOutput.ReadToEnd().Split('\n'))
                {
                    if (string.IsNullOrWhiteSpace(location)) continue;
                    var git = Path.Combine(location.Trim(), "dependencies", "native", "git", "cmd");
                    if (File.Exists(Path.Combine(git, "git.exe"))) return git;
                }
            }
        }
        catch (System.ComponentModel.Win32Exception) { }
        catch (IOException) { }
        return null;
    }

    private static string Quote(string value)
    {
        var trailing = value.Length - value.TrimEnd('\\').Length;
        return "\"" + value + new string('\\', trailing) + "\"";
    }

    private void StopService()
    {
        if (serviceStartup != null)
        {
            serviceStartup.Cancel();
            serviceStartup.Dispose();
            serviceStartup = null;
        }
        var process = service;
        service = null;
        if (process == null) return;
        try
        {
            if (!process.HasExited)
            {
                process.Kill();
                process.WaitForExit(2000);
            }
        }
        catch (InvalidOperationException) { }
        finally { process.Dispose(); }
    }

    private void Fail(string message)
    {
        ExitCode = 1;
        if (options.SmokeResult != null) File.WriteAllText(options.SmokeResult, message);
        else MessageBox.Show(this, message, "Paperdesk", MessageBoxButtons.OK, MessageBoxIcon.Error);
        Close();
    }
}
