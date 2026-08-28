/**
 * room.js – Room page logic
 *
 * Connects to the WebSocket signaling server, manages local media,
 * coordinates WebRTC peer connections, and renders the video grid.
 *
 * Includes debug panel (?debug=1) for WebRTC audio diagnostics.
 */

(function () {
  'use strict';

  // -------------------------------------------------------------------------
  // DOM elements
  // -------------------------------------------------------------------------
  const videoGrid = document.getElementById('videoGrid');
  const loadingOverlay = document.getElementById('loadingOverlay');
  const errorToast = document.getElementById('errorToast');
  const roomLabel = document.getElementById('roomLabel');
  const userCount = document.getElementById('userCount');
  const copyLinkBtn = document.getElementById('copyLinkBtn');
  const toggleMicBtn = document.getElementById('toggleMic');
  const toggleCamBtn = document.getElementById('toggleCam');
  const leaveBtn = document.getElementById('leaveBtn');

  const micOnIcon = document.getElementById('micOn');
  const micOffIcon = document.getElementById('micOff');
  const camOnIcon = document.getElementById('camOn');
  const camOffIcon = document.getElementById('camOff');

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------
  const pathParts = window.location.pathname.split('/');
  const roomParam = pathParts[pathParts.length - 1];
  const urlParams = new URLSearchParams(window.location.search);
  const userId = urlParams.get('user') || Math.random().toString(36).substring(2, 10);
  const DEBUG_MODE = urlParams.get('debug') === '1';

  /** @type {WebSocket|null} */
  let ws = null;
  let roomId = null;
  let localStream = null;
  let micEnabled = true;
  let camEnabled = true;

  /** @type {Map<string, HTMLVideoElement>} userId → <video> */
  const remoteVideos = new Map();

  // -------------------------------------------------------------------------
  // Debug Panel
  // -------------------------------------------------------------------------
  if (DEBUG_MODE) {
    createDebugPanel();
    console.log('[room] Debug mode enabled — panel visible on screen');
  }

  function createDebugPanel() {
    const panel = document.createElement('div');
    panel.id = 'debugPanel';
    panel.innerHTML = `
      <div style="font-weight:bold;margin-bottom:6px;font-size:13px;">🔍 WEBRTC AUDIO DEBUG</div>
      <div id="debugContent">Initializing...</div>
    `;
    document.body.appendChild(panel);

    // Add styles
    const style = document.createElement('style');
    style.textContent = `
      #debugPanel {
        position: fixed;
        top: 60px;
        left: 10px;
        width: 340px;
        max-height: 80vh;
        overflow-y: auto;
        background: rgba(0,0,0,0.88);
        color: #0f0;
        font-family: 'Courier New', monospace;
        font-size: 11px;
        padding: 10px;
        border-radius: 8px;
        z-index: 9999;
        line-height: 1.5;
        border: 1px solid #333;
      }
      #debugPanel .warn { color: #ff0; }
      #debugPanel .err  { color: #f44; }
      #debugPanel .ok   { color: #0f0; }
      #debugPanel .label { color: #888; }
      #debugPanel .section { color: #4af; font-weight: bold; margin-top: 6px; border-top: 1px solid #333; padding-top: 4px; }
    `;
    document.head.appendChild(style);
  }

  function updateDebugPanel(data) {
    if (!DEBUG_MODE) return;
    const el = document.getElementById('debugContent');
    if (!el) return;

    const lossPercent = data.packetsReceived > 0
      ? ((data.packetsLost / (data.packetsReceived + data.packetsLost)) * 100).toFixed(2)
      : '0';

    const isPacketLoss = data.packetsLostDelta > 0;
    const isDiscarded = data.packetsDiscardedDelta > 0;
    const isConcealed = data.concealedSamplesDelta > 1000;
    const isConcealEvent = data.concealmentEventsDelta > 0;

    el.innerHTML = `
      <div class="section">📡 Connection</div>
      <div>Codec: <b>${data.codec || 'unknown'}</b></div>
      <div>ICE: <span class="${data.iceState === 'connected' ? 'ok' : 'warn'}">${data.iceState}</span></div>
      <div>Conn: <span class="${data.connState === 'connected' ? 'ok' : 'warn'}">${data.connState}</span></div>

      <div class="section">📥 Inbound Audio (per second)</div>
      <div>Packets received: <b>${data.packetsReceived}</b></div>
      <div>Packets lost: <b class="${isPacketLoss ? 'err' : 'ok'}">${data.packetsLost} (Δ${data.packetsLostDelta})</b></div>
      <div>Loss %: <b class="${parseFloat(lossPercent) > 1 ? 'err' : 'ok'}">${lossPercent}%</b></div>
      <div>Jitter: <b>${data.jitter} ms</b></div>
      <div>Packets discarded: <b class="${isDiscarded ? 'err' : 'ok'}">${data.packetsDiscarded} (Δ${data.packetsDiscardedDelta})</b></div>
      <div>Concealed samples: <b class="${isConcealed ? 'err' : 'ok'}">${data.concealedSamples} (Δ${data.concealedSamplesDelta})</b></div>
      <div>Concealment events: <b class="${isConcealEvent ? 'err' : 'ok'}">${data.concealmentEvents} (Δ${data.concealmentEventsDelta})</b></div>
      <div>Silent concealed: <b>${data.silentConcealedSamples}</b></div>
      <div>Jitter buf delay: <b>${data.jitterBufferDelay}</b></div>
      <div>Jitter buf target: <b>${data.jitterBufferTargetDelay}</b></div>
      <div>Jitter buf min: <b>${data.jitterBufferMinimumDelay}</b></div>

      <div class="section">📤 Outbound Audio</div>
      <div>Packets sent: <b>${data.packetsSent}</b> (Δ${data.packetsSentDelta})</div>
      <div>Bytes sent: <b>${(data.bytesSent / 1024).toFixed(1)} KB</b></div>

      <div class="section">🌐 Network</div>
      <div>RTT: <b>${data.currentRoundTripTime} ms</b></div>
      <div>Avail. incoming: <b>${data.availableIncomingBitrate} kbps</b></div>
      <div>Avail. outgoing: <b>${data.availableOutgoingBitrate} kbps</b></div>
    `;
  }

  // -------------------------------------------------------------------------
  // Initialise
  // -------------------------------------------------------------------------
  (async function boot() {
    if (!window.RTCPeerConnection) {
      showError('مرورگر شما از WebRTC پشتیبانی نمی‌کند.');
      return;
    }

    // Log browser info for debugging
    console.log('[room] Browser:', navigator.userAgent);
    console.log('[room] Debug mode:', DEBUG_MODE);

    try {
      localStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
    } catch (err) {
      console.warn('[room] Could not get video+audio:', err.message);
      try {
        localStream = await navigator.mediaDevices.getUserMedia({
          video: false,
          audio: true,
        });
        camEnabled = false;
        updateCamIcon();
      } catch (err2) {
        console.warn('[room] Could not get audio either:', err2.message);
        showError('دسترسی به میکروفون و دوربین امکان‌پذیر نیست.');
        return;
      }
    }

    // Log local stream info
    console.log('[room] Local stream tracks:');
    localStream.getTracks().forEach(t => {
      console.log(`  - ${t.kind}: id=${t.id}, enabled=${t.enabled}, readyState=${t.readyState}`);
      console.log(`    settings:`, t.getSettings());
    });

    addLocalVideoTile();
    connectWebSocket();
  })();

  // -------------------------------------------------------------------------
  // WebSocket
  // -------------------------------------------------------------------------
  function connectWebSocket() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${proto}://${location.host}`;

    ws = new WebSocket(url);

    ws.onopen = () => {
      log('WebSocket connected');
      if (roomParam === 'new') {
        send({ type: 'create-room', userId });
      } else {
        roomId = roomParam;
        send({ type: 'join-room', roomId, userId });
      }
    };

    ws.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      handleSignalingMessage(msg);
    };

    ws.onclose = () => {
      log('WebSocket closed');
      showError('اتصال سرور قطع شد. در حال تلاش برای اتصال مجدد...');
      setTimeout(connectWebSocket, 3000);
    };

    ws.onerror = (err) => {
      console.error('[ws] error', err);
    };
  }

  function send(data) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
    }
  }

  // -------------------------------------------------------------------------
  // Signaling message handler
  // -------------------------------------------------------------------------
  function handleSignalingMessage(msg) {
    switch (msg.type) {
      case 'room-created':
      case 'room-joined':
        roomId = msg.roomId;
        roomLabel.textContent = `اتاق: ${roomId}`;
        updateUserCount(msg.users);
        hideLoading();
        WebRTCManager.init({
          onRemoteStream: onRemoteStream,
          onPeerClosed: onPeerClosed,
          onIceCandidate: (targetUserId, candidate) => {
            send({ type: 'ice-candidate', target: targetUserId, data: candidate });
          },
          onStatsUpdate: (remoteUserId, stats) => {
            updateDebugPanel(stats);
          },
        });
        initiatePeersForUsers(msg.users);
        break;

      case 'user-joined':
        updateUserCount(null);
        break;

      case 'user-left':
        removeRemoteVideoTile(msg.userId);
        WebRTCManager.removePeer(msg.userId);
        break;

      case 'offer':
        handleOfferMessage(msg);
        break;

      case 'answer':
        WebRTCManager.handleAnswer(msg.from, msg.data);
        break;

      case 'ice-candidate':
        WebRTCManager.handleIceCandidate(msg.from, msg.data);
        break;

      case 'error':
        showError(msg.message);
        break;

      default:
        break;
    }
  }

  // -------------------------------------------------------------------------
  // WebRTC peer management
  // -------------------------------------------------------------------------

  function initiatePeersForUsers(users) {
    for (const uid of users) {
      if (uid === userId) continue;
      createOfferToPeer(uid);
    }
  }

  async function createOfferToPeer(remoteUserId) {
    try {
      const { offer } = await WebRTCManager.createOfferPeer(remoteUserId, localStream);
      send({ type: 'offer', target: remoteUserId, data: offer });
    } catch (err) {
      console.error('[room] createOffer error:', err);
    }
  }

  async function handleOfferMessage(msg) {
    try {
      const { answer } = await WebRTCManager.handleOffer(msg.from, msg.data, localStream);
      send({ type: 'answer', target: msg.from, data: answer });
    } catch (err) {
      console.error('[room] handleOffer error:', err);
    }
  }

  // -------------------------------------------------------------------------
  // Remote stream callbacks
  // -------------------------------------------------------------------------
  function onRemoteStream(remoteUserId, stream) {
    console.log(`[room] onRemoteStream from ${remoteUserId}:`);
    stream.getTracks().forEach(t => {
      console.log(`  - ${t.kind}: id=${t.id}, enabled=${t.enabled}, readyState=${t.readyState}`);
    });
    addRemoteVideoTile(remoteUserId, stream);
  }

  function onPeerClosed(remoteUserId) {
    removeRemoteVideoTile(remoteUserId);
  }

  // -------------------------------------------------------------------------
  // Video tiles
  // -------------------------------------------------------------------------
  function addLocalVideoTile() {
    const tile = document.createElement('div');
    tile.className = 'video-tile local';
    tile.id = 'tile-local';

    const video = document.createElement('video');
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    video.srcObject = localStream;

    const label = document.createElement('div');
    label.className = 'tile-label';
    label.textContent = 'شما';

    tile.appendChild(video);
    tile.appendChild(label);
    videoGrid.appendChild(tile);
  }

  function addRemoteVideoTile(remoteUserId, stream) {
    if (remoteVideos.has(remoteUserId)) return;

    const tile = document.createElement('div');
    tile.className = 'video-tile';
    tile.id = `tile-${remoteUserId}`;

    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.srcObject = stream;

    // CRITICAL: Force play immediately — some browsers block autoplay
    // for unmuted elements. Retry until successful.
    const forcePlay = () => {
      if (video.paused) {
        video.play().catch(() => {
          // Retry after 500ms if autoplay is blocked
          setTimeout(forcePlay, 500);
        });
      }
    };
    forcePlay();

    // Monitor audio track — detect when it becomes live and unmuted
    const audioTracks = stream.getAudioTracks();
    console.log(`[room] Remote ${remoteUserId} audio tracks: ${audioTracks.length}`);
    audioTracks.forEach(t => {
      console.log(`  audio track: enabled=${t.enabled}, readyState=${t.readyState}, muted=${t.muted}`);

      // When audio track unmutes, force play and log timing
      t.addEventListener('unmute', () => {
        console.log(`[room] ✅ Audio track UNMUTED for ${remoteUserId} — forcing play`);
        forcePlay();
      });

      t.addEventListener('mute', () => {
        console.warn(`[room] ⚠️ Audio track MUTED for ${remoteUserId}!`);
      });

      t.addEventListener('ended', () => {
        console.error(`[room] ❌ Audio track ENDED for ${remoteUserId}!`);
      });

      // If track is already unmuted, play immediately
      if (!t.muted && t.readyState === 'live') {
        console.log(`[room] Audio track already live for ${remoteUserId} — playing`);
        forcePlay();
      }
    });

    const label = document.createElement('div');
    label.className = 'tile-label';
    label.textContent = `کاربر ${remoteUserId.substring(0, 6)}`;

    tile.appendChild(video);
    tile.appendChild(label);
    videoGrid.appendChild(tile);

    remoteVideos.set(remoteUserId, video);

    // Periodic audio track monitoring
    const audioMonitor = setInterval(() => {
      const tracks = stream.getAudioTracks();
      if (tracks.length === 0) return;
      const t = tracks[0];
      if (t.muted || t.readyState !== 'live') {
        console.warn(`[room] ⚠️ Audio monitor: muted=${t.muted}, readyState=${t.readyState}, enabled=${t.enabled}`);
      }
      // Also check if video element is paused and try to resume
      if (video.paused) {
        console.warn(`[room] ⚠️ Video element paused — forcing play`);
        forcePlay();
      }
    }, 2000);
    video._audioMonitorInterval = audioMonitor;

    // Log video element state after a delay
    setTimeout(() => {
      console.log(`[room] Video element for ${remoteUserId}:`, {
        muted: video.muted,
        paused: video.paused,
        readyState: video.readyState,
        currentTime: video.currentTime,
        audioTracks: video.srcObject?.getAudioTracks().length,
      });
    }, 2000);
  }

  function removeRemoteVideoTile(remoteUserId) {
    const video = remoteVideos.get(remoteUserId);
    if (video) {
      // Stop audio monitor
      if (video._audioMonitorInterval) {
        clearInterval(video._audioMonitorInterval);
      }
      const tile = video.closest('.video-tile');
      if (tile) tile.remove();
      remoteVideos.delete(remoteUserId);
    }
  }

  // -------------------------------------------------------------------------
  // Controls
  // -------------------------------------------------------------------------

  toggleMicBtn.addEventListener('click', () => {
    micEnabled = !micEnabled;
    localStream.getAudioTracks().forEach((t) => (t.enabled = micEnabled));
    updateMicIcon();
    console.log(`[room] Mic ${micEnabled ? 'ON' : 'OFF'}`);
  });

  toggleCamBtn.addEventListener('click', async () => {
    camEnabled = !camEnabled;
    localStream.getVideoTracks().forEach((t) => (t.enabled = camEnabled));
    updateCamIcon();
    console.log(`[room] Cam ${camEnabled ? 'ON' : 'OFF'}`);
  });

  leaveBtn.addEventListener('click', () => {
    send({ type: 'leave-room' });
    cleanup();
    window.location.href = '/';
  });

  copyLinkBtn.addEventListener('click', () => {
    const url = `${location.origin}/room/${roomId}`;
    navigator.clipboard.writeText(url).then(() => {
      showToast('لینک کپی شد ✓');
    }).catch(() => {
      showToast('خطا در کپی لینک');
    });
  });

  function updateMicIcon() {
    micOnIcon.classList.toggle('hidden', !micEnabled);
    micOffIcon.classList.toggle('hidden', micEnabled);
    toggleMicBtn.classList.toggle('muted', !micEnabled);
  }

  function updateCamIcon() {
    camOnIcon.classList.toggle('hidden', !camEnabled);
    camOffIcon.classList.toggle('hidden', camEnabled);
    toggleCamBtn.classList.toggle('muted', !camEnabled);
  }

  // -------------------------------------------------------------------------
  // User count
  // -------------------------------------------------------------------------
  let currentCount = 1;
  function updateUserCount(users) {
    if (users) {
      currentCount = users.length;
    } else {
      currentCount += 1;
    }
    userCount.textContent = toPersianNumber(currentCount) + ' نفر';
  }

  function toPersianNumber(n) {
    const persianDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
    return String(n).replace(/\d/g, (d) => persianDigits[d]);
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------
  function hideLoading() {
    loadingOverlay.classList.add('hidden');
  }

  function showError(msg) {
    errorToast.textContent = msg;
    errorToast.classList.remove('hidden');
    setTimeout(() => errorToast.classList.add('hidden'), 6000);
  }

  function showToast(msg) {
    errorToast.textContent = msg;
    errorToast.style.background = 'var(--success)';
    errorToast.classList.remove('hidden');
    setTimeout(() => {
      errorToast.classList.add('hidden');
      errorToast.style.background = '';
    }, 3000);
  }

  function cleanup() {
    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
    }
    WebRTCManager.closeAll();
    if (ws) ws.close();
  }

  function log(msg) {
    console.log(`[room] ${msg}`);
  }

  window.addEventListener('beforeunload', () => {
    send({ type: 'leave-room' });
    cleanup();
  });
})();
