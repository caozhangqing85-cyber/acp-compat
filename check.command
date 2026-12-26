#!/bin/sh
# Finder may provide a shorter PATH than an interactive terminal.
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
export PATH
status=1
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Install Node.js 20+ and retry. See README.md.' '请先安装 Node.js 20 或更新版本，再重试。'
elif ! CDPATH= cd -P "$(dirname "$0")" || [ ! -f bin/acp-compat ]; then
  printf '%s\n' 'Extract the entire archive and retry.' '请先完整解压，再重试。'
else
  node bin/acp-compat check
  status=$?
fi
if [ -t 0 ]; then
  printf '%s' 'Press Return to close · 按回车结束 '
  IFS= read -r answer
fi
exit "$status"
