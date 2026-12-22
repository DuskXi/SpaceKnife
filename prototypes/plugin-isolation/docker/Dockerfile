# Linux 的隔离验证：WebKitGTK 4.1 + Xvfb，编译和运行都在容器里，不动宿主系统。
ARG BASE=ubuntu:24.04
FROM ${BASE}
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev librsvg2-dev libxdo-dev libssl-dev \
      gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-nice \
      build-essential pkg-config curl ca-certificates file xz-utils unzip \
      xvfb xdotool xauth x11-utils xclip openbox dbus-x11 procps iproute2 tcpdump fonts-dejavu-core \
      libnss3 libasound2t64 libgbm1 || apt-get install -y --no-install-recommends \
      libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev librsvg2-dev libssl-dev \
      gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-nice \
      build-essential pkg-config curl ca-certificates file xz-utils unzip \
      xvfb xdotool xauth x11-utils xclip openbox dbus-x11 procps iproute2 tcpdump fonts-dejavu-core \
      libnss3 libasound2 libgbm1
RUN curl -fsSL https://nodejs.org/dist/v22.21.1/node-v22.21.1-linux-x64.tar.xz | tar -xJ -C /usr/local --strip-components=1
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain 1.99.1
ENV PATH=/root/.cargo/bin:$PATH
