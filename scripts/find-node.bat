@echo off
REM Makes npm/node available to the other .bat files.
REM 1) Already on PATH? Done.
REM 2) Otherwise look inside conda environments (e.g. your "dev" env),
REM    because double-clicked .bat files don't run "conda activate".
REM Override: set LITTLE_GUY_NODE_DIR to the folder that contains node.exe.

where npm >nul 2>nul && goto :eof

if defined LITTLE_GUY_NODE_DIR if exist "%LITTLE_GUY_NODE_DIR%\npm.cmd" (
  set "PATH=%LITTLE_GUY_NODE_DIR%;%PATH%"
  goto :eof
)

for %%R in ("%USERPROFILE%\miniconda3" "%USERPROFILE%\anaconda3" "%USERPROFILE%\.conda" "%LOCALAPPDATA%\miniconda3" "%ProgramData%\miniconda3" "%ProgramData%\anaconda3") do (
  if exist "%%~R\envs\dev\npm.cmd" (
    set "PATH=%%~R\envs\dev;%PATH%"
    echo Using Node.js from conda env: %%~R\envs\dev
    goto :eof
  )
)
for %%R in ("%USERPROFILE%\miniconda3" "%USERPROFILE%\anaconda3" "%USERPROFILE%\.conda" "%LOCALAPPDATA%\miniconda3" "%ProgramData%\miniconda3" "%ProgramData%\anaconda3") do (
  for /d %%E in ("%%~R\envs\*") do (
    if exist "%%~E\npm.cmd" (
      set "PATH=%%~E;%PATH%"
      echo Using Node.js from conda env: %%~E
      goto :eof
    )
  )
)
