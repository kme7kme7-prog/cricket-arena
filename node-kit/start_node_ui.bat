@echo off
setlocal EnableExtensions EnableDelayedExpansion
title CRICKET NODE Launcher
cd /d "%~dp0"

echo ==============================================================
echo   CRICKET NODE // Distributed Compute Instrument
echo ==============================================================
echo.

set "LOG_DIR=%~dp0logs"
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%"
set "LAUNCHER_LOG=%LOG_DIR%\launcher.log"
echo [%date% %time%] [BOOT] start_node_ui.bat launched >>"%LAUNCHER_LOG%"

set "NODE_EXE="
for /f "delims=" %%I in ('where node 2^>nul') do (
    echo %%I | findstr /i "WindowsApps" >nul
    if errorlevel 1 (
        if not defined NODE_EXE set "NODE_EXE=%%I"
    )
)
if not defined NODE_EXE (
    echo [ERROR] Node.js was not found. Install Node 22+ from https://nodejs.org/
    echo [%date% %time%] [BOOT-ERROR] Node.js not found >>"%LAUNCHER_LOG%"
    pause
    exit /b 1
)
for /f "tokens=1 delims=v." %%V in ('"%NODE_EXE%" -v') do set "NODE_MAJOR=%%V"
"%NODE_EXE%" -e "process.exit(Number(process.versions.node.split('.')[0])>=22?0:1)" >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node 22+ is required: %NODE_EXE%
    echo [%date% %time%] [BOOT-ERROR] Node too old: %NODE_EXE% >>"%LAUNCHER_LOG%"
    pause
    exit /b 1
)
echo [OK] Node: %NODE_EXE%

if not exist "config.json" (
    copy /y "config.example.json" "config.json" >nul
    echo [OK] Created config.json from config.example.json
)

if not exist "engines\engines-manifest.json" (
    echo [WARN] engines-manifest.json missing. This portable ZIP should include engines.
    echo [WARN] If you are in the source repo, run: node tools\pack-node-kit.mjs
)

echo [LAUNCH] Starting node + tray + Edge app window...
echo [%date% %time%] [BOOT] launching tray host with Node: %NODE_EXE% >>"%LAUNCHER_LOG%"
if exist "%LOG_DIR%\tray.failed" del /q "%LOG_DIR%\tray.failed" >nul 2>nul

start "" /min /d "%~dp0" powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0tray_launcher.ps1" -NodeExe "%NODE_EXE%"

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='SilentlyContinue'; $port=18810; try { $cfg=Get-Content -LiteralPath '.\config.json' -Raw -Encoding UTF8 | ConvertFrom-Json; if ($cfg.uiPort) { $port=[int]$cfg.uiPort } } catch {}; $ok=$false; for ($i=0; $i -lt 50; $i++) { $hudOk=$false; try { $req=[System.Net.HttpWebRequest]::Create('http://127.0.0.1:' + $port + '/api/state'); $req.Method='GET'; $req.Proxy=$null; $req.Timeout=800; $resp=$req.GetResponse(); $hudOk=([int]$resp.StatusCode -eq 200); $resp.Close() } catch {}; $trayOk=$false; try { if (Test-Path -LiteralPath '.\logs\tray.pid') { $tpid=[int](Get-Content -LiteralPath '.\logs\tray.pid' -First 1); $proc=Get-CimInstance Win32_Process -Filter ('ProcessId=' + $tpid) -ErrorAction SilentlyContinue; if ($proc -and ([string]$proc.CommandLine).ToLower().Contains('tray_launcher.ps1')) { $trayOk=$true } } } catch {}; if (Test-Path -LiteralPath '.\logs\tray.failed') { exit 1 }; if ($hudOk -and $trayOk) { $ok=$true; break }; Start-Sleep -Milliseconds 500 }; if ($ok) { exit 0 } else { exit 1 }"
if errorlevel 1 goto startup_failed

echo [OK] CRICKET NODE is online. This launcher window will close now.
echo [%date% %time%] [BOOT] startup probe passed >>"%LAUNCHER_LOG%"
exit /b 0

:startup_failed
echo.
echo [ERROR] CRICKET NODE startup failed or did not become ready within 25 seconds.
echo [ERROR] Recent launcher log:
if exist "%LAUNCHER_LOG%" powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-Content -LiteralPath '%LAUNCHER_LOG%' -Tail 40 -ErrorAction SilentlyContinue"
echo.
echo [ERROR] Recent node log:
if exist "%LOG_DIR%\node.log" powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-Content -LiteralPath '%LOG_DIR%\node.log' -Tail 40 -ErrorAction SilentlyContinue"
echo.
echo Press any key to close this window after copying the error above.
echo [%date% %time%] [BOOT-ERROR] startup probe failed >>"%LAUNCHER_LOG%"
pause
exit /b 1
