# 🎥 MyMeet

A self-hosted, open-source video/audio meeting app built with **WebRTC**, **WebSocket**, and **Node.js**.

Think of it as a minimal, independent Google Meet clone you can deploy anywhere.

![Node.js](https://img.shields.io/badge/Node.js-18+-green)
![License](https://img.shields.io/badge/license-MIT-blue)

---

## ✨ Features

- 📹 Real-time video & audio calls (WebRTC)
- 🔗 Unique room links — share to invite others
- 👥 Multi-user rooms (up to 50 participants)
- 🎤 Toggle microphone on/off
- 📷 Toggle camera on/off
- 👤 See who's in the room
- 📱 Responsive — works on mobile, tablet, desktop
- 🔒 Basic security (input validation, non-predictable room IDs)
- 🚀 One-click deploy to Railway

---

## 📁 Project Structure

```
my-meet/
├── package.json          # Dependencies & scripts
├── server.js             # Express + WebSocket signaling server
├── railway.json          # Railway deployment config
├── .gitignore
├── .env.example
├── AI_UPDATE_RULES.md    # Rules for AI agents handling updates
├── README.md
│
├── public/               # Frontend (static files)
│   ├── index.html        # Home page
│   ├── room.html         # Meeting room page
│   ├── css/
│   │   └── style.css     # All styles
│   └── js/
│       ├── app.js        # Home page logic
│       ├── room.js       # Room page logic
│       └── webrtc.js     # WebRTC peer connection manager
│
├── system/
│   └── updates/
│       ├── UPDATE.md     # Human-readable update history
│       └── updates.json  # Machine-readable update history
│
├── test/
│   └── server.test.js    # Server & WebSocket tests
│
└── .github/
    └── workflows/
        └── deploy.yml    # CI workflow (test on push)
```

---

## 🚀 Quick Start (Local Development)

### Prerequisites

- [Node.js](https://nodejs.org/) v18 or higher
- npm (comes with Node.js)

### Setup

```bash
# 1. Clone the repository
git clone https://github.com/YOUR_USERNAME/my-meet.git
cd my-meet

# 2. Install dependencies
npm install

# 3. (Optional) Copy environment file
cp .env.example .env

# 4. Start development server
npm run dev

# 5. Open in browser
# http://localhost:3000
```

The `dev` script uses `node --watch` to auto-restart on file changes.

---

## 🔧 Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Server port (auto-set by Railway) |
| `HOST` | `0.0.0.0` | Server bind address |
| `TURN_URL` | — | TURN server URL (optional, for production) |
| `TURN_USERNAME` | — | TURN server username |
| `TURN_CREDENTIAL` | — | TURN server credential |

> **Note:** For reliable connections across different networks (corporate firewalls, mobile networks), a TURN server is recommended. Free options include [Metered TURN](https://metered.ca/tools/openrelay/) and [Open Relay](https://openrelay.metered.ca/).

---

## 🚂 Deploy to Railway

### Method 1: One-Click Deploy

1. Push your code to GitHub
2. Go to [railway.app](https://railway.app)
3. Click **"New Project"** → **"Deploy from GitHub repo"**
4. Select your `my-meet` repository
5. Railway will auto-detect Node.js and deploy!

### Method 2: Manual Setup

1. Create a Railway account at [railway.app](https://railway.app)
2. Click **"New Project"** → **"Empty Project"**
3. Go to **Settings** → **Source** → Connect GitHub repo
4. Railway will auto-build using `npm start`
5. Your app will be live at `https://your-app.up.railway.app`

### Environment Variables on Railway

Go to your Railway project → **Variables** tab and add:

```
PORT=3000
HOST=0.0.0.0
```

> Railway automatically sets `PORT`. You usually don't need to set it manually.

### Auto-Deploy

Once connected to GitHub, Railway **auto-deploys** every push to `main`. No extra config needed!

---

## 🏗️ Architecture

```
┌──────────────┐     WebSocket (signaling)     ┌──────────────┐
│   Browser A  │ ◄──────────────────────────► │  Node.js     │
│              │                               │  Server      │
│  WebRTC      │     WebSocket (signaling)     │  (Express +  │
│  (video/     │ ◄──────────────────────────► │   WS)        │
│   audio)     │                               │              │
└──────┬───────┘                               └──────────────┘
       │                                            ▲
       │          P2P Media (audio/video)          │
       └────────────────────────────────────────────┘
                        ▲
                        │
               ┌───────┴────────┐
               │   Browser B    │
               │   (peer)       │
               └────────────────┘
```

- **WebSocket** handles signaling (room join/leave, WebRTC offer/answer/ICE)
- **WebRTC** handles actual audio/video streaming between peers
- **STUN servers** help peers discover their public IP for NAT traversal

---

## 🧪 Testing

```bash
# Run all tests
npm test
```

Tests cover:
- HTTP endpoints (`/health`, `/`, `/room/:id`)
- WebSocket connection
- Room creation, joining, and leaving
- WebRTC signaling message relay (offer, answer, ICE candidate)
- Error handling for invalid messages

---

## 🔄 Update System

This project has a built-in update tracking system.

### How It Works

1. Every change to the project is recorded as an **Update**
2. Updates are tracked in:
   - `system/updates/UPDATE.md` — human-readable format
   - `system/updates/updates.json` — machine-readable format
3. Each update has:
   - **ID** (sequential number: #001, #002, ...)
   - **Date**
   - **Description** of the change
   - **Files** that were modified
   - **Status** (completed)

### Making Updates

When you request a change to the project:

```bash
# Example: "Add screen sharing feature"
# The AI agent will:
# 1. Analyze the request
# 2. Identify affected files
# 3. Make changes
# 4. Run tests
# 5. Update UPDATE.md and updates.json
# 6. Create a commit like: Update #002: Add screen sharing
```

### Version Bumping

| Change Type | Version Example |
|-------------|----------------|
| Bug fix | 1.0.0 → 1.0.1 |
| New feature | 1.0.1 → 1.1.0 |
| Breaking change | 1.1.0 → 2.0.0 |

---

## 🤖 AI Agent Integration

See [`AI_UPDATE_RULES.md`](./AI_UPDATE_RULES.md) for the complete protocol.

### Workflow

```
User Request
    ↓
AI Agent detects Update
    ↓
Reads current codebase
    ↓
Analyzes & plans changes
    ↓
Modifies files (minimal changes)
    ↓
Runs tests (npm test)
    ↓
Updates UPDATE.md + updates.json
    ↓
Reviews git diff
    ↓
Commits with message: "Update #NNN: description"
    ↓
Pushes to GitHub
    ↓
Railway auto-deploys
```

### Using with GitHub

**Option A: GitHub App (Recommended)**

1. Create a GitHub App with repository write access
2. Store the App's private key as an environment variable
3. AI agent uses the App's credentials to push changes

**Option B: Personal Access Token**

1. Go to GitHub → Settings → Developer settings → Personal access tokens
2. Create a token with `repo` scope
3. Store as environment variable: `GITHUB_TOKEN=ghp_xxx`
4. **NEVER** commit the token to source code

**Option C: Manual Push**

1. AI agent makes changes locally
2. You review the diff
3. You manually `git push`

---

## 🔒 Security Notes

- Room IDs are random UUIDs (not sequential/predictable)
- WebSocket validates all incoming messages
- No sensitive data is logged
- `.env` is gitignored
- TURN credentials should use environment variables
- Rate limits: max 1000 rooms, max 50 users per room

---

## 🌐 WebRTC & TURN

The app uses Google's public STUN servers by default. For production:

1. **Get TURN credentials** from a provider like [Metered](https://metered.ca/) or [Twilio](https://www.twilio.com/stun-turn)
2. **Set environment variables:**
   ```
   TURN_URL=turn:your-server:3478
   TURN_USERNAME=your-username
   TURN_CREDENTIAL=your-credential
   ```
3. **The app will automatically use TURN** when STUN fails (firewall/NAT issues)

---

## 📝 License

MIT License — do whatever you want with it.

---

## 🙏 Credits

Built with:
- [Express](https://expressjs.com/)
- [ws](https://github.com/websockets/ws) (WebSocket library)
- [uuid](https://github.com/uuidjs/uuid)
- WebRTC (native browser API)
