# BeamWeft commercial licenses · 商户签发手册

## 设备如何激活

桌面版打开 **设置 → 桌面版授权**。首次启动也可点顶部的 **激活桌面版**。复制完整的 `BW1-` 设备码，购买时告知销售。AI 工具箱从它的授权命令取得同格式的码。办理授权只需要订单号、所购产品和设备码。离线验签在本机完成。使用在线模型时，Agent 会按所选服务和配置发送任务上下文。

商户核对到账后，为每台授权设备发一份签名的 `.beamlicense`。桌面版点击 **导入许可证**；工具箱按其发行包命令导入。导入后可离线计算。如果购买组合，在同一操作系统用户下导入一次即可解锁两个产品。不同系统用户需各自导入该台设备的证书，使用同一个设备席位。只买工具箱的文件从工具箱入口导入。授权到期后，桌面仍提供读取和导出已有工程及附件。

Windows 用户授权凭据存于 `%LOCALAPPDATA%\BeamWeft\licenses\entitlements.sqlite`。重装客户端后，只要系统和用户数据未变，原授权继续可用。重装 Windows 或更换设备可能改变设备码。离线许可签发后在有效期内无法远程收回；换机、退款与补发须由商家核对已发席位、旧设备与剩余期限。到期日期采用 UTC 日历日，包含最后一天。签名由 Ed25519 私钥生成，安装包只携带公钥。

## 商户工作机的准备

下列命令从 BeamWeft 仓库根目录在 PowerShell 执行。当前测试机已生成正式签发密钥；再次执行 `keygen` 将导出同一公钥。机器和私钥由商户管理。客户永远只需设备许可文件。

```powershell
$py = '.\backend\.venv\Scripts\python.exe'
$issuer = '.\backend\scripts\license_issuer.py'
$public = "$env:USERPROFILE\Desktop\BeamWeft-Previews\Commercial-release\issuer-public.pem"
& $py $issuer keygen --public-key $public
```

首次在新商户机运行时，需准备 Python 3.11+ 并安装 `cryptography>=44,<49`。生产 Windows 私钥存于 `%LOCALAPPDATA%\BeamWeft-Publisher\issuer.dpapi`，使用 Windows 当前用户的 DPAPI 保护。订单和已分配席位存于同目录的 `orders.sqlite`。请保留密钥和账本；正式商业安装包使用签发时相同的公钥。

## 从实收订单签发

先在商户收款后台核对**实际到账状态、交易流水号、金额与所购套餐**。以下将真实订单、到期日、设备码和交付目录作为输入，不会发起扣款。

```powershell
$order = Read-Host '已核验的唯一订单流水号'
$until = Read-Host '许可最后一天，UTC YYYY-MM-DD'
$device = Read-Host '客户从应用复制的完整设备码'
$out = Read-Host '交付文件的绝对路径，以 .beamlicense 结尾'
& $py $issuer order --id $order --tier personal --seats 1 --products desktop --until $until
if ($LASTEXITCODE -eq 0) { & $py $issuer issue --order $order --device $device --output $out }
```

只买工具箱时用 `--products toolkit`。购买组合用 `--products desktop toolkit`。购买实验室五席时用 `--tier lab --seats 5`，先登记一次订单，再逐个设备执行 `issue` 到不同的文件。相同订单和设备重新签发得到同一份文件。重复登记相同订单不会增加席位；改套餐或续期请登记新的订单。到期前导入较晚到期的新许可，会保留同设备上另一产品尚有效的授权。把签出的单个客户证书交给对应购买者；私钥和客户订单总账仅保留在商户端。

## 备份与恢复

准备离线加密存储。下列备份不会覆盖同名文件，请为每次账本快照使用新文件名。备份私钥时由操作员在终端输入独立长口令，并另行保管。私钥初始化后备份一次；每批订单和席位发放后备份最新账本。备份前后保留公钥和已发布版本。

```powershell
$backup = Read-Host '离线备份文件夹的绝对路径'
& $py $issuer backup-key --output (Join-Path $backup 'issuer-encrypted.pem')
& $py $issuer backup-orders --output (Join-Path $backup ('orders-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.sqlite'))
```

更换商户工作机时，在新的 Windows 账户准备好同一工具和 Python 后，从离线介质恢复。恢复操作要求目标密钥或账本尚不存在，不会覆盖已有签发记录。

```powershell
$backup = Read-Host '离线备份文件夹'
$ledger = Read-Host '最近一次 orders-*.sqlite 快照完整路径'
& $py $issuer restore-key --input (Join-Path $backup 'issuer-encrypted.pem')
& $py $issuer restore-orders --input $ledger
& $py $issuer keygen --public-key $public
```

用 `Get-FileHash $public` 对照该发行版原有公钥 SHA-256，并用一张已发证书做验签复核后恢复发放。正式私钥、客户证书、备份和账本都不应进入网站、公众号、源码仓库、GitHub Releases 或安装包。

## 构建者

开发源码保留其许可证及原有工作流。正式桌面和独立工具箱在构建暂存目录执行 `license_issuer.py stage --public-key <公钥> --output <包内 app/license_edition.py>` 并打入同一个 `app/commercial_license.py`。商业标记和信任公钥绑定到构建产物。许可证只控制该商业发行物；已按 MIT 发布的版本可依其条款继续使用和分发。
