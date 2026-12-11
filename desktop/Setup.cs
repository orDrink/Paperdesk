using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Paperdesk Setup")]
[assembly: AssemblyDescription("Paperdesk Windows 安装程序")]
[assembly: AssemblyCompany("Paperdesk")]
[assembly: AssemblyProduct("Paperdesk")]
[assembly: AssemblyVersion("1.3.0.0")]
[assembly: AssemblyFileVersion("1.3.0.0")]

internal static class Setup
{
    private const string Version = "1.3.0";
    private const string Marker = ".paperdesk-installed";
    private const string MarkerValue = "Paperdesk d2b091c4-3182-45d6-b56d-b5711f07665c";
    private const string RegistryLocation = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Paperdesk";
    private const string Package = "Paperdesk.Payload";
    private const string HostFile = "Paperdesk.exe";
    private const string RemoveFile = "Uninstall.exe";

    private static string DefaultInstall
    {
        get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Paperdesk"); }
    }

    private static string Shortcut
    {
        get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Paperdesk.lnk"); }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string resultPath = null;
        try
        {
            if (args.Length == 2 && args[0] == "--uninstall-worker")
            {
                CompleteUninstall(int.Parse(args[1]));
                return 0;
            }
            if (Path.GetFileName(Application.ExecutablePath).Equals(RemoveFile, StringComparison.OrdinalIgnoreCase))
            {
                if (args.Length != 0 || !IsPath(Path.GetDirectoryName(Application.ExecutablePath), DefaultInstall))
                    throw new InvalidOperationException("请从 Windows 设置的应用列表卸载 Paperdesk。");
                if (MessageBox.Show("卸载 Paperdesk 程序？论文工作区和编辑器个人设置将保留。", "卸载 Paperdesk",
                    MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return 0;
                StartUninstall();
                return 0;
            }
            if (args.Length == 3 && args[0] == "--test-install")
            {
                var testPath = Path.GetFullPath(args[1]);
                resultPath = Path.GetFullPath(args[2]);
                if (!Path.GetFileName(testPath).StartsWith("Paperdesk-Test-", StringComparison.Ordinal))
                    throw new InvalidOperationException("测试安装目录必须以 Paperdesk-Test- 开头。");
                Install(testPath, false);
                File.WriteAllText(resultPath, "Paperdesk installation verified: " + testPath);
                return 0;
            }
            if (args.Length != 0) throw new ArgumentException("安装参数无效。");
            if (!Environment.Is64BitOperatingSystem)
                throw new PlatformNotSupportedException("此安装包适用于 64 位 Windows。");
            var question = "安装 Paperdesk " + Version + " 到当前 Windows 账户？\r\n\r\n目标目录：\r\n" + DefaultInstall;
            if (MessageBox.Show(question, "安装 Paperdesk", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes)
                return 0;
            Install(DefaultInstall, true);
            if (MessageBox.Show("安装完成。现在打开 Paperdesk？", "Paperdesk", MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                Process.Start(new ProcessStartInfo(Path.Combine(DefaultInstall, HostFile)) {UseShellExecute = true});
            return 0;
        }
        catch (Exception exception)
        {
            if (resultPath == null) MessageBox.Show(exception.Message, "Paperdesk", MessageBoxButtons.OK, MessageBoxIcon.Error);
            else File.WriteAllText(resultPath, exception.ToString());
            return 1;
        }
    }

    private static void Install(string destination, bool register)
    {
        destination = Path.GetFullPath(destination);
        var parent = Path.GetDirectoryName(destination);
        Directory.CreateDirectory(parent);
        if (Directory.Exists(destination)) RequireOwned(destination);
        var stage = Path.Combine(parent, "Paperdesk-Stage-" + Guid.NewGuid().ToString("N"));
        var backup = Path.Combine(parent, "Paperdesk-Backup-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(stage);
        File.WriteAllText(Path.Combine(stage, Marker), MarkerValue);
        try
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(Package))
            {
                if (stream == null) throw new InvalidOperationException("此程序缺少安装文件。");
                using (var archive = new ZipArchive(stream, ZipArchiveMode.Read))
                {
                    var prefix = stage + Path.DirectorySeparatorChar;
                    foreach (var entry in archive.Entries)
                    {
                        var target = Path.GetFullPath(Path.Combine(stage, entry.FullName.Replace('/', Path.DirectorySeparatorChar)));
                        if (!target.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                            throw new InvalidDataException("安装文件中包含无效路径。");
                        if (entry.Name.Length == 0) Directory.CreateDirectory(target);
                        else
                        {
                            Directory.CreateDirectory(Path.GetDirectoryName(target));
                            entry.ExtractToFile(target, false);
                        }
                    }
                }
            }
            RequireOwned(stage);
            foreach (var required in new[] {HostFile, HostFile + ".config", RemoveFile, "runtime\\python.exe", "app\\paperdesk\\server.py", "app\\paperdesk\\web\\index.html"})
                if (!File.Exists(Path.Combine(stage, required))) throw new InvalidDataException("安装文件不完整。");
            if (Directory.Exists(destination)) Directory.Move(destination, backup);
            try { Directory.Move(stage, destination); }
            catch
            {
                if (Directory.Exists(backup) && !Directory.Exists(destination)) Directory.Move(backup, destination);
                throw;
            }
            if (register) RegisterApplication(destination);
            if (Directory.Exists(backup)) RemoveOwned(backup);
        }
        finally
        {
            if (Directory.Exists(stage)) RemoveOwned(stage);
        }
    }

    private static void RegisterApplication(string path)
    {
        var host = Path.Combine(path, HostFile);
        var shellType = Type.GetTypeFromProgID("WScript.Shell", true);
        dynamic shell = Activator.CreateInstance(shellType);
        Directory.CreateDirectory(Path.GetDirectoryName(Shortcut));
        dynamic link = shell.CreateShortcut(Shortcut);
        link.TargetPath = host;
        link.WorkingDirectory = path;
        link.Description = "Paperdesk 科研论文工作台";
        link.Save();
        using (var uninstall = Registry.CurrentUser.CreateSubKey(RegistryLocation))
        {
            uninstall.SetValue("DisplayName", "Paperdesk");
            uninstall.SetValue("DisplayVersion", Version);
            uninstall.SetValue("Publisher", "Paperdesk");
            uninstall.SetValue("DisplayIcon", host);
            uninstall.SetValue("InstallLocation", path);
            uninstall.SetValue("UninstallString", "\"" + Path.Combine(path, RemoveFile) + "\"");
            uninstall.SetValue("NoModify", 1, RegistryValueKind.DWord);
            uninstall.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
    }

    private static void StartUninstall()
    {
        RequireOwned(DefaultInstall);
        var worker = Path.Combine(Path.GetTempPath(), "Paperdesk-Remove-" + Guid.NewGuid().ToString("N") + ".exe");
        File.Copy(Application.ExecutablePath, worker);
        Process.Start(new ProcessStartInfo(worker, "--uninstall-worker " + Process.GetCurrentProcess().Id)
        {
            UseShellExecute = false, CreateNoWindow = true
        });
    }

    private static void CompleteUninstall(int launcher)
    {
        var ownPath = Application.ExecutablePath;
        if (!IsPath(Path.GetDirectoryName(ownPath), Path.GetTempPath()) ||
            !Path.GetFileName(ownPath).StartsWith("Paperdesk-Remove-", StringComparison.Ordinal))
            throw new InvalidOperationException("卸载程序未使用预期的 Windows 临时目录。");
        try
        {
            using (var parent = Process.GetProcessById(launcher))
                if (!parent.WaitForExit(8000)) throw new InvalidOperationException("请关闭 Paperdesk 后重试卸载。");
        }
        catch (ArgumentException) { }
        if (Directory.Exists(DefaultInstall)) RemoveOwned(DefaultInstall);
        if (File.Exists(Shortcut)) File.Delete(Shortcut);
        Registry.CurrentUser.DeleteSubKeyTree(RegistryLocation, false);
        MessageBox.Show("Paperdesk 已卸载。论文工作区和个人设置仍保存在原处。", "Paperdesk");
    }

    private static void RequireOwned(string path)
    {
        var info = new DirectoryInfo(path);
        if ((info.Attributes & FileAttributes.ReparsePoint) != 0)
            throw new IOException("安装目录不能是链接或重解析点。");
        var marker = Path.Combine(path, Marker);
        if (!File.Exists(marker) || File.ReadAllText(marker) != MarkerValue)
            throw new IOException("目标目录不是 Paperdesk 安装目录。为保护现有文件，操作已停止。");
    }

    private static void RemoveOwned(string path)
    {
        RequireOwned(path);
        DeleteDirectory(new DirectoryInfo(path));
    }

    private static void DeleteDirectory(DirectoryInfo directory)
    {
        foreach (var child in directory.EnumerateFileSystemInfos())
        {
            var subdirectory = child as DirectoryInfo;
            if (subdirectory != null && (subdirectory.Attributes & FileAttributes.ReparsePoint) == 0) DeleteDirectory(subdirectory);
            else child.Delete();
        }
        directory.Delete();
    }

    private static bool IsPath(string left, string right)
    {
        return string.Equals(Path.GetFullPath(left).TrimEnd(Path.DirectorySeparatorChar),
            Path.GetFullPath(right).TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase);
    }
}
