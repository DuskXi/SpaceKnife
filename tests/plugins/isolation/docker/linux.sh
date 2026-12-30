#!/usr/bin/env bash
# 在容器里编译、再断网跑隔离验收（Dockerfile 的镜像）。源码只读挂在 /src，产物在卷 /target，结果写 /out：
#   docker build -t sk-plugin-iso tests/plugins/isolation/docker
#   docker run --rm -v "$PWD":/src:ro -v sk-iso-target:/target -v sk-iso-cargo:/root/.cargo/registry \
#     sk-plugin-iso bash /src/tests/plugins/isolation/docker/linux.sh build
#   docker run --rm --network none --cap-add NET_ADMIN -v "$PWD":/src:ro -v sk-iso-target:/target -v "$PWD/out":/out \
#     sk-plugin-iso bash /src/tests/plugins/isolation/docker/linux.sh run --shell tauri
# 系统的沙箱（run 的 sandbox 那一项）要看几种环境：
#   -e SKP_USER=1        用普通用户跑，像真的桌面；Electron 这时不带 --no-sandbox。root 跑时另要 --cap-add SYS_ADMIN，bwrap 才起得来
#   -e SKP_NO_BWRAP=1    当作没有 bubblewrap：WebKit 的沙箱开不了
#   -e SKP_LATE=1        试的时候起得来，真开插件时起不来，WebKit 就把程序中止（trying 那一项）
#   -e SKP_SANDBOX=1|0   这里应该有 / 没有
#   -e SKP_OFFLINE=1     连假网卡也没有：自检里 WebRTC 试不成，插件照样要打得开（ports 那一项）
# 界面先在外面生成好（apps/desktop 里 pnpm generate；Electron 外壳里 pnpm build）。
# 崩溃时不写转储：Docker Desktop 的 Linux 在 WSL 里，内核把转储交给 WSL，写进 Windows 用户的 C 盘
# （%LOCALAPPDATA%\Temp\wsl-crashes），一个几 GB。`ulimit -c 0` 对这种交出去的不管用，要限成 1 个字节
# （2026-12-28 试过）。自己另起容器的，用 docker run --ulimit core=1:1。
set -e
prlimit --pid $$ --core=1:1 2>/dev/null || true
mkdir -p /work && tar -C /src --exclude=node_modules --exclude=./target --exclude=./.git --exclude=./.claude --exclude=./site -cf - . | tar -C /work -xf -
cd /work
export CARGO_TARGET_DIR=/target CARGO_BUILD_JOBS=${JOBS:-8}
if [ "$1" = build ]; then
  # 看得见页面里面的那一份先编：它和原样的程序用同一个文件名，后编的那份留在原处
  node tests/plugins/isolation/inspectable.mjs /target/debug/spaceknife-look
  cargo build --locked -p spaceknife-desktop --features probe,tauri/custom-protocol
  cargo build --locked -p sk-server --bin spaceknife-cli
  exit
fi
shift
# 断开真网：这里造一个假网卡和默认路由，任何发往外面的包都落在这台「假互联网」上；DNS 指到诱饵
ip link set lo up
if [ -z "$SKP_OFFLINE" ]; then
  ip link add sk0 type dummy && ip addr add 10.99.0.2/24 dev sk0 && ip link set sk0 up
  ip neigh add 10.99.0.1 lladdr 02:00:00:00:00:01 dev sk0 && ip route add default via 10.99.0.1
fi
tcpdump -i sk0 -n -l > /out/outside.txt 2>/dev/null &
echo "nameserver 127.0.0.1" > /etc/resolv.conf
export SKP_DNS_PORT=53 SKP_LAN=1 SKP_ELECTRON=/opt/electron/node_modules/electron/dist/electron
# 容器里没有显卡：不加这个参数，Electron 拿不到 WebGL，主图是空白的。只在测试里加，从命令行给没打包的外壳；
# 正式版的主界面和插件页面都不带。它是整个程序的开关，所以测试里插件的页面也用得到处理器画图
# （SwiftShader，在浏览器的显卡进程里跑），比正式版多出这一面
export SKP_ELECTRON_ARGS="--enable-unsafe-swiftshader $SKP_ELECTRON_ARGS"
[ -n "$SKP_USER" ] || SKP_ELECTRON_ARGS="--no-sandbox $SKP_ELECTRON_ARGS"
[ -z "$SKP_NO_BWRAP" ] || mv /usr/bin/bwrap /usr/bin/bwrap.away
[ -z "$SKP_LATE" ] || { mv /usr/bin/bwrap /usr/bin/bwrap.real && install -m 755 tests/plugins/isolation/docker/late.sh /usr/bin/bwrap; }
# 屏幕的画面放在文件里，验收拿它看真的屏幕是什么样
export SKP_SCREEN=/tmp/screen && mkdir -p $SKP_SCREEN && chmod 755 $SKP_SCREEN
Xvfb :99 -ac -screen 0 1500x950x24 -fbdir $SKP_SCREEN >/dev/null 2>&1 &
export DISPLAY=:99 GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 NO_AT_BRIDGE=1
sleep 1
openbox >/dev/null 2>&1 &
code=0
mkdir -p /tmp/out && chmod 777 /tmp/out
all=(dbus-run-session -- node tests/plugins/isolation/run.mjs --app /target/debug/spaceknife --look /target/debug/spaceknife-look --cli /target/debug/spaceknife-cli --out /tmp/out "$@")
if [ -n "$SKP_USER" ]; then
  # 53 端口也要给普通用户用
  sysctl -qw net.ipv4.ip_unprivileged_port_start=0 2>/dev/null || true
  useradd -m lenny && chown -R lenny /work/tests /work/apps/electron-shell && xhost +local: >/dev/null 2>&1 || true
  setpriv --reuid=lenny --regid=lenny --init-groups env HOME=/home/lenny "${all[@]}" || code=$?
else
  "${all[@]}" || code=$?
fi
sleep 1
cp /tmp/out/* /out/ 2>/dev/null || true
if grep -q '> 1\.1\.1\.1\.' /out/outside.txt; then
  echo "✗ 插件视图有包发往外网（/out/outside.txt）"; code=1
else
  echo "✓ 抓包：插件视图没有一个包发往外网（对照组发了 $(grep -c '> 9\.9\.9\.9\.' /out/outside.txt) 个）"
fi
exit $code
