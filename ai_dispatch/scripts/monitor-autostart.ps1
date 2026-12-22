# AI Farm Monitor 只读监控服务 · 开机自启配置
#
# 用法（在项目根目录或 scripts 目录执行）：
#   powershell -ExecutionPolicy Bypass -File scripts\monitor-autostart.ps1 -Action install
#   powershell -ExecutionPolicy Bypass -File scripts\monitor-autostart.ps1 -Action status
#   powershell -ExecutionPolicy Bypass -File scripts\monitor-autostart.ps1 -Action uninstall
#
# 两种方式：
#   -Mode startup（默认，不需要管理员）：在当前用户「启动」文件夹放一个隐藏启动脚本，登录后自动运行
#   -Mode task（需要管理员权限）：注册登录触发的计划任务 AIFarmMonitor，带失败自动重启
#
# 参数：
#   -NodeExe      node.exe 路径（默认自动查找 PATH 或 WorkBuddy 自带 Node）
#   -UserDataDir  调度台用户数据目录（默认 %APPDATA%\AI 调度台）
#   -ConfigPath   监控服务配置文件（默认 <UserDataDir>\monitor\config.json）
param(
  [ValidateSet('install', 'uninstall', 'status')]
  [string]$Action = 'status',
  [ValidateSet('startup', 'task')]
  [string]$Mode = 'startup',
  [string]$NodeExe = '',
  [string]$ProjectDir = '',
  [string]$UserDataDir = '',
  [string]$ConfigPath = ''
)

$ErrorActionPreference = 'Stop'

if (-not $ProjectDir) { $ProjectDir = Split-Path -Parent $PSScriptRoot }
$server = Join-Path $ProjectDir 'src\monitor\server.js'
if (-not $UserDataDir) {
  if ($env:APPDATA) { $UserDataDir = Join-Path $env:APPDATA 'AI 调度台' } else { $UserDataDir = Join-Path $env:USERPROFILE 'AppData\Roaming\AI 调度台' }
}
if (-not $ConfigPath) { $ConfigPath = Join-Path $UserDataDir 'monitor\config.json' }

$startupDir = [Environment]::GetFolderPath('Startup')
$launcher = Join-Path $startupDir 'AIFarmMonitor.vbs'
$taskName = 'AIFarmMonitor'

function Resolve-Node {
  param([string]$Hint)
  if ($Hint -and (Test-Path $Hint)) { return (Resolve-Path $Hint).Path }
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $base = Join-Path $env:USERPROFILE '.workbuddy-ai\binaries\node\versions'
  if (Test-Path $base) {
    $found = Get-ChildItem $base -Directory | Sort-Object Name -Descending | ForEach-Object {
      $p = Join-Path $_.FullName 'node.exe'
      if (Test-Path $p) { $p }
    } | Select-Object -First 1
    if ($found) { return $found }
  }
  return ''
}

function Show-Status {
  Write-Host '=== AI Farm Monitor 开机自启状态 ==='
  Write-Host ("项目目录    : " + $ProjectDir)
  Write-Host ("服务脚本    : " + $server + "  " + $(if (Test-Path $server) { '[存在]' } else { '[缺失]' }))
  Write-Host ("配置文件    : " + $ConfigPath + "  " + $(if (Test-Path $ConfigPath) { '[存在]' } else { '[尚未生成，首次启动时创建]' }))
  Write-Host ("启动项(vbs) : " + $launcher + "  " + $(if (Test-Path $launcher) { '[已安装]' } else { '[未安装]' }))
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($task) { Write-Host ("计划任务    : " + $taskName + "  [已注册] 状态=" + $task.State) } else { Write-Host ("计划任务    : " + $taskName + "  [未注册]") }
  $procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like '*monitor*server.js*' }
  if ($procs) {
    foreach ($p in $procs) { Write-Host ("运行中进程  : PID " + $p.ProcessId) }
  } else {
    Write-Host '运行中进程  : 未检测到（可用 start-monitor.bat 启动）'
  }
}

function Install-Startup {
  param([string]$NodePath)
  $vbs = @()
  $vbs += 'Set sh = CreateObject("WScript.Shell")'
  $vbs += ('sh.CurrentDirectory = "' + $ProjectDir.Replace('"', '""') + '"')
  $cmdLine = '"' + $NodePath + '" "' + $server + '" --config "' + $ConfigPath + '"'
  $vbs += ('sh.Run "' + $cmdLine.Replace('"', '""') + '", 0, False')
  Set-Content -Path $launcher -Value $vbs -Encoding Unicode
  Write-Host ('已安装启动项：' + $launcher)
  Write-Host ('登录后将隐藏运行：' + $cmdLine)
}

function Install-Task {
  param([string]$NodePath)
  $arg = '"' + $server + '" --config "' + $ConfigPath + '"'
  $action = New-ScheduledTaskAction -Execute $NodePath -Argument $arg -WorkingDirectory $ProjectDir
  $trigger = New-ScheduledTaskTrigger -AtLogOn
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -Hidden
  $principal = New-ScheduledTaskPrincipal -UserId ($env:USERDOMAIN + '\' + $env:USERNAME) -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'AI Farm Monitor 只读监控服务（登录后自动启动）' -Force | Out-Null
  Write-Host ('已注册计划任务：' + $taskName)
}

if ($Action -eq 'status') {
  Show-Status
  exit 0
}

if ($Action -eq 'uninstall') {
  if (Test-Path $launcher) { Remove-Item $launcher -Force; Write-Host ('已移除启动项：' + $launcher) } else { Write-Host '启动项不存在，跳过' }
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($task) { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false; Write-Host ('已注销计划任务：' + $taskName) } else { Write-Host '计划任务不存在，跳过' }
  Write-Host '提示：已运行的服务进程不会自动结束，可在任务管理器结束 node.exe（命令行含 monitor\server.js）。'
  exit 0
}

# install
if (-not (Test-Path $server)) { Write-Error ('找不到服务脚本：' + $server); exit 1 }
$node = Resolve-Node -Hint $NodeExe
if (-not $node) {
  Write-Error '未找到 node.exe。请安装 Node.js 18+，或用 -NodeExe 指定路径（如 WorkBuddy 自带 node）。'
  exit 1
}
Write-Host ('使用 Node：' + $node)
if ($Mode -eq 'task') {
  try { Install-Task -NodePath $node } catch { Write-Error ('注册计划任务失败（通常需要管理员权限）：' + $_.Exception.Message); exit 1 }
} else {
  Install-Startup -NodePath $node
}
Write-Host ''
Show-Status
Write-Host ''
Write-Host '提示：首次启动会自动生成 monitor\config.json 与访问令牌；证书请先执行 node scripts\monitor-cert.js'
