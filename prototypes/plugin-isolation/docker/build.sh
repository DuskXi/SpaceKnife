#!/usr/bin/env bash
# WSL 里：在容器里编译 Linux 版原型（产物在 docker 卷 skp-target）
W=$(cd "$(dirname "$0")/.." && pwd)
docker run --rm --cpus 8 -v "$W":/src:ro -v skp-target:/target -v skp-cargo:/root/.cargo/registry sk-plugin-probe:24.04 bash /src/docker/linux.sh build 2>&1 | grep -E '^error|-->|Finished'
