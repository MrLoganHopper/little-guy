@echo off
REM One-time setup for Little Guy on Windows. Double-click or run from a terminal.
setlocal
cd /d "%~dp0"

echo.
echo === 1/4  Python environment (agent\.venv) ===
set "PY="
where py >nul 2>nul && set "PY=py -3"
if not defined PY (where python >nul 2>nul && set "PY=python")
if not defined PY (
  echo Could not find Python. Install Python 3.10+ from python.org ^(tick "Add to PATH"^) and run this again.
  goto :fail
)
if not exist "agent\.venv\Scripts\python.exe" (
  %PY% -m venv agent\.venv || goto :fail
)
"agent\.venv\Scripts\python.exe" -m pip install --upgrade pip >nul
"agent\.venv\Scripts\python.exe" -m pip install -r agent\requirements-dev.txt || goto :fail

echo.
echo === 2/4  Voice: hold L to talk (optional) ===
REM Speech is recognized on this computer. If this step fails, everything else still works.
"agent\.venv\Scripts\python.exe" -m pip install -r agent\requirements-voice.txt
if errorlevel 1 (
  echo.
  echo The voice packages didn't install, so holding L won't work yet. Everything else will.
  echo Scroll up for the error and send it to whoever helps you with Little Guy.
) else (
  pushd agent
  "..\agent\.venv\Scripts\python.exe" -m lgagent.voice --download
  popd
)

echo.
echo === 3/4  API key file ===
if not exist "agent\.env" (
  copy "agent\.env.example" "agent\.env" >nul
  echo Created agent\.env. Paste your ANTHROPIC_API_KEY there later if you want AI help ^(optional^).
) else (
  echo agent\.env already exists.
)

echo.
echo === 4/4  Desktop app (npm install) ===
call "%~dp0scripts\find-node.bat"
for /f "delims=" %%V in ('node -v 2^>nul') do echo Node.js %%V
where npm >nul 2>nul || (
  echo Could not find npm. Install Node.js 22 LTS or newer from https://nodejs.org and run this again.
  echo ^(Close and reopen this window after installing so Windows picks up the new PATH.^)
  goto :fail
)
pushd desktop
call npm install || (popd & goto :fail)
popd
REM Electron's program files download in a post-install step that can be
REM skipped or blocked. Fetch them now if they're missing.
if not exist "desktop\node_modules\electron\path.txt" (
  echo Downloading the Electron runtime ^(about 100 MB, one time only^)...
  pushd desktop
  node node_modules\electron\install.js
  popd
)
if not exist "desktop\node_modules\electron\path.txt" (
  echo.
  echo Electron could not be downloaded. Check your internet connection, then run
  echo setup.bat again. The error above says what went wrong.
  goto :fail
)

echo.
echo All set! Start Little Guy with start.bat
pause
exit /b 0

:fail
echo.
echo Setup did not finish. Scroll up for the error.
pause
exit /b 1
