# MyMeet – Update History

> This file tracks all changes made to the project.
> Each update is recorded with metadata for traceability.

---

## UPDATE #001

**Date:** 2026-08-28  
**Version:** 1.0.0  
**Request:** Initial project creation  
**Status:** Completed

---

## UPDATE #002

**Date:** 2026-08-28  
**Version:** 1.1.0  
**Request:** Fix audio lag – first attempt (SDP hacks + AudioContext)  
**Status:** Reverted by Update #003

---

## UPDATE #003

**Date:** 2026-08-28  
**Version:** 1.2.0  
**Request:** Fix audio lag – removed harmful changes from #002  
**Status:** Completed

---

## UPDATE #004

**Date:** 2026-08-28  
**Version:** 1.3.0  
**Request:** Fix audio lag – SDP usedtx=0  
**Description:** Added `usedtx=0` to SDP Opus fmtp parameters.  
**Status:** Incomplete — `usedtx` is receive-only per RFC 7587

---

## UPDATE #005

**Date:** 2026-08-28  
**Version:** 2.0.0  
**Request:** Fix audio lag – REAL FIX via RTCRtpSender.setParameters()  
**Description:**  
Discovered that the SDP parameter `usedtx=0` is **RECEIVE-ONLY** per RFC 7587 — it does NOT prevent the sender from using DTX.

**Root cause confirmed:**
- Opus DTX is enabled by default in Chrome/Firefox/Safari
- When DTX is ON, encoder stops sending packets during silence (even brief pauses between words)
- SDP `usedtx=0` only tells the RECEIVER about DTX preference, not the SENDER
- The SENDER must be configured via `RTCRtpSender.setParameters()`

**Fix:** `RTCRtpSender.setParameters({ encodings: [{ dtx: 'disabled' }] })`
- This directly configures the Opus encoder on the sender side
- Forces continuous audio transmission even during silence
- Graceful fallback for older browsers that don't support this API

**Files modified:**

- `public/js/webrtc.js` — Added `disableDTXOnSender()` using `RTCRtpSender.setParameters()`
- `system/updates/UPDATE.md`
- `system/updates/updates.json`

**Status:** Completed

---
