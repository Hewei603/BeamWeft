using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("BeamWeft")]
[assembly: System.Reflection.AssemblyProduct("BeamWeft")]
[assembly: System.Reflection.AssemblyDescription("Optical simulation workbench for Windows")]

namespace BeamWeftDesktop {
internal static class Program {
    internal static readonly string Home = AppDomain.CurrentDomain.BaseDirectory;
    internal static readonly string Data = Path.GetFullPath(Environment.GetEnvironmentVariable("BEAMWEFT_DATA_DIR")
        ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BeamWeft", "Library"));
    internal static readonly string Session = Path.Combine(Data, "sessions", Guid.NewGuid().ToString("N"));
    internal static readonly string Capability = Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N");
    internal static readonly string PipeName = "BeamWeft-" + BitConverter.ToString(SHA256.Create().ComputeHash(
        Encoding.UTF8.GetBytes(WindowsIdentity.GetCurrent().User.Value + Data.ToUpperInvariant()))).Replace("-", "").Substring(0, 32);
    private static readonly object logLock = new object();
    internal static void Log(string message) {
        lock(logLock) try { File.AppendAllText(Path.Combine(Data, "desktop.log"), DateTime.UtcNow.ToString("s") + "Z " + message + Environment.NewLine); }
        catch(IOException) {}
    }
    [STAThread] static void Main(string[] args) {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try {
            string file = args.Length == 0 ? "" : Path.GetFullPath(args[0]);
            if (args.Length > 1 || !ValidFile(file)) throw new InvalidDataException("请选择存在的 .beamweft 工程文件。");
            bool first;
            using (var mutex = new Mutex(true, "Local\\" + PipeName, out first)) {
                if (!first) {
                    using (var client = new NamedPipeClientStream(".", PipeName, PipeDirection.Out)) {
                        client.Connect(8000);
                        using (var writer = new BinaryWriter(client, Encoding.UTF8)) writer.Write(file);
                    }
                    return;
                }
                Directory.CreateDirectory(Session);
                string logFile = Path.Combine(Data, "desktop.log");
                if (File.Exists(logFile) && new FileInfo(logFile).Length > 1024*1024) File.WriteAllText(logFile, "");
                using (var host = new DesktopHost(file)) Application.Run(host);
                try { Directory.Delete(Session, true); } catch(IOException) {}
                mutex.ReleaseMutex();
            }
        } catch(Exception ex) { MessageBox.Show(ex.Message, "BeamWeft", MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }
    internal static bool ValidFile(string file) {
        return file == "" || (File.Exists(file) && Path.GetExtension(file).Equals(".beamweft", StringComparison.OrdinalIgnoreCase));
    }
}

internal sealed class DesktopHost : ApplicationContext {
    private readonly List<Workspace> windows = new List<Workspace>();
    private readonly Control dispatcher = new Control();
    internal readonly ProcessGroup Jobs = new ProcessGroup();
    internal readonly Task<CoreWebView2Environment> EnvironmentTask;
    internal DesktopHost(string first) {
        dispatcher.CreateControl();
        // Construct the native splash before loading Chromium or importing scientific libraries.
        var view = Create(first);
        EnvironmentTask = CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.Data, "WebView2"));
        view.Start();
        Task.Run((Action)Listen);
    }
    private Workspace Create(string file, string route = null) {
        var w = new Workspace(this, file, route);
        windows.Add(w);
        w.FormClosed += delegate {
            windows.Remove(w);
            if (windows.Count == 0) ExitThread();
        };
        return w;
    }
    internal void ShowRoute(string route) {
        int port = new Uri(route).Port;
        var existing = windows.Find(w => w.Port == port);
        if(existing != null) { existing.BringForward(); return; }
        string record = Path.Combine(Program.Session, port + ".document");
        var file = File.Exists(record) ? File.ReadAllText(record, Encoding.UTF8) : "";
        Create(file, route).Start();
    }
    private void Listen() {
        var security = new PipeSecurity();
        security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User, PipeAccessRights.FullControl, AccessControlType.Allow));
        while (!dispatcher.IsDisposed) try {
            using(var server = new NamedPipeServerStream(Program.PipeName, PipeDirection.In, 1, PipeTransmissionMode.Byte,
                    PipeOptions.None, 4096, 4096, security)) {
                server.WaitForConnection();
                string file = new BinaryReader(server, Encoding.UTF8).ReadString();
                if (!Program.ValidFile(file)) continue;
                dispatcher.BeginInvoke((Action)delegate {
                    var existing = windows.Find(w => String.Equals(w.FileName, file, StringComparison.OrdinalIgnoreCase));
                    if (existing != null) { existing.BringForward(); return; }
                    Create(file).Start();
                });
            }
        } catch(Exception ex) {
            if (dispatcher.IsDisposed) return;
            Program.Log("Open-file listener: " + ex.Message);
            Thread.Sleep(300);
        }
    }
    protected override void Dispose(bool disposing) {
        if (disposing) {
            dispatcher.Dispose();
            File.WriteAllText(Path.Combine(Program.Session,"closing"),"");
            Jobs.Dispose();
        }
        base.Dispose(disposing);
    }
}

