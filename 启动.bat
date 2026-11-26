@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title ComicPack - pack ^& read comics

set "PY=..\.venv\Scripts\python.exe"
if not exist "%PY%" set "PY=..\..\.venv\Scripts\python.exe"
if not exist "%PY%" set "PY=python"

rem When the server exits (page "close service", Ctrl+C or closing the window),
rem this script ends immediately and the console window closes with it.
"%PY%" app.py %*
if errorlevel 1 (
    echo.
    echo   [ERROR] Startup failed. Make sure Python 3 is installed.
    echo.
    pause
)

exit /b 0
