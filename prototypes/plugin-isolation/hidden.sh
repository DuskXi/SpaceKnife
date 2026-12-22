#!/usr/bin/env bash
# Windows 本机：在一个看不见的桌面上跑 run.mjs，临时文件放 G 盘。用法：./hidden.sh <日志> <run.mjs 的参数…>
set -e
here=$(cygpath -m "$(cd "$(dirname "$0")" && pwd)")
log=$(cygpath -w "$(realpath -m "$1")"); shift
: "${SKP_TMP:=G:/sk-test/tmp-plugin}" && mkdir -p "$SKP_TMP" && export TEMP=$SKP_TMP TMP=$SKP_TMP
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$here/../../packaging/hidden-desktop.ps1" -Log "$log" -TimeoutMinutes 60 -CommandLine "node $here/run.mjs $*"
