// full 变体：插件自己的脚本之前运行。只是最后一层，不能当作唯一的防线（见 README）。
"use strict";
(() => {
  const gone = ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCRtpSender", "RTCRtpReceiver", "RTCIceTransport", "WebTransport", "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Headers", "Request"];
  const keep = document.currentScript?.src.includes("keepfetch") ? ["fetch", "Headers", "Request"] : [];
  for (const name of gone) {
    if (keep.includes(name)) continue;
    try {
      Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });
    } catch {}
  }
})();
