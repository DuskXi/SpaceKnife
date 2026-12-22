#!/usr/bin/env bash
# 在容器里编译并跑 Linux 的验证。源码只读挂在 /src，编译产物在卷 /target，结果写 /out。
#   docker/linux.sh build | run <run.mjs 的参数…>
set -e
rm -rf /work && mkdir -p /work && cp -r /src/. /work/ && cd /work
export CARGO_BUILD_JOBS=8
if [ "$1" = build ]; then
  # 各用各的编译目录：tauri-build 会把上一次的权限清单留在 OUT_DIR 里
  # 自动生成的 permissions/ 一旦留在源码里，不带清单的那份也会变成带清单的
  rm -rf tauri/capabilities/acl.json tauri/permissions tauri/gen; cd tauri
  CARGO_TARGET_DIR=/target/noacl cargo build --release && cp /target/noacl/release/sk-plugin-probe /target/probe-noacl
  SKP_ACL=1 CARGO_TARGET_DIR=/target/acl cargo build --release && cp /target/acl/release/sk-plugin-probe /target/probe-acl
  exit
fi
shift
# 断开真网：容器用 --network none 起，这里造一个假网卡和默认路由，任何发往外面的包都落在这台「假互联网」上；
# DNS 指到诱饵（127.0.0.1:53）
ip link set lo up
ip link add sk0 type dummy && ip addr add 10.99.0.2/24 dev sk0 && ip link set sk0 up
ip neigh add 10.99.0.1 lladdr 02:00:00:00:00:01 dev sk0 && ip route add default via 10.99.0.1
tcpdump -i sk0 -n -l > /out/outside.txt 2>/dev/null & # 想出去的包都会在这里露面
echo "nameserver 127.0.0.1" > /etc/resolv.conf
export SKP_DNS_PORT=53
Xvfb :99 -screen 0 1280x900x24 >/dev/null 2>&1 &
export DISPLAY=:99 GDK_BACKEND=x11 WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1 NO_AT_BRIDGE=1
unset WAYLAND_DISPLAY
sleep 1
openbox >/dev/null 2>&1 &
exec dbus-run-session -- node run.mjs --clip "$@"
