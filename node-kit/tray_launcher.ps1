# CRICKET NODE System Tray Host + Native Edge App HUD Launcher
# Adapted from AGI LINK: STA WinForms loop, named-mutex single instance,
# existing-server attach, no redirected stdout/stderr pipes that can deadlock Node.
param(
    [string]$NodeExe = "",
    [switch]$NoWindow
)

$ErrorActionPreference = "Stop"
$BaseDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AgentJs = Join-Path $BaseDir "agent.mjs"
$CfgPath = Join-Path $BaseDir "config.json"
$LogDir = Join-Path $BaseDir "logs"
$script:LauncherLog = Join-Path $LogDir "launcher.log"
$script:NodeLog = Join-Path $LogDir "node.log"
$script:TrayPidFile = Join-Path $LogDir "tray.pid"
$script:TrayFailFile = Join-Path $LogDir "tray.failed"
$script:HudUrl = $null
$script:HudPort = 18810
$script:NodeName = "CRICKET-NODE"
$script:ServerProc = $null
$script:OwnsServer = $false
$script:TrayMutex = $null
$script:TrayMutexCreated = $false
$script:Tray = $null
$script:TrayIcon = $null
$script:TrayBitmap = $null

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

function Write-LauncherLog {
    param([string]$Level = "INFO", [string]$Message = "")
    try {
        $line = "[{0}] [{1}] [pid {2}] {3}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss.fff"), $Level, $PID, $Message
        Add-Content -LiteralPath $script:LauncherLog -Value $line -Encoding UTF8
    } catch {}
}

function Write-LauncherException {
    param([string]$Context, [System.Management.Automation.ErrorRecord]$ErrorRecord)
    if (-not $ErrorRecord) { return }
    $ex = $ErrorRecord.Exception
    $position = ""
    try { $position = [string]$ErrorRecord.InvocationInfo.PositionMessage } catch {}
    Write-LauncherLog "ERROR" ($Context + ": " + $ex.GetType().FullName + ": " + $ex.Message)
    if ($position) { Write-LauncherLog "ERROR" ("At " + $position.Trim()) }
    if ($ErrorRecord.ScriptStackTrace) { Write-LauncherLog "ERROR" ("Stack " + $ErrorRecord.ScriptStackTrace) }
}

function Get-LogTail {
    param([string]$Path, [int]$Lines = 20)
    try {
        if (Test-Path -LiteralPath $Path) {
            $tail = Get-Content -LiteralPath $Path -Tail $Lines -ErrorAction Stop
            if ($tail) { return ($tail -join [Environment]::NewLine) }
        }
    } catch {}
    return ""
}

function Test-HudAlive {
    param([int]$Port)
    $resp = $null
    try {
        $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/api/state")
        $req.Method = "GET"
        $req.Proxy = $null
        $req.KeepAlive = $false
        $req.Timeout = 900
        $req.ReadWriteTimeout = 900
        $resp = $req.GetResponse()
        return ([int]$resp.StatusCode -eq 200)
    } catch {
        return $false
    } finally {
        if ($resp) { try { $resp.Close() } catch {} }
    }
}

function Wait-Hud {
    param([int]$Port, [int]$TimeoutSec = 15)
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (Test-HudAlive $Port) { return $true }
        if ($script:ServerProc) {
            try { if ($script:ServerProc.HasExited) { return $false } } catch {}
        }
        Start-Sleep -Milliseconds 250
    }
    return (Test-HudAlive $Port)
}

