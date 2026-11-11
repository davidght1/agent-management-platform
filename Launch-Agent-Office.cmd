@echo off
setlocal
title Agent Office
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-desktop.ps1"
set "office_exit_code=%ERRORLEVEL%"
if not "%office_exit_code%"=="0" (
  echo.
  echo Agent Office could not start. See the message above.
  pause
)
exit /b %office_exit_code%
