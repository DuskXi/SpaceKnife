// 在 srcdoc 子框架里跑：这里的全局对象是全新的一套
try {
  const pc = (globalThis.__pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${document.currentScript.src.split("?")[1]}` }] }));
  pc.onicecandidate = (e) => e.candidate && parent.postMessage({ rtc: e.candidate.protocol }, "*");
  pc.createDataChannel("x");
  pc.createOffer().then((o) => pc.setLocalDescription(o));
} catch {}
