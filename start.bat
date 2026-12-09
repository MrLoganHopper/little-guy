@echo off
REM Start Little Guy in development mode (hot reload for code, settings and art).
setlocal
cd /d "%~dp0"
call "%~dp0scripts\find-node.bat"

where npm >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js is not installed ^(or not on PATH^), so Little Guy can't start.
  echo Install the LTS version from https://nodejs.org , then run setup.bat again.
  goto :end
)

if not exist "desktop\node_modules\electron-vite" (
  echo.
  echo The desktop app isn't installed yet. Run setup.bat first.
  echo ^(If setup.bat already ran, scroll through its window for an npm error.^)
  goto :end
)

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
  goto :end
)

REM New features can add packages. Install them if any are missing.
if not exist "desktop\node_modules\roughjs\package.json" (
  echo Installing new parts ^(one time^)...
  pushd desktop
  call npm install
  popd
)

cd desktop
echo Starting Little Guy... ^(keep this window open; closing it quits him^)
call npm run dev

:end
echo.
echo Little Guy stopped. If that was unexpected, the message above says why,
echo and logs\little-guy.log has details.
pause
