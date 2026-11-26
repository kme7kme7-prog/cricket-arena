@echo off
rem Cricket Arena compute node launcher for Windows.
rem Double-click this file. On first run it creates config.json and opens it in Notepad.
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [ERROR] Node.js was not found. Install Node.js 22 or newer: https://nodejs.org/
  echo.
  pause
  exit /b 1
)

set "NODE_MAJOR="
for /f "delims=" %%V in ('node -p "process.versions.node.split('.')[0]" 2^>nul') do set "NODE_MAJOR=%%V"
if defined NODE_MAJOR (
  if %NODE_MAJOR% LSS 22 (
    echo [WARN] Node.js 22 or newer is recommended. Current major version: %NODE_MAJOR%
  )
) else (
  echo [WARN] Could not determine the Node.js version.
)

if not exist "config.json" (
  copy /y "config.example.json" "config.json" >nul
  echo.
  echo Created config.json. Notepad will open so you can edit the coordinator address.
  echo Examples:
  echo     http://127.0.0.1:8100      when the coordinator runs on this machine
  echo     http://1.2.3.4:8100        when the coordinator runs elsewhere
  echo.
  echo Save and close Notepad; this window will then continue starting the node.
  echo.
  notepad "config.json"
)

echo.
echo ============================================================
echo  Cricket Arena compute node is starting. Close this window to stop it.
echo  The log is also written to node.log
echo ============================================================
echo.
node "%~dp0agent.mjs" --config "%~dp0config.json" %*
set code=%errorlevel%
echo.
if not "%code%"=="0" (
  echo [EXIT %code%] The node ended with an error. Read the message above for the reason.
  echo If registration was rejected, check that config.json secret matches the coordinator.
) else (
  echo The node exited normally.
)
echo.
pause
