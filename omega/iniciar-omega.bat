@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules call npm install
if not exist .env copy .env.example .env >nul
start "" http://127.0.0.1:4747
npm start