function Open-HudWindow {
    if (-not $script:HudUrl) { return }
    try {
        $edge = @(
            "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
        ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        if ($edge) {
            Start-Process -FilePath $edge -ArgumentList @("--app=$($script:HudUrl)", "--window-size=1340,860") | Out-Null
        } else {
            Start-Process -FilePath $script:HudUrl | Out-Null
        }
        Write-LauncherLog "INFO" "Opened HUD window: $($script:HudUrl)"
    } catch {
        Write-LauncherException "Failed to open HUD window" $_
    }
}

function Invoke-NodeApi {
    param([string]$Path, [string]$Body = "{}")
    Invoke-RestMethod -Uri "http://127.0.0.1:$($script:HudPort)$Path" -Method Post -ContentType "application/json; charset=utf-8" -Body $Body | Out-Null
}

function Stop-OwnedServer {
    if (-not $script:OwnsServer) { return }
    try {
        if ($script:ServerProc -and -not $script:ServerProc.HasExited) {
            Write-LauncherLog "INFO" "Requesting graceful node shutdown pid=$($script:ServerProc.Id) port=$($script:HudPort)"
            try {
                Invoke-RestMethod -Uri "http://127.0.0.1:$($script:HudPort)/api/shutdown" -Method Post -ContentType "application/json; charset=utf-8" -Body "{}" -TimeoutSec 2 | Out-Null
            } catch {
                Write-LauncherException "Graceful shutdown request failed" $_
            }
            $deadline = (Get-Date).AddSeconds(5)
            while ((Get-Date) -lt $deadline) {
                try { if ($script:ServerProc.HasExited) { break } } catch { break }
                Start-Sleep -Milliseconds 150
            }
            try {
                if ($script:ServerProc.HasExited) {
                    Write-LauncherLog "INFO" "Node exited cleanly with code $($script:ServerProc.ExitCode)"
                    return
                }
            } catch {
                return
            }
            Write-LauncherLog "WARN" "Node still alive after 5s graceful shutdown wait; forcing process tree pid=$($script:ServerProc.Id)"
            & taskkill.exe /T /F /PID $script:ServerProc.Id 2>$null | Out-Null
        }
    } catch {
        Write-LauncherException "Failed to stop owned node" $_
    }
}

Write-LauncherLog "INFO" "=== CRICKET NODE tray launcher starting ==="

try {
    if (-not (Test-Path -LiteralPath $AgentJs)) { throw "Missing agent.mjs at $AgentJs" }

    try {
        if ([System.Threading.Thread]::CurrentThread.GetApartmentState().ToString() -ne "STA") {
            Write-LauncherLog "WARN" "Current host is not STA; relaunching hidden powershell.exe with -STA"
            $argList = @("-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", "`"$PSCommandPath`"")
            if ($NodeExe) { $argList += @("-NodeExe", "`"$NodeExe`"") }
            if ($NoWindow) { $argList += "-NoWindow" }
            Start-Process -FilePath "powershell.exe" -ArgumentList $argList -WindowStyle Hidden | Out-Null
            exit 0
        }
    } catch {
        Write-LauncherException "STA check/relaunch failed" $_
    }

    if (Test-Path -LiteralPath $CfgPath) {
        try {
            $cfg = Get-Content -LiteralPath $CfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($cfg.uiPort) { $script:HudPort = [int]$cfg.uiPort }
            if ($cfg.name) { $script:NodeName = [string]$cfg.name }
        } catch {
            Write-LauncherException "config.json parse failed; using defaults" $_
        }
    }
    $script:HudUrl = "http://127.0.0.1:$($script:HudPort)/ui"

    $createdNew = $false
    $mutexName = "Local\CricketNodeTray$($script:HudPort)"
    $script:TrayMutex = New-Object System.Threading.Mutex($true, $mutexName, [ref]$createdNew)
    $script:TrayMutexCreated = $createdNew
    if (-not $createdNew) {
        Write-LauncherLog "INFO" "Tray host already running ($mutexName); opening HUD instead of starting a duplicate."
        if ((Test-HudAlive $script:HudPort) -and -not $NoWindow) { Open-HudWindow }
        exit 0
    }

    Set-Content -LiteralPath $script:TrayPidFile -Value $PID -Encoding ASCII
    Remove-Item -LiteralPath $script:TrayFailFile -Force -ErrorAction SilentlyContinue

    if (-not $NodeExe -or -not (Test-Path -LiteralPath $NodeExe)) {
        $cands = @()
        try { $cands += (& where.exe node.exe 2>$null) } catch {}
        foreach ($c in ($cands | Select-Object -Unique)) {
            if ($c -and ($c -notmatch "WindowsApps") -and (Test-Path -LiteralPath $c)) {
                $NodeExe = $c
                break
            }
        }
    }
    if (-not $NodeExe -or -not (Test-Path -LiteralPath $NodeExe)) {
        throw "No valid Node.js executable found. Install Node 22+ from https://nodejs.org/"
    }

    if (Test-HudAlive $script:HudPort) {
        Write-LauncherLog "WARN" "HUD already alive on port $($script:HudPort); attaching tray without starting a second node."
        $script:OwnsServer = $false
    } else {
        # stdout/stderr are intentionally not redirected as pipes. The agent writes
        # its own log file; CRICKET_NODE_LOG points it at logs\node.log.
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $NodeExe
        $psi.Arguments = "`"$AgentJs`" --ui --ui-port $($script:HudPort)"
        $psi.WorkingDirectory = $BaseDir
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.EnvironmentVariables["CRICKET_NODE_LOG"] = $script:NodeLog
        $psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8"
        $script:ServerProc = [System.Diagnostics.Process]::Start($psi)
        $script:OwnsServer = $true
        Write-LauncherLog "INFO" "Started node pid=$($script:ServerProc.Id) exe=$NodeExe log=$($script:NodeLog)"
    }

    if (-not (Wait-Hud $script:HudPort 25)) {
        if ($script:ServerProc) {
            try {
                if ($script:ServerProc.HasExited) { Write-LauncherLog "ERROR" "agent.mjs exited early with code $($script:ServerProc.ExitCode)" }
                else { Write-LauncherLog "ERROR" "agent.mjs pid=$($script:ServerProc.Id) is running but HUD did not bind" }
            } catch {}
        }
        $nodeTail = Get-LogTail $script:NodeLog 25
        if ($nodeTail) { Write-LauncherLog "ERROR" "node.log tail:`n$nodeTail" }
        throw "HUD did not become ready on 127.0.0.1:$($script:HudPort) within 25 seconds."
    }

    Write-LauncherLog "INFO" "HUD is ready: $($script:HudUrl)"
    if (-not $NoWindow) { Open-HudWindow }

    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing

    $script:TrayBitmap = New-Object System.Drawing.Bitmap(32, 32)
    $g = [System.Drawing.Graphics]::FromImage($script:TrayBitmap)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::FromArgb(0, 0, 0, 0))
    $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 24, 26, 31))
    $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 72, 77, 88), 1.8)
    $g.FillRectangle($bgBrush, 2, 2, 28, 28)
    $g.DrawRectangle($borderPen, 2, 2, 28, 28)
    $wBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 236, 238, 242))
    $oBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 240, 90, 40))
    $g.FillRectangle($wBrush, 7, 7, 8, 8)
    $g.FillRectangle($oBrush, 17, 7, 8, 8)
    $g.FillRectangle($wBrush, 7, 17, 18, 8)
    $g.Dispose()
    $borderPen.Dispose()
    $bgBrush.Dispose()
    $wBrush.Dispose()
    $oBrush.Dispose()
    $script:TrayIcon = [System.Drawing.Icon]::FromHandle($script:TrayBitmap.GetHicon())

    $script:Tray = New-Object System.Windows.Forms.NotifyIcon
    $script:Tray.Icon = $script:TrayIcon
    $script:Tray.Text = "CRICKET NODE // $($script:NodeName) (:$($script:HudPort))"
    $script:Tray.Visible = $true

    $menu = New-Object System.Windows.Forms.ContextMenuStrip
    $miOpen = $menu.Items.Add("打开控制台")
    $miOpen.Add_Click({ try { Open-HudWindow } catch { Write-LauncherException "Open HUD menu action failed" $_ } })

    $miPause = $menu.Items.Add("暂停接单")
    $miPause.Add_Click({
        try { Invoke-NodeApi "/api/pause" '{"paused":true}'; Write-LauncherLog "INFO" "Paused from tray menu" }
        catch { Write-LauncherException "Pause menu action failed" $_ }
    })

    $miResume = $menu.Items.Add("恢复接单")
    $miResume.Add_Click({
        try { Invoke-NodeApi "/api/resume" '{}'; Write-LauncherLog "INFO" "Resumed from tray menu" }
        catch { Write-LauncherException "Resume menu action failed" $_ }
    })

    $miFlush = $menu.Items.Add("立即补交")
    $miFlush.Add_Click({
        try { Invoke-NodeApi "/api/flush" '{}'; Write-LauncherLog "INFO" "Manual outbox flush requested from tray menu" }
        catch { Write-LauncherException "Flush menu action failed" $_ }
    })

    $miLogs = $menu.Items.Add("打开日志目录")
    $miLogs.Add_Click({
        try { Start-Process -FilePath "explorer.exe" -ArgumentList "`"$LogDir`"" | Out-Null }
        catch { Write-LauncherException "Open logs menu action failed" $_ }
    })

    $menu.Items.Add("-") | Out-Null
    $miQuit = $menu.Items.Add("退出")
    $miQuit.Add_Click({
        Write-LauncherLog "INFO" "Quit requested from tray menu"
        try { if ($script:Tray) { $script:Tray.Visible = $false } } catch {}
        Stop-OwnedServer
        [System.Windows.Forms.Application]::Exit()
    })

    $script:Tray.ContextMenuStrip = $menu
    $script:Tray.Add_DoubleClick({ try { Open-HudWindow } catch { Write-LauncherException "Tray double-click failed" $_ } })
    $script:Tray.ShowBalloonTip(2500, "CRICKET NODE 已启动", "节点 $($script:NodeName) 就绪，双击托盘图标可随时呼出控制台。", [System.Windows.Forms.ToolTipIcon]::Info)

    Write-LauncherLog "INFO" "Tray message loop entering (server owner=$($script:OwnsServer))"
    [System.Windows.Forms.Application]::Run()
    Write-LauncherLog "INFO" "Tray message loop exited"
} catch {
    Write-LauncherException "Fatal tray launcher error" $_
    try { Set-Content -LiteralPath $script:TrayFailFile -Value $_.Exception.Message -Encoding UTF8 } catch {}
    exit 1
} finally {
    try { if ($script:TrayMutexCreated) { Remove-Item -LiteralPath $script:TrayPidFile -Force -ErrorAction SilentlyContinue } } catch {}
    try { if ($script:Tray) { $script:Tray.Visible = $false; $script:Tray.Dispose() } } catch {}
    try { if ($script:TrayIcon) { $script:TrayIcon.Dispose() } } catch {}
    try { if ($script:TrayBitmap) { $script:TrayBitmap.Dispose() } } catch {}
    try { if ($script:TrayMutex -and $script:TrayMutexCreated) { $script:TrayMutex.Dispose() } } catch {}
}
