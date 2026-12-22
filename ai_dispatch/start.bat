@echo off
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
"%~dp0node_modules\electron\dist\electron.exe" --disable-gpu --disable-software-rasterizer --no-sandbox .
pause
