@echo off
cd /d "%~dp0"
title Christmas Tree - local server
echo.
echo   ================================================
echo    Christmas Tree
echo    URL : http://127.0.0.1:8899/
echo    Stop: close this window
echo   ================================================
echo.
start "" http://127.0.0.1:8899/
python serve.py
echo.
echo   [Server stopped] If this was an error, check that Python is installed.
echo.
pause
