# MyMeet – Update History

---

## UPDATE #001 – Initial project creation (v1.0.0) — Completed

## UPDATE #002 – Fix audio lag attempt #1 (v1.1.0) — Reverted

## UPDATE #003 – Removed harmful changes from #002 (v1.2.0) — Completed

## UPDATE #004 – SDP usedtx=0 attempt (v1.3.0) — Incomplete (receive-only per RFC 7587)

## UPDATE #005 – RTCRtpSender.setParameters dtx:disabled (v2.0.0) — Incomplete

---

## UPDATE #006

**Date:** 2026-08-28  
**Version:** 3.0.0  
**Request:** Add WebRTC Stats diagnostics, Debug Panel, and comprehensive logging to find the real root cause of audio choppy/interrupted playback  
**Description:**  
Instead of guessing the root cause, added comprehensive diagnostics:

1. **WebRTC Stats Monitoring** — polls `pc.getStats()` every 1 second per peer
2. **Delta Metrics** — computes per-second deltas for packetsLost, packetsDiscarded, concealedSamples, concealmentEvents
3. **Debug Panel** — visible with `?debug=1`, shows real-time:
   - Codec (opus confirmation)
   - ICE/Connection state
   - Inbound audio: packetsReceived, packetsLost, jitter, discarded, concealed samples, concealment events, jitter buffer delays
   - Outbound audio: packetsSent, bytesSent
   - Network: RTT, available bandwidth
4. **DTX Verification** — logs actual `encoding.dtx` value after `setParameters()`
5. **Track Logging** — logs every `addTrack`, `ontrack`, track kind/enabled/readyState
6. **Local Stream Info** — logs getUserMedia track settings
7. **Remote Audio Verification** — checks audio track count, enabled state, readyState on remote stream
8. **Video Element State** — logs muted, paused, readyState, currentTime of remote video element

**Key code changes:**
- `webrtc.js`: Added `startStatsMonitoring()`, `stopStatsMonitoring()`, `computeDelta()`, `verifyDTX()`, `onStatsUpdate` callback, detailed logging for addTrack/ontrack
- `room.js`: Added `createDebugPanel()`, `updateDebugPanel()`, debug mode via `?debug=1`, detailed logging for local/remote streams

**Files modified:**
- `public/js/webrtc.js`
- `public/js/room.js`
- `system/updates/UPDATE.md`
- `system/updates/updates.json`

**Status:** Completed — **next step: user tests with ?debug=1 and shares results to identify root cause**

---
