# BeamWeft 官网

[beamweft.com](https://beamweft.com/) 提供同一套工作台的桌面下载、示例工程、数值基准、在线计算器和 [MCP 接入指南](https://beamweft.com/docs/agent-toolkit/)。手动建模、Weft Agent 和外部助手共用同一份已保存工程。Windows 安装程序已包含 `BeamWeft-MCP.exe`。

## 本地预览

在主仓库的 `website` 目录运行。预览和导出静态站只需要 Python 3.11 或更新版本及已提交的静态资源。网站从 [release.json](release.json) 读取发布信息。默认下载按钮指向清单指定的 GitHub 安装包。

```powershell
python -X utf8 tools/site.py preview --port 49270
```

打开 [本机预览](http://127.0.0.1:49270/)。如需在离线环境体验完整下载流程，在命令末尾添加 `--installer ..\release\native\BeamWeft-Setup-x64.exe`。预览服务会复制安装包并校验 SHA-256，仅监听本机回环地址。首页默认使用调 Q 谐振腔场景，使用 `?scene=v2` 可检查原透镜场景。首页、计算器、知识库目录和基准页支持 `?lang=zh`、`en`、`ja` 和 `de`。编辑文章、样式或首页后刷新浏览器即可。修改发布清单后需重启预览。

## 文档与验证

更新物理方法、手册、示例或截图后，在安装了后端依赖的 Python 环境下重建文档索引。新增示例前，核对工程文件不含私人路径、对话或附件。当前发布 940 nm 泵浦的 Yb:YAG 整机及独立的 800 nm 四镜 Z 形腔。

```powershell
$python = '..\backend\.venv\Scripts\python.exe'
$env:BEAMWEFT_NO_DOTENV = '1'
& $python -X utf8 tools/build_docs.py
& $python -X utf8 -m unittest discover -s tools -p 'test_*.py'
$tests = Get-ChildItem -LiteralPath tools -File -Filter 'test_*.mjs' | Select-Object -ExpandProperty FullName
node --test $tests
& $python -X utf8 tools/verify_cavity_export.py
```

最后一项从网站生成九个谐振腔工程，在临时目录调用当前后端执行导入、稳定性验证、修改和重开。分开存放源码时可用 `--backend` 指定后端路径。更新首屏 Three.js 渲染代码时，运行 `npm ci` 和 `npm run build:scene`，检查静帧回退。随字体保留 Barlow Condensed 与 IBM Plex Mono 的 OFL 许可。

## 生成发行清单与静态站

从构建记录取得安装包对应的完整提交号和发行标签。使用最终安装文件生成清单。脚本读取 Windows NSIS 包头中的产品版本和构建编号，如传入 `--build-id` 会同时核对构建日志。清单的 SHA-256 取自实际安装包字节。

```powershell
$setup = '..\release\native\BeamWeft-Setup-x64.exe'
$version = '2.0.2'
$tag = "beamweft-v$version-build.1"
$commit = git rev-parse "$tag^{commit}"
if ($LASTEXITCODE -ne 0) { throw '请先核对安装包对应的本地发行标签' }
python -X utf8 tools/site.py manifest --installer $setup --version $version --tag $tag --commit $commit
python -X utf8 tools/site.py build --base-url https://beamweft.com/ --installer $setup --output release/BeamWeft-Website.zip
```

如果桌面构建使用的提交与站点提交不同，清单始终记录桌面构建的提交。清单应随官网源码入库。仅更新站点时可以直接运行 `python -X utf8 tools/site.py build --base-url https://beamweft.com/`。

下载锚点使用 `data-download="desktop"`，源码中的默认链接使用 GitHub 的 `releases/latest/download/BeamWeft-Setup-x64.exe`。构建会把下载地址、发行说明及 JSON-LD 固定到清单对应的标签。正文、翻译或索引如需引用清单，可使用 `{{release.version}}`、`{{release.build_id}}`、`{{release.page}}`、`{{release.url}}`、`{{release.sha256}}` 或 `{{release.checksums}}`。

## 发布

1. 验证 GitHub 上实际下载的安装包与清单 SHA-256 相同，再部署静态站。导出器会核对站内链接，排除安装程序、缓存、源码工具和未获准发布的工程。旧工具页面地址会跳至 MCP 文档。
2. 将 ZIP 中的静态文件同步到 [BeamWeft-website](https://github.com/Tundracally/BeamWeft-website) 的 `main` 分支。保留部署配置和版本历史，检查差异中已移除过期的独立安装脚本。该分支触发 Cloudflare Workers Builds。
3. 核对线上 `/release.json`、首页实际下载、中英日德四种语言、两份示例、文档搜索、MCP 配置与旧地址跳转。
