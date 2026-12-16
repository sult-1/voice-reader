@echo off
rem Drag the original book PDF and drop it on this file.
chcp 65001 >nul
set PYTHONIOENCODING=utf-8
set PY=python
where py >nul 2>nul && set PY=py -3
%PY% "%~dp0summarize_book.py" "%~1"
pause
