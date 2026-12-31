!macro customInstall
  ; 升级清理：移除旧版 AI Farm 本地监控开机自启（启动目录 AIFarmMonitor.vbs 与计划任务 AIFarmMonitor）
  Delete "$SMSTARTUP\AIFarmMonitor.vbs"
  Delete "$APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\AIFarmMonitor.vbs"
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "AIFarmMonitor" /F'
!macroend
