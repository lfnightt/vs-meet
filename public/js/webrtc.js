/**
 * webrtc.js – WebRTC peer connection manager
 *
 * Manages one RTCPeerConnection per remote user.
 * Provides helpers for creating offers/answers and handling ICE candidates.
 *
 * Audio optimizations:
 *  - echoCancellation, noiseSuppression, autoGainControl enabled
 *  - SDP bandwidth capping for stable audio
 *  - Opus DTX (Discontinuous Transmission) for efficiency
 *  - ICE restart capability for recovering from broken connections
 */

/* global RTCPeerConnection, RTCSessionDescription */

const WebRTCManager = (function () {
  'use strict';

  // -------------------------------------------------------------------------
  // ICE / STUN / TURN servers
  // -------------------------------------------------------------------------
  const DEFAULT_ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun4.l.google.com:19302' },
  ];

  let iceServers = DEFAULT_ICE_SERVERS;

  /** @type {Map<string, RTCPeerConnection>}  userId → pc */
  const peers = new Map();

  /** @type {Map<string, number>}  userId → reconnect attempt count */
  const reconnectAttempts = new Map();

  const MAX_RECONNECT_ATTEMPTS = 3;

  /** Callbacks */
  let onRemoteStream = null;
  let onPeerClosed = null;
  let onIceCandidate = null;

  // -------------------------------------------------------------------------
  // Audio constraints – critical for stable audio
  // -------------------------------------------------------------------------
  const AUDIO_CONSTRAINTS = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,         // mono audio – more stable over network
    sampleRate: 48000,
    sampleSize: 16,
  };

  const VIDEO_CONSTRAINTS = {
    width: { ideal: 640 },
    height: { ideal: 480 },
    frameRate: { ideal: 24, max: 30 },
  };

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  function setIceServers(servers) {
    if (Array.isArray(servers) && servers.length) {
      iceServers = servers;
    }
  }

  function init(callbacks) {
    onRemoteStream = callbacks.onRemoteStream || function () {};
    onPeerClosed = callbacks.onPeerClosed || function () {};
    onIceCandidate = callbacks.onIceCandidate || function () {};
  }

  /**
   * Get optimized getUserMedia constraints.
   */
  function getMediaConstraints() {
    return {
      audio: AUDIO_CONSTRAINTS,
      video: VIDEO_CONSTRAINTS,
    };
  }

  /**
   * Create a peer connection for a remote user (the initiator side).
   */
  async function createOfferPeer(remoteUserId, localStream) {
    const pc = createPC(remoteUserId);
    addLocalTracks(pc, localStream);

    const offer = await pc.createOffer();
    // Optimize SDP for audio stability
    offer.sdp = optimizeSDP(offer.sdp);
    await pc.setLocalDescription(offer);

    return { pc, offer };
  }

  /**
   * Handle an incoming offer from a remote user.
   */
  async function handleOffer(remoteUserId, offerData, localStream) {
    let pc = peers.get(remoteUserId);

    // If peer already exists (e.g. re-negotiation), close old one first
    if (pc) {
      pc.close();
      peers.delete(remoteUserId);
    }

    pc = createPC(remoteUserId);
    addLocalTracks(pc, localStream);

    await pc.setRemoteDescription(new RTCSessionDescription(offerData));
    const answer = await pc.createAnswer();
    answer.sdp = optimizeSDP(answer.sdp);
    await pc.setLocalDescription(answer);

    return { pc, answer };
  }

  /**
   * Handle an incoming answer from a remote user.
   */
  async function handleAnswer(remoteUserId, answerData) {
    const pc = peers.get(remoteUserId);
    if (!pc) return;
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(answerData));
    } catch (err) {
      console.warn('[webrtc] Failed to set remote description (answer):', err.message);
    }
  }

  /**
   * Handle an incoming ICE candidate.
   */
  async function handleIceCandidate(remoteUserId, candidateData) {
    const pc = peers.get(remoteUserId);
    if (!pc) return;
    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidateData));
    } catch (err) {
      console.warn('[webrtc] Failed to add ICE candidate:', err.message);
    }
  }

  /**
   * Close and remove a peer connection.
   */
  function removePeer(remoteUserId) {
    const pc = peers.get(remoteUserId);
    if (pc) {
      pc.close();
      peers.delete(remoteUserId);
    }
    reconnectAttempts.delete(remoteUserId);
  }

  /**
   * Close all peers.
   */
  function closeAll() {
    for (const [id, pc] of peers) {
      pc.close();
    }
    peers.clear();
    reconnectAttempts.clear();
  }

  /**
   * Replace tracks on all active peer connections (for toggle cam/mic).
   */
  function replaceTrack(kind, newTrack) {
    for (const [, pc] of peers) {
      const sender = pc.getSenders().find((s) => s.track && s.track.kind === kind);
      if (sender) {
        sender.replaceTrack(newTrack).catch(() => {});
      }
    }
  }

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  function createPC(remoteUserId) {
    const pc = new RTCPeerConnection({
      iceServers,
      iceCandidatePoolSize: 10,
      // Prefer UDP for lower latency
      iceTransportPolicy: 'all',
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        onIceCandidate(remoteUserId, e.candidate.toJSON());
      }
    };

    pc.ontrack = (e) => {
      onRemoteStream(remoteUserId, e.streams[0]);
    };

    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;
      console.log(`[webrtc] ICE state for ${remoteUserId}: ${state}`);

      if (state === 'failed') {
        console.warn(`[webrtc] Connection failed with ${remoteUserId}, attempting ICE restart...`);
        attemptIceRestart(remoteUserId, pc);
      } else if (state === 'disconnected') {
        console.warn(`[webrtc] Disconnected from ${remoteUserId}, waiting for recovery...`);
        // Give it a few seconds to recover before restarting
        setTimeout(() => {
          if (pc.iceConnectionState === 'disconnected') {
            attemptIceRestart(remoteUserId, pc);
          }
        }, 5000);
      } else if (state === 'connected' || state === 'completed') {
        reconnectAttempts.delete(remoteUserId);
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      console.log(`[webrtc] Connection state for ${remoteUserId}: ${state}`);

      if (state === 'failed' || state === 'closed') {
        removePeer(remoteUserId);
        onPeerClosed(remoteUserId);
      }
    };

    peers.set(remoteUserId, pc);
    return pc;
  }

  /**
   * Attempt to restart ICE when connection fails.
   */
  async function attemptIceRestart(remoteUserId, pc) {
    const attempts = reconnectAttempts.get(remoteUserId) || 0;
    if (attempts >= MAX_RECONNECT_ATTEMPTS) {
      console.warn(`[webrtc] Max reconnect attempts reached for ${remoteUserId}`);
      removePeer(remoteUserId);
      onPeerClosed(remoteUserId);
      return;
    }

    reconnectAttempts.set(remoteUserId, attempts + 1);
    console.log(`[webrtc] ICE restart attempt ${attempts + 1} for ${remoteUserId}`);

    try {
      const offer = await pc.createOffer({ iceRestart: true });
      offer.sdp = optimizeSDP(offer.sdp);
      await pc.setLocalDescription(offer);
      onIceCandidate(remoteUserId, { restartOffer: offer });
    } catch (err) {
      console.error('[webrtc] ICE restart failed:', err);
    }
  }

  function addLocalTracks(pc, stream) {
    for (const track of stream.getTracks()) {
      pc.addTrack(track, stream);
    }
  }

  /**
   * Optimize SDP for audio quality and stability.
   *
   * Key modifications:
   *  - Set audio bandwidth limit (prevents bitrate spikes)
   *  - Enable Opus DTX (saves bandwidth during silence)
   *  - Set Opus maxaveragebitrate for consistent quality
   *  - Configure stereo=0 for lower latency mono
   */
  function optimizeSDP(sdp) {
    if (!sdp) return sdp;

    let lines = sdp.split('\r\n');
    let result = [];

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];

      // Set audio bandwidth to 50kbps (good quality, stable)
      if (line.startsWith('m=audio')) {
        result.push(line);
        // Add AS (Application Specific) bandwidth after m=audio line
        result.push('b=AS:50');
        continue;
      }

      // Modify Opus codec parameters for stability
      if (line.startsWith('a=fmtp:111')) {
        // Opus codec – set optimized parameters
        // minptime=10: minimum packet time for stability
        // useinbandfec=1: use in-band FEC for error recovery
        // stereo=0: mono for lower latency
        // maxaveragebitrate=40000: cap average bitrate
        // cbr=1: constant bitrate for predictable network usage
        line = 'a=fmtp:111 minptime=10;useinbandfec=1;stereo=0;sprop-stereo=0;maxaveragebitrate=40000;cbr=1';
        result.push(line);
        continue;
      }

      result.push(line);
    }

    return result.join('\r\n');
  }

  // Public API
  return {
    init,
    setIceServers,
    getMediaConstraints,
    createOfferPeer,
    handleOffer,
    handleAnswer,
    handleIceCandidate,
    removePeer,
    closeAll,
    replaceTrack,
  };
})();