internal sealed class Workspace : Form {
    internal readonly string FileName;
    internal int Port { get; private set; }
    private readonly string suppliedRoute;
    private readonly DesktopHost host;
    private readonly Splash splash;
    private readonly WebView2 web = new WebView2();
    private Process backend;
    private bool ready;
    internal Workspace(DesktopHost app, string file, string route) {
        host = app; FileName = file;
        suppliedRoute = route;
        if(route != null) Port = new Uri(route).Port;
        Text = file.Length == 0 ? "BeamWeft" : Path.GetFileName(file) + " · BeamWeft";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1320, 860); MinimumSize = new Size(720, 480);
        BackColor = Color.FromArgb(12, 23, 29);
        web.Dock = DockStyle.Fill; web.DefaultBackgroundColor = BackColor;
        Controls.Add(web);
        splash = new Splash();
        splash.FormClosed += delegate { if (!ready && !IsDisposed) Close(); };
        splash.Show();
    }
    internal void BringForward() {
        Form f = ready ? (Form)this : splash;
        if(f.WindowState == FormWindowState.Minimized) f.WindowState = FormWindowState.Normal;
        f.Activate(); f.BringToFront();
    }
    internal async void Start() {
        try {
            splash.UpdateStage("加载本地物理引擎");
            string route = suppliedRoute ?? await LaunchBackend();
            Port = new Uri(route).Port;
            if(IsDisposed || splash.IsDisposed) return;
            splash.UpdateStage("正在打开工程工作台");
            // Create the control on the STA while the splash continues to paint.
            var nativeHandle = web.Handle;
            await web.EnsureCoreWebView2Async(await host.EnvironmentTask);
            if(IsDisposed) return;
            var core = web.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (s,e) => {
                if(Trusted(e.Request.Uri)) e.Request.Headers.SetHeader("X-BeamWeft-Window", Program.Capability);
            };
            core.NavigationStarting += (s,e) => {
                if (Trusted(e.Uri)) {
                    if(new Uri(e.Uri).Port != Port) {
                        e.Cancel = true;
                        string target=e.Uri;
                        BeginInvoke((Action)delegate { host.ShowRoute(target); });
                    }
                } else if(e.Uri != "about:blank") { e.Cancel = true; if(e.IsUserInitiated) External(e.Uri); }
            };
            core.NewWindowRequested += (s,e) => {
                e.Handled = true;
                if(Trusted(e.Uri)) {
                    if(new Uri(e.Uri).Port==Port) core.Navigate(e.Uri); else host.ShowRoute(e.Uri);
                } else if(e.IsUserInitiated) External(e.Uri);
            };
            core.DocumentTitleChanged += (s,e) => { if(!String.IsNullOrWhiteSpace(core.DocumentTitle)) Text=core.DocumentTitle; };
            var navigated = new TaskCompletionSource<bool>();
            EventHandler<CoreWebView2NavigationCompletedEventArgs> loaded = (s,e) => {
                if(e.IsSuccess) navigated.TrySetResult(true);
                else navigated.TrySetException(new IOException("工程页面未能载入：" + e.WebErrorStatus));
            };
            core.NavigationCompleted += loaded;
            core.Navigate(route);
            await Limit(navigated.Task, 45000);
            core.NavigationCompleted -= loaded;
            bool painted = false;
            for(int i=0;i<200 && !IsDisposed;i++) {
                if(await core.ExecuteScriptAsync("Boolean(document.querySelector('#root')?.firstElementChild)") == "true") { painted=true; break; }
                await Task.Delay(100);
            }
            if(!painted) throw new IOException("工作台页面没有完成首次绘制。");
            ready = true;
            WindowState = FormWindowState.Maximized;
            Show(); web.Focus(); Activate();
            splash.Close();
            Program.Log("Workspace first render completed");
        } catch(Exception ex) {
            if(IsDisposed || splash.IsDisposed) return;
            Program.Log("Startup failed: " + ex.Message);
            var choice = MessageBox.Show(splash, ex.Message + "\n\n诊断日志：" + Path.Combine(Program.Data,"desktop.log") +
                "\n\n重新安装可恢复缺失的运行文件。", "BeamWeft · 启动中断", MessageBoxButtons.RetryCancel, MessageBoxIcon.Warning);
            if(choice == DialogResult.Retry) { if(backend != null && !backend.HasExited) backend.Kill(); backend=null; Start(); }
            else Close();
        }
    }
    private static async Task<T> Limit<T>(Task<T> task,int ms) {
        if (await Task.WhenAny(task,Task.Delay(ms)) != task) throw new TimeoutException("启动超时。请核对本地磁盘空间和运行环境后重试。");
        return await task;
    }
    private async Task<string> LaunchBackend() {
        string script = Path.Combine(Program.Home, "backend", "scripts", FileName.Length==0 ? "native_library.py" : "open_case_bundle.py");
        var info = new ProcessStartInfo(Path.Combine(Program.Home,"runtime","python.exe"), "-I -X utf8 -u \"" + script + "\"" +
                (FileName.Length==0 ? "" : " --no-browser --build-frontend \"" + FileName + "\""));
        info.WorkingDirectory = Program.Data;
        info.UseShellExecute=false; info.CreateNoWindow=true;
        info.RedirectStandardOutput=true; info.RedirectStandardError=true;
        info.StandardOutputEncoding=Encoding.UTF8; info.StandardErrorEncoding=Encoding.UTF8;
        info.EnvironmentVariables["BEAMWEFT_NO_DOTENV"]="1";
        info.EnvironmentVariables["BEAMWEFT_DATA_DIR"]=Program.Data;
        info.EnvironmentVariables["BEAMWEFT_SHELL_DIRECTORY"]=Program.Session;
        info.EnvironmentVariables["BEAMWEFT_SHELL_CAPABILITY"]=Program.Capability;
        var started = new TaskCompletionSource<string>();
        var proc = new Process { StartInfo=info };
        proc.OutputDataReceived += (s,e) => {
            if(e.Data == null) { started.TrySetException(new IOException("本地工作台启动进程已退出。请查看诊断日志。")); return; }
            if(Trusted(e.Data)) started.TrySetResult(e.Data);
            else if(e.Data.StartsWith("OPEN_ERROR ")) started.TrySetException(new IOException(e.Data.Substring(11)));
        };
        proc.ErrorDataReceived += (s,e) => { if(e.Data!=null) Program.Log(e.Data); };
        backend=proc;
        proc.Start(); host.Jobs.Attach(proc);
        proc.BeginOutputReadLine(); proc.BeginErrorReadLine();
        return await Limit(started.Task,120000);
    }
    private static bool Trusted(string url) {
        Uri uri;
        return Uri.TryCreate(url,UriKind.Absolute,out uri) && uri.Scheme=="http" && uri.Host=="127.0.0.1" &&
            String.IsNullOrEmpty(uri.UserInfo) && File.Exists(Path.Combine(Program.Session,uri.Port.ToString()));
    }
    private static void External(string url) {
        Uri uri;
        if(Uri.TryCreate(url,UriKind.Absolute,out uri) && uri.Scheme=="https") Process.Start(new ProcessStartInfo(uri.AbsoluteUri){UseShellExecute=true});
    }
    protected override void OnFormClosing(FormClosingEventArgs e) {
        base.OnFormClosing(e);
        if(e.Cancel || Port == 0 || e.CloseReason != CloseReason.UserClosing) return;
        // Block admission before checking the busy marker. The last window
        // releases a Windows Job whose normal exit budget is only 3 seconds.
        string draining = Path.Combine(Program.Session, "draining-" + Port);
        File.WriteAllText(draining, "");
        if(File.Exists(Path.Combine(Program.Session, "mcp-active-" + Port))) {
            File.Delete(draining);
            e.Cancel = true;
            MessageBox.Show(this, "外部 Agent 正在计算或保存此工作区。请等本次操作完成后再关闭窗口。",
                "BeamWeft", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
    }
    protected override void OnFormClosed(FormClosedEventArgs e) {
        if(Port != 0) {
            File.WriteAllText(Path.Combine(Program.Session,"closing-"+Port),"");
        } else if(backend != null && !backend.HasExited) {
            backend.Kill();
        }
        if(!splash.IsDisposed) { ready=true; splash.Close(); }
        base.OnFormClosed(e);
    }
}

internal sealed class Splash : Form {
    private readonly Image art;
    private readonly System.Windows.Forms.Timer clock=new System.Windows.Forms.Timer();
    private readonly Stopwatch elapsed=Stopwatch.StartNew();
    private string message="启动工作台";
    internal Splash() {
        FormBorderStyle=FormBorderStyle.None; StartPosition=FormStartPosition.CenterScreen;
        AutoScaleMode=AutoScaleMode.None; DoubleBuffered=true; ShowInTaskbar=true; Text="BeamWeft · 启动";
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        int width=Math.Min(740,Screen.FromPoint(Cursor.Position).WorkingArea.Width-40);
        ClientSize=new Size(width,(int)(width*.56)); BackColor=Color.FromArgb(10,21,28);
        string path=Path.Combine(Program.Home,"splash.jpg");
        if(File.Exists(path)) art=Image.FromFile(path);
        clock.Interval=45; clock.Tick+=(s,e)=>Invalidate(); clock.Start();
    }
    internal void UpdateStage(string text){message=text;Invalidate();}
    protected override void OnPaint(PaintEventArgs e) {
        var g=e.Graphics; g.SmoothingMode=SmoothingMode.AntiAlias; g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
        float k=ClientSize.Width/740f;
        g.ScaleTransform(k,k);
        if(art!=null) g.DrawImage(art,new RectangleF(0,0,740,415));
        using(var shade=new LinearGradientBrush(new Rectangle(0,0,740,415), Color.FromArgb(24,6,14,18),Color.FromArgb(224,6,14,18),90f)) g.FillRectangle(shade,0,0,740,415);
        using(var title=new Font("Segoe UI",40,FontStyle.Regular,GraphicsUnit.Pixel))
        using(var text=new Font("Microsoft YaHei UI",14,FontStyle.Regular,GraphicsUnit.Pixel))
        using(var white=new SolidBrush(Color.FromArgb(240,247,248)))
        using(var light=new SolidBrush(Color.FromArgb(191,215,216)))
        using(var track=new SolidBrush(Color.FromArgb(55,95,105)))
        using(var line=new SolidBrush(Color.FromArgb(109,232,207))){
            g.DrawString("BeamWeft",title,white,36,255);
            g.DrawString(message,text,light,40,332);
            g.FillRectangle(track,40,378,660,2);
            int pos=(int)((elapsed.ElapsedMilliseconds/8)%560);
            g.FillRectangle(line,40+pos,378,100,2);
        }
    }
    protected override void Dispose(bool disposing){if(disposing){clock.Dispose();if(art!=null)art.Dispose();}base.Dispose(disposing);}
}

// Descendant processes, including a document opened by the backend, end with this application.
internal sealed class ProcessGroup : IDisposable {
    [StructLayout(LayoutKind.Sequential)] private struct Basic { public long processTime,jobTime; public uint flags; public UIntPtr minWs,maxWs; public uint active; public UIntPtr affinity; public uint priority,scheduling; }
    [StructLayout(LayoutKind.Sequential)] private struct Extended { public Basic basic; public ulong r,w,o,rb,wb,ob; public UIntPtr processMem,jobMem,peakProcess,peakJob; }
    [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes,string name);
    [DllImport("kernel32",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int cls,ref Extended data,uint length);
    [DllImport("kernel32",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
    IntPtr job;
    readonly List<Process> children = new List<Process>();
    internal ProcessGroup() {
        job=CreateJobObject(IntPtr.Zero,null);
        var info=new Extended(); info.basic.flags=0x2000;
        if(job==IntPtr.Zero || !SetInformationJobObject(job,9,ref info,(uint)Marshal.SizeOf(info))) throw new System.ComponentModel.Win32Exception();
    }
    internal void Attach(Process p){if(!AssignProcessToJobObject(job,p.Handle)){p.Kill();throw new System.ComponentModel.Win32Exception();} children.Add(p);}
    public void Dispose(){
        if(job==IntPtr.Zero) return;
        var clock=Stopwatch.StartNew();
        foreach(var child in children) {
            int left=Math.Max(0,3000-(int)clock.ElapsedMilliseconds);
            if(!child.HasExited) child.WaitForExit(left);
            child.Dispose();
        }
        CloseHandle(job);job=IntPtr.Zero;
    }
}
}
