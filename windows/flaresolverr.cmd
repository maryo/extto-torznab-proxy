@echo off
cd /d "%~dp0" || exit /b 1
rem Clean up after a crash and use installed Chrome (FlareSolverr#1835)
taskkill /f /fi "USERNAME eq extto-torznab-proxy-flaresolverr" /im chrome.exe /im chromedriver.exe >nul 2>&1
rmdir /s /q _internal\chrome temp 2>nul
mkdir temp
flaresolverr.exe
