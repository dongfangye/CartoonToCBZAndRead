@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PYW=..\.venv\Scripts\pythonw.exe"
if not exist "%PYW%" set "PYW=..\..\.venv\Scripts\pythonw.exe"
if not exist "%PYW%" set "PYW=pythonw"

rem Start the backend detached (no console window), then close this window.
rem The server keeps running in the background; use "close service" in the page
rem to stop it. If you only close the browser, the next launch reuses it.
start "" "%PYW%" app.py %*
exit /b 0
