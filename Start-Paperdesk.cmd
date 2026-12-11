@echo off
setlocal
pushd "%~dp0"
python -m paperdesk --open %*
set "paperdesk_exit=%errorlevel%"
popd
if not "%paperdesk_exit%"=="0" pause
exit /b %paperdesk_exit%
