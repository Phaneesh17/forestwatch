@echo off
setlocal
cd /d "%~dp0"
if not exist ".env" (
  echo Missing backend\.env. Run START_FORESTWATCH.bat from the main folder first.
  pause
  exit /b 1
)
if not exist ".venv\Scripts\python.exe" (
  echo Missing Python environment. Run START_FORESTWATCH.bat from the main folder first.
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -m uvicorn app.main:app --host 127.0.0.1 --port 8000
pause
