@echo off
chcp 65001 >nul
setlocal
rem AI Farm Monitor 只读监控服务 · 启动脚本
rem 用法：双击本文件，或在终端执行 start-monitor.bat [额外参数，如 --insecure]
cd /d "%~dp0"

set "SERVER=src\monitor\server.js"
set "NODE_EXE="

rem 1) 优先用 PATH 里的 node
where node >nul 2>nul
if not errorlevel 1 set "NODE_EXE=node"

rem 2) 其次用 WorkBuddy 自带的 node（本机常见安装位置）
if not defined NODE_EXE (
  for /d %%D in ("%USERPROFILE%\.workbuddy-ai\binaries\node\versions\*") do (
    if exist "%%D\node.exe" set "NODE_EXE=%%D\node.exe"
  )
)

if not defined NODE_EXE (
  echo 未找到 node.exe，无法启动监控服务。
  echo 请安装 Node.js 18+，或安装版调度台升级到包含监控服务的版本后用以下方式启动：
  echo   set ELECTRON_RUN_AS_NODE=1 ^&^& "安装目录\AI 调度台.exe" "安装目录\resources\monitor-src\monitor\server.js"
  exit /b 1
)

echo 使用 Node：%NODE_EXE%
echo 启动 AI Farm Monitor 只读监控服务...
"%NODE_EXE%" "%SERVER%" %*
set "CODE=%ERRORLEVEL%"
if not "%CODE%"=="0" (
  echo.
  echo 监控服务已退出，退出码 %CODE%。请查看上方错误信息。
  pause
)
endlocal
