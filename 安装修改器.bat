@echo off
chcp 65001 >nul
set PYTHONIOENCODING=utf-8
set PYTHONUTF8=1
set PYTHONNOUSERSITE=1
cd /d "%~dp0"
set "PY="
where python >nul 2>nul
if not errorlevel 1 set "PY=python"
if not defined PY (
  where py >nul 2>nul
  if not errorlevel 1 set "PY=py -3"
)
if not defined PY (
  echo [错误] 未找到 Python，请先安装 Python 3 并勾选 Add to PATH。
  echo.
  pause
  exit /b 1
)
%PY% -S install.py install
if errorlevel 1 (
  echo.
  echo [失败] 安装未完成，请把上面的错误信息反馈。
) else (
  echo.
  echo [完成] 请完全退出游戏后重新启动，进入游戏按 F8 打开修改器。
)
echo.
pause
