@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo 紙読み取り・試験サーバを起動します（本番には出しません）
echo 終了するときはこの窓で Ctrl+C
echo.
node scripts\start-paper-trial.mjs
echo.
pause
