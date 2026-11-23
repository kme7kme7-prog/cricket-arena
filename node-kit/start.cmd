@echo off
rem 蛐蛐场计算节点 · Windows 启动脚本。双击即可。
rem
rem 第一次跑会自动把 config.example.json 复制成 config.json，
rem 然后打开记事本让你改 coordinator 地址。改完关掉记事本再双击一次。
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [错误] 没找到 Node。请先装 Node 22 或更新版本： https://nodejs.org/
  echo.
  pause
  exit /b 1
)

if not exist "config.json" (
  copy /y "config.example.json" "config.json" >nul
  echo.
  echo 已生成 config.json。现在打开让你改 coordinator —— 填协调器地址，例如：
  echo     http://127.0.0.1:8100      （协调器就在这台机器上）
  echo     http://1.2.3.4:8100        （协调器在云服务器上）
  echo.
  echo 改完保存、关掉记事本，这个窗口会自动继续启动节点。
  echo.
  notepad "config.json"
)

echo.
echo ============================================================
echo  蛐蛐场计算节点启动中…… 关掉这个窗口即可停止。
echo  日志同时写入 node.log
echo ============================================================
echo.
node "%~dp0agent.mjs" --config "%~dp0config.json"
set code=%errorlevel%
echo.
if not "%code%"=="0" (
  echo [退出码 %code%] 节点异常结束，上面的错误信息说明了原因。
  echo 注册被拒绝时，核对 config.json 的 secret 与协调器是否一致。
) else (
  echo 节点已正常退出。
)
echo.
pause
