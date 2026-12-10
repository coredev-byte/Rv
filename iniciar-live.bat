@echo off
title Tribunal da IA - NAO FECHE
cd /d "%~dp0"
:volta
echo [%date% %time%] Iniciando o Tribunal da IA...
node server\index.mjs
echo [%date% %time%] O sistema parou. Reiniciando em 5 segundos...
timeout /t 5 /nobreak >nul
goto volta
