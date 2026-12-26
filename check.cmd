@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "status=1"
for %%N in (node.exe) do set "acpNode=%%~$PATH:N"
if not defined acpNode goto missing
pushd "%~dp0" || goto incomplete
if not exist "bin\acp-compat" goto unpack
"%acpNode%" bin\acp-compat check
set "status=%errorlevel%"
popd
goto done
:missing
echo Install Node.js 20+ and retry. See README.md.
goto done
:unpack
popd
:incomplete
echo Extract the entire archive and retry.
:done
pause
exit /b %status%
