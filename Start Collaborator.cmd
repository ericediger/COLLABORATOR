@echo off
cd /d "%~dp0"
if exist "runtime\node.exe" (
  "runtime\node.exe" scripts\launch.js
) else (
  node scripts\launch.js
)
pause
