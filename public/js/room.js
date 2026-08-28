/**
 * room.js – Room page logic
 *
 * Connects to the WebSocket signaling server, manages local media,
 * coordinates WebRTC peer connections, and renders the video grid.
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
  const roomParam = pathParts[pathParts.length - 1]; // "new" or "<id>"
  const params = new URLSearchParams(window.location.search);
  const userId = params.get('user') || Math.random().toString(36).substring(2, 10);

  /** @type {WebSocket|null} */
  let ws = null;
  let roomId = null;
  let localStream = null;
  let micEnabled = true;
  let camEnabled = true;

  /** @type {Map<string, HTMLVideoElement>} userId → <video> */
  const remoteVideos = new Map();

  // -------------------------------------------------------------------------
  // Initialise
  // -------------------------------------------------------------------------
  (async function boot() {
    // 1. Check WebRTC support
    if (!window.RTCPeerConnection) {
      showError('مرورگر شما از WebRTC پشتیبانی نمی‌کند.');
      return;
    }

    // 2. Get local media with optimized constraints
    const constraints = WebRTCManager.getMediaConstraints();
    try {
      localStream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      console.warn('[room] getUserMedia error (video+audio):', err);
      // Allow joining without camera – keep audio-only
      try {
        localStream = await navigator.mediaDevices.getUserMedia({ video: false, audio: constraints.audio });
        camEnabled = false;
        updateCamIcon();
      } catch (err2) {
        console.warn('[room] getUserMedia error (audio only):', err2);
        // Last resort: try with minimal constraints
        try {
          localStream = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
          camEnabled = false;
          updateCamIcon();
        } catch (err3) {
          showError('دسترسی به میکروفون و دوربین امکان‌پذیر نیست.');
          return;
        }
      }
    }

    // 3. Apply audio constraints to ensure processing is active
    applyAudioProcessing();

    // 3. Add local video tile
    addLocalVideoTile();

    // 4. Connect WebSocket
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
        // Init WebRTC manager
        WebRTCManager.init({
          onRemoteStream: onRemoteStream,
          onPeerClosed: onPeerClosed,
          onIceCandidate: (targetUserId, candidate) => {
            send({ type: 'ice-candidate', target: targetUserId, data: candidate });
          },
        });
        // Create offers to all existing users (room-joined gives us the list)
        initiatePeersForUsers(msg.users);
        break;

      case 'user-joined':
        updateUserCount(null); // will be updated on next full sync
        // Don't create an offer here — the new user (who just joined) will create
        // offers to all existing users including us.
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
        // Could be a regular ICE candidate or an ICE restart offer
        if (msg.data && msg.data.restartOffer) {
          // This is an ICE restart request from a peer
          handleIceRestartOffer(msg.from, msg.data.restartOffer);
        } else {
          WebRTCManager.handleIceCandidate(msg.from, msg.data);
        }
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

  /** Create offers to all currently-known users (we are the new joiner). */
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

  /**
   * Handle an ICE restart offer from a peer whose connection failed.
   */
  async function handleIceRestartOffer(fromUserId, restartOffer) {
    try {
      log(`Handling ICE restart from ${fromUserId}`);
      const { answer } = await WebRTCManager.handleOffer(fromUserId, restartOffer, localStream);
      send({ type: 'answer', target: fromUserId, data: answer });
    } catch (err) {
      console.error('[room] ICE restart offer error:', err);
    }
  }

  // -------------------------------------------------------------------------
  // Audio processing – ensure audio tracks have processing enabled
  // -------------------------------------------------------------------------
  function applyAudioProcessing() {
    if (!localStream) return;
    const audioTracks = localStream.getAudioTracks();
    for (const track of audioTracks) {
      // Apply constraints to existing track
      const caps = track.getCapabilities ? track.getCapabilities() : {};

      // Try to apply enhanced constraints via applyConstraints
      if (track.applyConstraints) {
        track.applyConstraints({
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        }).catch(() => {
          // Some browsers don't support all constraints – that's OK
        });
      }

      log(`Audio track: ${track.label}, enabled=${track.enabled}`);
    }

    // Optional: monitor audio levels to detect silence issues
    startAudioMonitor();
  }

  /**
   * Monitor audio levels – logs warnings if no audio is detected.
   * Helps debug the "first word goes, rest doesn't" issue.
   */
  let audioMonitorInterval = null;
  function startAudioMonitor() {
    if (audioMonitorInterval) return;

    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioCtx.createMediaStreamSource(localStream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);

    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    let silenceCount = 0;

    audioMonitorInterval = setInterval(() => {
      analyser.getByteFrequencyData(dataArray);
      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
      const average = sum / dataArray.length;

      if (average < 5) {
        silenceCount++;
        if (silenceCount > 20) { // ~4 seconds of silence
          console.warn('[room] Audio monitor: prolonged silence detected. Mic may be muted or not working.');
          silenceCount = 0;
        }
      } else {
        silenceCount = 0;
      }
    }, 200);
  }

  function stopAudioMonitor() {
    if (audioMonitorInterval) {
      clearInterval(audioMonitorInterval);
      audioMonitorInterval = null;
    }
  }

  // -------------------------------------------------------------------------
  // Remote stream callbacks
  // -------------------------------------------------------------------------
  function onRemoteStream(remoteUserId, stream) {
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
    video.muted = true;       // avoid feedback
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
    // Avoid duplicates
    if (remoteVideos.has(remoteUserId)) return;

    const tile = document.createElement('div');
    tile.className = 'video-tile';
    tile.id = `tile-${remoteUserId}`;

    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.srcObject = stream;

    const label = document.createElement('div');
    label.className = 'tile-label';
    label.textContent = `کاربر ${remoteUserId.substring(0, 6)}`;

    tile.appendChild(video);
    tile.appendChild(label);
    videoGrid.appendChild(tile);

    remoteVideos.set(remoteUserId, video);
  }

  function removeRemoteVideoTile(remoteUserId) {
    const video = remoteVideos.get(remoteUserId);
    if (video) {
      const tile = video.closest('.video-tile');
      if (tile) tile.remove();
      remoteVideos.delete(remoteUserId);
    }
  }

  // -------------------------------------------------------------------------
  // Controls
  // -------------------------------------------------------------------------

  // Toggle microphone
  toggleMicBtn.addEventListener('click', () => {
    micEnabled = !micEnabled;
    localStream.getAudioTracks().forEach((t) => (t.enabled = micEnabled));
    updateMicIcon();
  });

  // Toggle camera
  toggleCamBtn.addEventListener('click', async () => {
    camEnabled = !camEnabled;
    localStream.getVideoTracks().forEach((t) => (t.enabled = camEnabled));
    updateCamIcon();
  });

  // Leave room
  leaveBtn.addEventListener('click', () => {
    send({ type: 'leave-room' });
    cleanup();
    window.location.href = '/';
  });

  // Copy link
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
      currentCount += 1; // approximate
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
    stopAudioMonitor();
    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
    }
    WebRTCManager.closeAll();
    if (ws) ws.close();
  }

  function log(msg) {
    console.log(`[room] ${msg}`);
  }

  // Handle page unload
  window.addEventListener('beforeunload', () => {
    send({ type: 'leave-room' });
    cleanup();
  });
})();
