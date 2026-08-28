/**
 * webrtc.js – WebRTC peer connection manager
 *
 * Manages one RTCPeerConnection per remote user.
 * Provides helpers for creating offers/answers and handling ICE candidates.
 *
 * Design principle: let the browser handle audio/video encoding.
 * Overriding SDP or adding AudioContext processing causes artifacts.
 */

/* global RTCPeerConnection, RTCSessionDescription */

const WebRTCManager = (function () {
  'use strict';

  // -------------------------------------------------------------------------
  // ICE servers – Google public STUN (free, reliable)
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

    // Wait for ICE gathering to complete so we send a complete SDP
    await waitForIceGathering(pc);

    const completeOffer = pc.localDescription;
    return { pc, offer: completeOffer };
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

    const completeAnswer = pc.localDescription;
    return { pc, answer: completeAnswer };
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
      // ICE candidates can fail if remote description isn't set yet — that's OK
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
   * This ensures the SDP sent via signaling already contains all candidates,
   * reducing the number of signaling messages and speeding up connection.
   */
  function waitForIceGathering(pc, timeoutMs = 3000) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') {
        resolve();
        return;
      }

      const timer = setTimeout(() => {
        pc.removeEventListener('icegatheringstatechange', onStateChange);
        resolve(); // resolve anyway — trickle ICE will handle the rest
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
