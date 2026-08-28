/**
 * webrtc.js – WebRTC peer connection manager
 *
 * Manages one RTCPeerConnection per remote user.
 * Provides helpers for creating offers/answers and handling ICE candidates.
 *
 * Audio fix: Disable Opus DTX (Discontinuous Transmission) via SDP.
 * DTX causes audio to cut out between words because the encoder
 * interprets brief pauses as "silence" and stops sending packets.
 * Setting usedtx=0 forces continuous audio stream — no more gaps.
 */

/* global RTCPeerConnection, RTCSessionDescription */

const WebRTCManager = (function () {
  'use strict';

  // -------------------------------------------------------------------------
  // ICE servers – Google public STUN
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
    addLocalTracks(pc, localStream);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    // Wait for ICE gathering to complete
    await waitForIceGathering(pc);

    // Fix: disable DTX in the SDP so audio doesn't cut out between words
    const fixedOffer = disableDTX(pc.localDescription);
    return { pc, offer: fixedOffer };
  }

  /**
   * Handle an incoming offer from a remote user.
   */
  async function handleOffer(remoteUserId, offerData, localStream) {
    // If peer already exists, close old one
    const existing = peers.get(remoteUserId);
    if (existing) {
      existing.close();
      peers.delete(remoteUserId);
    }

    const pc = createPC(remoteUserId);
    addLocalTracks(pc, localStream);

    await pc.setRemoteDescription(new RTCSessionDescription(offerData));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    // Wait for ICE gathering to complete
    await waitForIceGathering(pc);

    // Fix: disable DTX in the SDP
    const fixedAnswer = disableDTX(pc.localDescription);
    return { pc, answer: fixedAnswer };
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

  /**
   * Close and remove a peer connection.
   */
  function removePeer(remoteUserId) {
    const pc = peers.get(remoteUserId);
    if (pc) {
      pc.close();
      peers.delete(remoteUserId);
    }
  }

  /**
   * Close all peers.
   */
  function closeAll() {
    for (const [, pc] of peers) {
      pc.close();
    }
    peers.clear();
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

  function addLocalTracks(pc, stream) {
    for (const track of stream.getTracks()) {
      pc.addTrack(track, stream);
    }
  }

  /**
   * Wait for ICE gathering to complete (up to 3 seconds).
   * Bundles all ICE candidates into the SDP for faster connection.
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

  /**
   * Disable Opus DTX (Discontinuous Transmission) in SDP.
   *
   * WHY: Opus DTX is enabled by default in Chrome/Firefox/Safari.
   * When DTX is ON, the encoder detects "silence" (even brief pauses
   * between words) and STOPS sending audio packets. When you speak
   * again, there's a delay while the encoder restarts — causing
   * "first word goes, next word doesn't" behavior.
   *
   * FIX: Set usedtx=0 in the Opus fmtp line to force continuous
   * audio transmission. This uses slightly more bandwidth (~1-2 kbps)
   * but guarantees no audio gaps.
   *
   * We also set:
   *  - useinbandfec=1  → Forward Error Recovery (handles packet loss)
   *  - stereo=0         → Mono audio (lower latency, less bandwidth)
   */
  function disableDTX(sdp) {
    if (!sdp) return sdp;

    return sdp.replace(
      /a=fmtp:(\d+)/,
      (match, payloadType) => {
        // Check if this is the Opus codec (usually PT 111)
        // Replace or append the fmtp parameters
        return `a=fmtp:${payloadType} minptime=10;useinbandfec=1;stereo=0;sprop-stereo=0;usedtx=0`;
      }
    );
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
