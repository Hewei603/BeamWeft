# Windows 桌面发行包

BeamWeft-Setup-x64.exe 面向 Windows 10/11 x64，按当前用户安装。通过开始菜单打开 BeamWeft，或在资源管理器双击 `.beamweft` 工程。居中的原生启动窗会显示当前阶段，工作台第一次绘制后自动关闭。日志在 `%LOCALAPPDATA%\BeamWeft\Library\desktop.log`，工程库、附件和许可证保存在安装目录以外。离线物理工具可以直接运行。选择在线模型时，仍需配置所选模型服务。

## 构建

使用 x64 Windows、已安装 `backend/requirements-desktop.txt` 的项目 Python 环境、Node.js 与已执行 `npm ci` 的 frontend 目录。默认发行构建以 Cython 3.1 以上版本、setuptools 和 MSVC x64 工具链编译物理及授权模块。可显式使用 `--compile-core`，本地调试可使用 `--pure-python`。安装器编译器使用 [NSIS 3](https://nsis.sourceforge.io/Download)。WebView2 使用 [Microsoft.Web.WebView2 1.0.3537.50](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3537.50) 及微软的 [Evergreen Standalone Installer x64](https://developer.microsoft.com/microsoft-edge/webview2)。公开发行使用默认开源配置。构建器校验 SDK 的固定 SHA-256 和微软对离线安装器的 Authenticode 签名。

```powershell
backend/.venv/Scripts/python.exe desktop/windows/build.py `
  --webview-sdk C:/Build/Microsoft.Web.WebView2.1.0.3537.50.nupkg `
  --webview-offline C:/Build/MicrosoftEdgeWebView2RuntimeInstallerX64.exe `
  --makensis C:/Build/nsis/makensis.exe `
  --output C:/Build/release
```

具备 Windows 代码签名证书的发行机可追加 `--sign C:/Build/signtool.exe` 为客户端和安装包签名。用户授权签名与 Windows 程序签名各用独立密钥。产出物为 `BeamWeft-Setup-x64.exe` 和同名 `.sha256` 校验文件。每个安装版本有独立的版本目录，开始菜单和文件关联指向当前版本。卸载保留用户工程及授权。

## 本机 MCP 入口

安装器将 `BeamWeft-MCP.exe` 和 `mcp-version.txt` 放在安装根目录。外部宿主长期使用根目录的命令，升级后新会话按版本文件选择同一套桌面运行时。安装和升级不会修改宿主配置。用户主动执行 `--register codex` 或 `--register claude` 时，入口才会通过所选宿主的 CLI 注册 `beamweft-workbench`。同名自定义配置会保留。其他宿主可用 `--config` 查看设置。详细步骤见 [外部 Agent 连接说明](../../docs/MCP.md)。

桌面服务只在本机回环地址接受携带独立凭据的 MCP 请求。关闭所有窗口会停止桌面服务。外部宿主发起下一次工程库调用时，可按需启动无界面服务。未打开的独立文档不会被自动改写。某个进程设置 `BEAMWEFT_MCP_ENABLED=0` 后，会停用该进程的本机 MCP 接入。要同时禁用桌面和无界面模式，需为桌面程序和宿主启动的命令都设置此变量。

## 隔离验收

设置 `BEAMWEFT_DATA_DIR` 指向空临时目录再启动安装好的 BeamWeft.exe。测试许可证时，另为该子进程将 `LOCALAPPDATA` 指向独立的临时目录。验收过程应打开工作台和一份工程副本、验证授权后重启仍有效、关闭所有窗口并确认本机服务退出。正常程序会拒绝其他浏览器直接访问它的私有服务端口。

验收 MCP 时，给外部宿主和桌面传入相同的临时 `BEAMWEFT_DATA_DIR`。如覆盖 `BEAMWEFT_MCP_DIR`，应选用同一本机用户私有目录。先由宿主创建工程，再打开窗口，核对工作区标识、工程版本和读取权限。运行计算时尝试关闭窗口，确认界面提示等待。结束后关闭窗口，检查登记文件已清理。测试宿主注册前分别指定空的 `CODEX_HOME` 和 `CLAUDE_CONFIG_DIR`，避免污染真实用户配置。

自动化安装验收使用 /S /ISOLATED /D=绝对空目录，/D 必须位于最后。该选项不写入系统快捷方式、卸载注册表或文件关联。仅用于验收，在隔离目录运行 Uninstall.exe /S 可卸载。另为测试进程指定单独的 BEAMWEFT_DATA_DIR 和 BEAMWEFT_MCP_DIR。
