/**
 * webrtc.js – WebRTC peer connection manager
 *
 * Manages one RTCPeerConnection per remote user.
 * Provides helpers for creating offers/answers and handling ICE candidates.
 * Includes comprehensive diagnostics via getStats().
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

  /** @type {Map<string, RTCStatsReport>}  userId → previous stats snapshot */
  const prevStats = new Map();

  /** @type {Map<string, number>}  userId → stats interval id */
  const statsIntervals = new Map();

  /** Callbacks */
  let onRemoteStream = null;
  let onPeerClosed = null;
  let onIceCandidate = null;
  let onStatsUpdate = null; // NEW: callback for debug panel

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
    onStatsUpdate = callbacks.onStatsUpdate || function () {};
  }

  /**
   * Create a peer connection for a remote user (the initiator side).
   */
  async function createOfferPeer(remoteUserId, localStream) {
    const pc = createPC(remoteUserId);
    const senders = addLocalTracks(pc, localStream);

    // Disable DTX BEFORE creating offer so it's reflected in SDP
    await disableDTXOnSenders(senders);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc);

    // Verify DTX status after negotiation
    await verifyDTX(remoteUserId, senders);

    // Start stats monitoring
    startStatsMonitoring(remoteUserId, pc);

    return { pc, offer: pc.localDescription };
  }

  /**
   * Handle an incoming offer from a remote user.
   */
  async function handleOffer(remoteUserId, offerData, localStream) {
    const existing = peers.get(remoteUserId);
    if (existing) {
      existing.close();
      stopStatsMonitoring(remoteUserId);
      peers.delete(remoteUserId);
    }

    const pc = createPC(remoteUserId);
    const senders = addLocalTracks(pc, localStream);

    // Disable DTX BEFORE setting remote description
    await disableDTXOnSenders(senders);

    await pc.setRemoteDescription(new RTCSessionDescription(offerData));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIceGathering(pc);

    // Verify DTX status
    await verifyDTX(remoteUserId, senders);

    // Start stats monitoring
    startStatsMonitoring(remoteUserId, pc);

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
    stopStatsMonitoring(remoteUserId);
    prevStats.delete(remoteUserId);
  }

  function closeAll() {
    for (const [id, pc] of peers) {
      pc.close();
      stopStatsMonitoring(id);
    }
    peers.clear();
    prevStats.clear();
  }

  function replaceTrack(kind, newTrack) {
    for (const [, pc] of peers) {
      const sender = pc.getSenders().find((s) => s.track && s.track.kind === kind);
      if (sender) {
        sender.replaceTrack(newTrack).catch(() => {});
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
      console.log(`[webrtc] ontrack for ${remoteUserId}: kind=${e.track.kind}, readyState=${e.track.readyState}, enabled=${e.track.enabled}`);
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
    const senders = [];
    for (const track of stream.getTracks()) {
      const sender = pc.addTrack(track, stream);
      senders.push(sender);
      console.log(`[webrtc] addTrack: kind=${track.kind}, enabled=${track.enabled}, id=${track.id}`);
    }
    return senders;
  }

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
  // DTX management
  // -------------------------------------------------------------------------

  async function disableDTXOnSenders(senders) {
    for (const sender of senders) {
      if (sender.track && sender.track.kind === 'audio') {
        await disableDTXOnSender(sender);
      }
    }
  }

  async function disableDTXOnSender(sender) {
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      for (const encoding of params.encodings) {
        encoding.dtx = 'disabled';
      }
      await sender.setParameters(params);
      console.log('[webrtc] DTX disabled on audio sender');
    } catch (err) {
      console.warn('[webrtc] Could not disable DTX:', err.message);
    }
  }

  /**
   * Verify DTX status after negotiation.
   */
  async function verifyDTX(userId, senders) {
    for (const sender of senders) {
      if (sender.track && sender.track.kind === 'audio') {
        try {
          const params = sender.getParameters();
          console.log(`[webrtc] Full audio sender params for ${userId}:`, JSON.stringify(params, null, 2));
          const dtxStatus = params.encodings?.[0]?.dtx;
          console.log(`[webrtc] DTX verification for ${userId}: encoding.dtx = "${dtxStatus}"`);
          if (dtxStatus === undefined || dtxStatus !== 'disabled') {
            console.warn(`[webrtc] ⚠️ DTX is NOT disabled! Current value: "${dtxStatus}". Browser may not support dtx parameter.`);
          }
        } catch (err) {
          console.warn('[webrtc] DTX verification failed:', err.message);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // WebRTC Stats Monitoring
  // -------------------------------------------------------------------------

  function startStatsMonitoring(userId, pc) {
    stopStatsMonitoring(userId);

    const intervalId = setInterval(async () => {
      try {
        const stats = await pc.getStats();
        const delta = computeDelta(userId, stats);
        if (delta) {
          onStatsUpdate(userId, delta);
        }
      } catch (err) {
        // Stats not available yet — that's OK
      }
    }, 1000);

    statsIntervals.set(userId, intervalId);
  }

  function stopStatsMonitoring(userId) {
    const intervalId = statsIntervals.get(userId);
    if (intervalId) {
      clearInterval(intervalId);
      statsIntervals.delete(userId);
    }
  }

  /**
   * Compute delta between current and previous stats snapshot.
   * Returns a flat object with all relevant metrics.
   */
  function computeDelta(userId, stats) {
    const previous = prevStats.get(userId);
    prevStats.set(userId, stats);

    const result = {
      userId,
      timestamp: Date.now(),
      // Connection state
      iceState: '',
      connState: '',
      // Codec
      codec: '',
      // Inbound audio
      packetsReceived: 0,
      packetsLost: 0,
      packetsLostDelta: 0,
      jitter: 0,
      packetsDiscarded: 0,
      packetsDiscardedDelta: 0,
      bytesReceived: 0,
      concealedSamples: 0,
      concealedSamplesDelta: 0,
      concealmentEvents: 0,
      concealmentEventsDelta: 0,
      silentConcealedSamples: 0,
      jitterBufferDelay: 0,
      jitterBufferTargetDelay: 0,
      jitterBufferMinimumDelay: 0,
      // Outbound audio
      packetsSent: 0,
      packetsSentDelta: 0,
      bytesSent: 0,
      // Candidate pair (network)
      currentRoundTripTime: 0,
      availableIncomingBitrate: 0,
      availableOutgoingBitrate: 0,
      candidatePairPacketsSent: 0,
      candidatePairPacketsReceived: 0,
      // DTX
      dtxStatus: '',
    };

    stats.forEach((report) => {
      // ICE / Connection state — from the PeerConnection itself
      if (report.type === 'peerconnection') {
        result.iceState = report.iceConnectionState || '';
        result.connState = report.connectionState || '';
      }

      // Inbound audio track
      if (report.type === 'inbound-rtp' && report.kind === 'audio') {
        result.packetsReceived = report.packetsReceived || 0;
        result.packetsLost = report.packetsLost || 0;
        result.jitter = report.jitter != null ? (report.jitter * 1000).toFixed(2) : '0'; // convert to ms
        result.packetsDiscarded = report.packetsDiscarded || 0;
        result.bytesReceived = report.bytesReceived || 0;
        result.concealedSamples = report.concealedSamples || 0;
        result.concealmentEvents = report.concealmentEvents || 0;
        result.silentConcealedSamples = report.silentConcealedSamples || 0;
        result.jitterBufferDelay = report.jitterBufferDelay != null ? report.jitterBufferDelay.toFixed(3) : '0';
        result.jitterBufferTargetDelay = report.jitterBufferTargetDelay != null ? report.jitterBufferTargetDelay.toFixed(3) : '0';
        result.jitterBufferMinimumDelay = report.jitterBufferMinimumDelay != null ? report.jitterBufferMinimumDelay.toFixed(3) : '0';
      }

      // Outbound audio track
      if (report.type === 'outbound-rtp' && report.kind === 'audio') {
        result.packetsSent = report.packetsSent || 0;
        result.bytesSent = report.bytesSent || 0;
        result.codec = report.codecId || '';
      }

      // Codec info
      if (report.type === 'codec' && report.mimeType && report.mimeType.includes('audio')) {
        result.codec = report.mimeType;
      }

      // Candidate pair (active network path)
      if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.nominated) {
        result.currentRoundTripTime = report.currentRoundTripTime != null ? (report.currentRoundTripTime * 1000).toFixed(1) : '0';
        result.availableIncomingBitrate = report.availableIncomingBitrate ? Math.round(report.availableIncomingBitrate / 1000) : 0;
        result.availableOutgoingBitrate = report.availableOutgoingBitrate ? Math.round(report.availableOutgoingBitrate / 1000) : 0;
        result.candidatePairPacketsSent = report.packetsSent || 0;
        result.candidatePairPacketsReceived = report.packetsReceived || 0;
      }
    });

    // Compute deltas if we have previous stats
    if (previous) {
      let prevInbound = null;
      let prevOutbound = null;
      previous.forEach((report) => {
        if (report.type === 'inbound-rtp' && report.kind === 'audio') prevInbound = report;
        if (report.type === 'outbound-rtp' && report.kind === 'audio') prevOutbound = report;
      });

      if (prevInbound) {
        result.packetsLostDelta = Math.max(0, (result.packetsLost || 0) - (prevInbound.packetsLost || 0));
        result.packetsDiscardedDelta = Math.max(0, (result.packetsDiscarded || 0) - (prevInbound.packetsDiscarded || 0));
        result.concealedSamplesDelta = Math.max(0, (result.concealedSamples || 0) - (prevInbound.concealedSamples || 0));
        result.concealmentEventsDelta = Math.max(0, (result.concealmentEvents || 0) - (prevInbound.concealmentEvents || 0));
      }

      if (prevOutbound) {
        result.packetsSentDelta = Math.max(0, (result.packetsSent || 0) - (prevOutbound.packetsSent || 0));
      }
    }

    return result;
  }

  /**
   * Get the active PeerConnection for a user (for debug panel).
   */
  function getPeer(userId) {
    return peers.get(userId);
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
    getPeer,
  };
})();
