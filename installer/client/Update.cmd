@echo off
setlocal
title Update SelectivePurge
pushd "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0updater\Update-SelectivePurge.ps1"
set "UPDATE_RESULT=%ERRORLEVEL%"
popd
echo.
if not "%UPDATE_RESULT%"=="0" echo Update did not finish. Please read the error above.
pause
exit /b %UPDATE_RESULT%
