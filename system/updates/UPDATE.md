# MyMeet – Update History

> This file tracks all changes made to the project.
> Each update is recorded with metadata for traceability.

---

## UPDATE #001

**Date:** 2026-08-28  
**Version:** 1.0.0  
**Request:** Initial project creation  
**Description:**  
Create the complete MyMeet project — a Google Meet clone using WebRTC, WebSocket, Express, and vanilla HTML/CSS/JS.

**Status:** Completed

---

## UPDATE #002

**Date:** 2026-08-28  
**Version:** 1.1.0  
**Request:** Fix audio lag – first attempt  
**Description:**  
Attempted to fix audio by adding SDP manipulation, AudioContext monitor, and aggressive audio constraints. This made things worse.

**Status:** Reverted by Update #003

---

## UPDATE #003

**Date:** 2026-08-28  
**Version:** 1.2.0  
**Request:** Fix audio lag – removed harmful changes from #002  
**Description:**  
Removed all SDP manipulation and AudioContext monitor. Simplified to let browser handle audio natively. Added `waitForIceGathering()` for faster connection.

**Status:** Completed

---

## UPDATE #004

**Date:** 2026-08-28  
**Version:** 1.3.0  
**Request:** Fix audio lag – root cause: Opus DTX (Discontinuous Transmission)  
**Description:**  
Identified and fixed the **real root cause** of audio cutting out between words.

**Root cause:** Opus codec's DTX is enabled by default in Chrome/Firefox/Safari. When DTX is ON:
1. You speak → encoder sends audio packets ✓
2. Brief pause between words → encoder detects "silence" → **STOPS sending packets** ✗
3. You speak again → encoder restarts → **delay before audio resumes** ✗
4. Creates the "first word goes, next word doesn't" pattern

**Fix:** `usedtx=0` in Opus fmtp SDP parameters → forces continuous audio stream. Also enabled:
- `useinbandfec=1` → Forward Error Recovery for packet loss
- `stereo=0` → Mono audio for lower latency

**Key difference from #002:** Only changes DTX setting. No bandwidth caps, no CBR, no AudioContext hacks.

**Files modified:**

- `public/js/webrtc.js` — Added `disableDTX()` function applied to offers and answers
- `system/updates/UPDATE.md`
- `system/updates/updates.json`

**Status:** Completed

---
