/**
 * webrtc.js – WebRTC peer connection manager
 *
 * Manages one RTCPeerConnection per remote user.
 * Provides helpers for creating offers/answers and handling ICE candidates.
 */

/* global RTCPeerConnection */

const WebRTCManager = (function () {
  'use strict';

  // STUN servers for NAT traversal.  TURN can be added via env/config later.
  const DEFAULT_ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  let iceServers = DEFAULT_ICE_SERVERS;

  /** @type {Map<string, RTCPeerConnection>}  userId → pc */
  const peers = new Map();

  /** Callbacks */
  let onRemoteStream = null;
  let onPeerClosed = null;
  let onIceCandidate = null;

  /**
   * Configure ICE servers (call before creating peers if TURN is needed).
   * @param { RTCIceServer[] } servers
   */
  function setIceServers(servers) {
    if (Array.isArray(servers) && servers.length) {
      iceServers = servers;
    }
  }

  /**
   * Register event callbacks.
   */
  function init(callbacks) {
    onRemoteStream = callbacks.onRemoteStream || function () {};
    onPeerClosed = callbacks.onPeerClosed || function () {};
    onIceCandidate = callbacks.onIceCandidate || function () {};
  }

  /**
   * Create a peer connection for a remote user (the initiator side).
   * @param {string} remoteUserId
   * @param {MediaStream} localStream
   * @returns {Promise<RTCPeerConnection>}
   */
  async function createOfferPeer(remoteUserId, localStream) {
    const pc = createPC(remoteUserId);
    addLocalTracks(pc, localStream);

    // Create offer
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    return { pc, offer };
  }

  /**
   * Handle an incoming offer from a remote user.
   */
  async function handleOffer(remoteUserId, offerData, localStream) {
    const pc = createPC(remoteUserId);
    addLocalTracks(pc, localStream);

    await pc.setRemoteDescription(new RTCSessionDescription(offerData));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    return { pc, answer };
  }

  /**
   * Handle an incoming answer from a remote user.
   */
  async function handleAnswer(remoteUserId, answerData) {
    const pc = peers.get(remoteUserId);
    if (!pc) return;
    await pc.setRemoteDescription(new RTCSessionDescription(answerData));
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
  }

  /**
   * Close all peers.
   */
  function closeAll() {
    for (const [id, pc] of peers) {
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

  // ---- internal helpers ---------------------------------------------------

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

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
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
