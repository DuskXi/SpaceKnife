#!/bin/bash
# 顶替 bwrap：程序试沙箱的那个进程（--plugin-sandbox-check）里照常，别处起不来
p=$PPID
while [ "${p:-0}" -gt 1 ]; do
  tr '\0' ' ' < /proc/$p/cmdline 2>/dev/null | grep -q -- --plugin-sandbox-check && exec /usr/bin/bwrap.real "$@"
  p=$(awk '/^PPid/{print $2}' /proc/$p/status 2>/dev/null)
done
echo "bwrap: No permissions" >&2
exit 1
