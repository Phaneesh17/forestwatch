@echo off
setlocal EnableExtensions
title ForestWatch AI Launcher
cd /d "%~dp0"

echo.
echo ============================================
echo        FORESTWATCH AI - STARTUP
echo ============================================
echo.

if not exist "backend\requirements.txt" goto wrong_folder
if not exist "frontend\package.json" goto wrong_folder
goto folder_ok
:wrong_folder
echo This file is not inside the ForestWatch project folder.
echo It must sit next to the "backend" and "frontend" folders, for example:
echo     forestwatch\START_FORESTWATCH.bat
echo     forestwatch\backend\
echo     forestwatch\frontend\
echo Current folder: %CD%
echo Move this file into the project folder ^(or extract ForestWatch.zip^) and run it again.
pause
exit /b 1
:folder_ok

where python >nul 2>nul
if errorlevel 1 (
  echo Python was not found. Install Python 3.11+ from https://www.python.org/downloads/
  echo IMPORTANT: enable "Add Python to PATH" during installation.
  pause
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 18+ from https://nodejs.org/
  pause
  exit /b 1
)

if not exist "backend\.env" (
  echo Creating backend configuration...
  >"backend\.env" echo DATABASE_URL=sqlite:///./forestwatch_dev.db
  >>"backend\.env" echo CORS_ORIGINS=http://127.0.0.1:5173,http://localhost:5173
  >>"backend\.env" echo IMAGE_DIR=./data/images
  >>"backend\.env" echo SH_PROVIDER=cdse
  >>"backend\.env" echo SH_CLIENT_ID=
  >>"backend\.env" echo SH_CLIENT_SECRET=
  >>"backend\.env" echo GFW_API_KEY=
)

if not exist "backend\.venv\Scripts\python.exe" (
  echo Creating backend Python environment...
  python -m venv backend\.venv
  if errorlevel 1 (
    echo Failed to create Python environment.
    pause
    exit /b 1
  )
)

echo Installing/checking backend dependencies...
"backend\.venv\Scripts\python.exe" -m pip install -r "backend\requirements.txt"
if errorlevel 1 (
  echo Backend dependency installation failed. See the error above.
  pause
  exit /b 1
)

if not exist "frontend\node_modules" (
  echo Installing frontend dependencies...
  pushd frontend
  call npm install
  if errorlevel 1 (
    popd
    echo Frontend dependency installation failed.
    pause
    exit /b 1
  )
  popd
)

if not exist "backend\data\images" mkdir "backend\data\images"

netstat -ano | findstr /R /C:":8000 .*LISTENING" >nul
if not errorlevel 1 (
  echo.
  echo Port 8000 is already in use. This is usually an OLD ForestWatch backend window.
  echo Close every "ForestWatch Backend" window ^(or the program using port 8000^) and run this again.
  pause
  exit /b 1
)

echo.
echo Starting BACKEND on http://127.0.0.1:8000 ...
start "ForestWatch Backend" /D "%~dp0backend" cmd /k ""%~dp0backend\.venv\Scripts\python.exe" -m uvicorn app.main:app --host 127.0.0.1 --port 8000"

echo Waiting for backend health check...
set "HEALTH_OK="
for /L %%n in (1,1,25) do (
  powershell -NoProfile -Command "try { $r=Invoke-RestMethod -Uri 'http://127.0.0.1:8000/api/health' -TimeoutSec 2; if ($r.ok -eq $true) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>nul
  if not errorlevel 1 (
    set "HEALTH_OK=1"
    goto backend_ready
  )
  timeout /t 2 /nobreak >nul
)

:backend_ready
if not defined HEALTH_OK (
  echo.
  echo ERROR: Backend did not become ready on port 8000.
  echo Check the "ForestWatch Backend" window for the Python error.
  echo You can also open http://127.0.0.1:8000/api/health after fixing it.
  pause
  exit /b 1
)

echo Backend is responding.
echo Starting FRONTEND on http://127.0.0.1:5173 ...
start "ForestWatch Frontend" /D "%~dp0frontend" cmd /k "npm run dev -- --host 127.0.0.1"

timeout /t 4 /nobreak >nul
start "" "http://127.0.0.1:5173"

echo.
echo ForestWatch AI is running.
echo Backend health: http://127.0.0.1:8000/api/health
echo Website:        http://127.0.0.1:5173
echo Keep both terminal windows open while using the site.
pause
