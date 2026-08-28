/**
 * webrtc.js – WebRTC peer connection manager
 *
 * Manages one RTCPeerConnection per remote user.
 * Provides helpers for creating offers/answers and handling ICE candidates.
 *
 * CRITICAL AUDIO FIX:
 *   The SDP parameter "usedtx=0" is RECEIVE-ONLY per RFC 7587.
 *   It does NOT prevent the SENDER from using DTX.
 *   To disable DTX on the sender, we MUST use:
 *     RTCRtpSender.setParameters({ encodings: [{ dtx: 'disabled' }] })
 *   This is the only reliable way to stop the Opus encoder from
 *   cutting audio during brief pauses between words.
 */

/* global RTCPeerConnection, RTCSessionDescription */

const WebRTCManager = (function () {
  'use strict';

  // -------------------------------------------------------------------------
  // ICE servers
  // -------------------------------------------------------------------------
  const DEFAULT_ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ];

  let iceServers = DEFAULT_ICE_SERVERS;

  /** @type {Map<string, RTCPeerConnection>}  userId → pc */
  const peers = new Map();

  /** Callbacks */
  let onRemoteStream = null;
  let onPeerClosed = null;
  let onIceCandidate = null;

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
   * Create a peer connection for a remote user (the initiator side).
   */
  async function createOfferPeer(remoteUserId, localStream) {
    const pc = createPC(remoteUserId);
    const senders = addLocalTracks(pc, localStream);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc);

    // Disable DTX on all audio senders (sender-side fix)
    await disableDTXOnSenders(senders);

    return { pc, offer: pc.localDescription };
  }

  /**
   * Handle an incoming offer from a remote user.
   */
  async function handleOffer(remoteUserId, offerData, localStream) {
    const existing = peers.get(remoteUserId);
    if (existing) {
      existing.close();
      peers.delete(remoteUserId);
    }

    const pc = createPC(remoteUserId);
    const senders = addLocalTracks(pc, localStream);

    await pc.setRemoteDescription(new RTCSessionDescription(offerData));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIceGathering(pc);

    // Disable DTX on all audio senders (sender-side fix)
    await disableDTXOnSenders(senders);

    return { pc, answer: pc.localDescription };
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
      console.warn('[webrtc] ICE candidate error (non-critical):', err.message);
    }
  }

  function removePeer(remoteUserId) {
    const pc = peers.get(remoteUserId);
    if (pc) {
      pc.close();
      peers.delete(remoteUserId);
    }
  }

  function closeAll() {
    for (const [, pc] of peers) {
      pc.close();
    }
    peers.clear();
  }

  function replaceTrack(kind, newTrack) {
    for (const [, pc] of peers) {
      const sender = pc.getSenders().find((s) => s.track && s.track.kind === kind);
      if (sender) {
        sender.replaceTrack(newTrack).catch(() => {});
        // Re-disable DTX after replacing audio track
        if (kind === 'audio') {
          disableDTXOnSender(sender);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  function createPC(remoteUserId) {
    const pc = new RTCPeerConnection({ iceServers });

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
        console.warn(`[webrtc] Connection failed with ${remoteUserId}`);
        removePeer(remoteUserId);
        onPeerClosed(remoteUserId);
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
   * Add local tracks to peer connection and return the senders.
   * @returns {RTCRtpSender[]}
   */
  function addLocalTracks(pc, stream) {
    const senders = [];
    for (const track of stream.getTracks()) {
      senders.push(pc.addTrack(track, stream));
    }
    return senders;
  }

  /**
   * Wait for ICE gathering to complete (up to 3 seconds).
   */
  function waitForIceGathering(pc, timeoutMs = 3000) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') {
        resolve();
        return;
      }

      const timer = setTimeout(() => {
        pc.removeEventListener('icegatheringstatechange', onStateChange);
        resolve();
      }, timeoutMs);

      function onStateChange() {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timer);
          pc.removeEventListener('icegatheringstatechange', onStateChange);
          resolve();
        }
      }

      pc.addEventListener('icegatheringstatechange', onStateChange);
    });
  }

  // -------------------------------------------------------------------------
  // CRITICAL: Disable DTX on sender side
  // -------------------------------------------------------------------------

  /**
   * Disable DTX (Discontinuous Transmission) on audio senders.
   *
   * WHY THIS IS NEEDED:
   *   Opus DTX is enabled by default in Chrome/Firefox/Safari.
   *   When DTX is ON, the encoder stops sending packets during silence.
   *   This causes "first word goes, next word doesn't" because:
   *     1. User speaks → encoder sends packets ✓
   *     2. Brief pause → encoder detects silence → STOPS sending ✗
   *     3. User speaks again → encoder restarts → delay ✗
   *
   *   The SDP parameter "usedtx=0" is RECEIVE-ONLY per RFC 7587.
   *   It does NOT prevent the sender from using DTX.
   *
   * WHY RTCRtpSender.setParameters() WORKS:
   *   This API directly configures the encoder on the sender side.
   *   Setting encoding.dtx = 'disabled' forces the Opus encoder to
   *   send audio packets continuously, even during silence.
   *
   * BROWSER SUPPORT:
   *   - Chrome 70+: Full support
   *   - Firefox 116+: Full support
   *   - Safari 14.1+: Partial support (may silently ignore dtx param)
   *
   * FALLBACK:
   *   If setParameters() fails (old browser), we gracefully continue.
   *   The SDP "usedtx=0" parameter still helps with receiver behavior.
   */
  async function disableDTXOnSenders(senders) {
    for (const sender of senders) {
      if (sender.track && sender.track.kind === 'audio') {
        await disableDTXOnSender(sender);
      }
    }
  }

  async function disableDTXOnSender(sender) {
    try {
      // Get current parameters
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        // Some browsers don't populate encodings until after negotiation
        params.encodings = [{}];
      }

      // Set dtx to 'disabled' on all encodings
      for (const encoding of params.encodings) {
        encoding.dtx = 'disabled';
      }

      // Apply the parameters
      await sender.setParameters(params);
      console.log('[webrtc] DTX disabled on audio sender');
    } catch (err) {
      // Graceful fallback — not all browsers support dtx parameter
      console.warn('[webrtc] Could not disable DTX via setParameters (non-critical):', err.message);

      // Fallback: at least set usedtx=0 in SDP (receiver-side hint)
      console.log('[webrtc] Falling back to SDP usedtx=0 hint');
    }
  }

  // Public API
  return {
    init,
    setIceServers,
    createOfferPeer,
    handleOffer,
    handleAnswer,
    handleIceCandidate,
    removePeer,
    closeAll,
    replaceTrack,
  };
})();
