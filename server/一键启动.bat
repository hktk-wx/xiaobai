@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist node_modules (
  echo 第一次启动，正在安装依赖，请稍等...
  call npm install
)

echo 正在自动找空闲端口启动，不会动你正在用的端口...
node server.js
pause