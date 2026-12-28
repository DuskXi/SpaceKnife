# Linux 上的隔离验收：WebKitGTK 4.1、Electron 和 Xvfb，编译和运行都在容器里，不动宿主系统。
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev librsvg2-dev libxdo-dev libssl-dev \
      gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-nice \
      build-essential pkg-config curl ca-certificates file xz-utils unzip clang \
      xvfb xdotool xauth x11-utils openbox dbus-x11 procps iproute2 tcpdump fonts-dejavu-core \
      libnss3 libasound2t64 libgbm1 \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://nodejs.org/dist/v24.12.0/node-v24.12.0-linux-x64.tar.xz | tar -xJ -C /usr/local --strip-components=1
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain 1.99.1
# 和 apps/electron-shell/package.json 同一个版本
RUN mkdir /opt/electron && cd /opt/electron && npm init -y >/dev/null && npm install electron@44.9.3 && node node_modules/electron/install.js
ENV PATH=/root/.cargo/bin:$PATH
