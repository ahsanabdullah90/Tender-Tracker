@echo off
setlocal
title Tender Tracker

:: Resolve project root from script directory
cd /d "%~dp0\.."

set "APP_PORT=%PORT%"
if "%APP_PORT%"=="" set "APP_PORT=3000"

:: Verify node_modules exists, install if missing on fresh clone
if not exist "node_modules\" (
    echo First-time setup detected. Installing dependencies...
    call npm install
    if %errorlevel% neq 0 (
        echo [ERROR] Command failed with exit code %errorlevel%.
        pause
        exit /b %errorlevel%
    )
)

:: Optional foreground console mode for diagnostics (--console)
if /i "%~1"=="--console" goto console_mode

call :ensure_build
if %errorlevel% neq 0 (
    echo [ERROR] Build failed with exit code %errorlevel%.
    pause
    exit /b %errorlevel%
)

:: Launch standalone desktop window + Windows system tray quietly
start "" wscript.exe "%~dp0launch-desktop.vbs" %*
exit /b 0

:console_mode
echo =======================================================================
echo              Tender Tracker - Solo-Operator Console
echo =======================================================================
echo.

:: Check if the server is already active on configured port
netstat -ano | findstr /r /c:":%APP_PORT% " | findstr "LISTENING" >nul 2>&1
if %errorlevel% equ 0 (
    echo [Tender Tracker] Application is already running on http://127.0.0.1:%APP_PORT%.
    echo Opening browser...
    start "" "http://127.0.0.1:%APP_PORT%"
    timeout /t 2 >nul
    exit /b 0
)

call :ensure_build
if %errorlevel% neq 0 (
    echo [ERROR] Build failed with exit code %errorlevel%.
    pause
    exit /b %errorlevel%
)

echo Starting server...
:: Spawn background browser waiter that opens the tab as soon as configured port responds
start "" powershell -WindowStyle Hidden -Command "$port = if ($env:APP_PORT) { $env:APP_PORT } else { '3000' }; $url = ('http://127.0.0.1:' + $port); for ($i=0; $i -lt 30; $i++) { try { $r = [System.Net.WebRequest]::Create($url); $r.Timeout = 800; $resp = $r.GetResponse(); $resp.Close(); Start-Process $url; break } catch { Start-Sleep -Milliseconds 500 } }"

:: Start production server (use npm run dev for interactive development)
call npm start

if %errorlevel% neq 0 (
    echo.
    echo [ERROR] Tender Tracker stopped unexpectedly with exit code %errorlevel%.
    pause
)
exit /b %errorlevel%

:ensure_build
node -e "const fs=require('fs'),path=require('path');const h='dist/index.html',s='dist-server/server.mjs';if(!fs.existsSync(h)||!fs.existsSync(s))process.exit(1);const b=Math.min(fs.statSync(h).mtimeMs,fs.statSync(s).mtimeMs);const max=(p)=>{if(!fs.existsSync(p))return 0;const st=fs.statSync(p);if(!st.isDirectory())return st.mtimeMs;return fs.readdirSync(p,{withFileTypes:true}).reduce((m,d)=>Math.max(m,max(path.join(p,d.name))),0)};const srcMax=Math.max(max('src'),max('server.ts'),max('index.html'),max('package.json'));process.exit(srcMax>b?1:0);"
if %errorlevel% neq 0 (
    echo Building production UI and server bundle...
    call npm run build
    exit /b %errorlevel%
)
exit /b 0
