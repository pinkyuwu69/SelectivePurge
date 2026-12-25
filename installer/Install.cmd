@echo off
setlocal
title SelectivePurge Installer
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-SelectivePurge.ps1"
set "INSTALL_RESULT=%ERRORLEVEL%"
echo.
if not "%INSTALL_RESULT%"=="0" echo Installation did not finish. Please read the error above.
pause
exit /b %INSTALL_RESULT%
