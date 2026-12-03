@echo off
setlocal
cd /d "%~dp0"
if not exist "node_modules\ethers\package.json" (
  call npm ci
  if errorlevel 1 goto failed
)
call npm run build
if errorlevel 1 goto failed
node scripts/windows-demo.mjs
if errorlevel 1 goto failed
start "" "http://127.0.0.1:4317/"
exit /b 0
:failed
echo Claimcheck could not start. See the error above.
pause
exit /b 1
