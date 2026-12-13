@echo off
rem Double-click to get the Microsoft Store update ready (see store-submit.ps1).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0store-submit.ps1" %*
