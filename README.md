# YouTube Music Jam

Listen to YouTube Music **together, in sync**, the way Spotify Jam works: one person hosts, friends join with a code or link, everyone hears the same song at the same moment, and anyone can add songs to a shared queue.

It has two parts:

| Part | What it does |
|---|---|
| `extension/` | A Chrome extension that runs on music.youtube.com. It reads what your player is doing and controls it to follow the Jam. |
| `server/` | A tiny Node.js server that passes "what song, what second, playing or paused" between everyone in a Jam. |

No audio is ever sent between people. Each person plays the song from **their own** YouTube Music account, and the extension just keeps everyone's player lined up.

> **Why an extension?** YouTube Music has no public API for controlling playback, so the only reliable way to sync it is from inside the browser tab. VS Code is just the editor you use to look at or change this code; the thing you install is a Chrome extension. It works in Chrome, Edge, Brave, Opera, Arc and other Chromium browsers (version 116 or newer).

---

## What it does (compared to Spotify Jam)

| Spotify Jam | This extension |
|---|---|
| Host starts a Jam, shares a link / code | ✅ "Start a Jam" gives a 6-letter code and an invite link |
| Everyone hears the same thing | ✅ Guests follow the host's song, play/pause, and position (kept within about a third of a second) |
| Shared queue anyone can add to | ✅ Add the song you're on, paste a link, or right-click a song → "Add to Jam queue". Queued songs play next for everyone |
| See who's listening and who added what | ✅ People list with host badge, "added by" on every queued song |
| Host can let guests control playback | ✅ "Let guests control playback" toggle (off by default) |
| Host can remove people | ✅ |
| Jam ends when the host leaves | ✅ (after a 1-minute grace period, so a page reload doesn't kill it) |
| Up to 32 people | ✅ |

---

## Setup, step by step (first time)

You'll do this once. It takes about 10 minutes.

### 1. Install Node.js

Download the **LTS** version from <https://nodejs.org> and install it with the default options. To check it worked, open a terminal (on Windows: the **Command Prompt** or **PowerShell**; on Mac: **Terminal**) and type:

```
node -v
```

You should see something like `v22.x.x`.

### 2. Start the Jam server on your computer

In the terminal, go into the `server` folder of this project and start it:

```
cd path/to/youtube-jam/server
npm install
npm start
```

(Replace `path/to/youtube-jam` with where you saved this folder. In VS Code you can right-click the `server` folder → **Open in Integrated Terminal**.)

You should see `YouTube Music Jam server listening on port 8080`. Leave this window open while you use the Jam. Opening <http://localhost:8080> in your browser should say "YouTube Music Jam server is running".

### 3. Load the extension into Chrome

1. Open Chrome and go to `chrome://extensions`
2. Turn on **Developer mode** (switch in the top-right corner)
3. Click **Load unpacked**
4. Pick the `extension` folder inside this project (the one that contains `manifest.json`)
5. Click the puzzle-piece icon in Chrome's toolbar and **pin** "YouTube Music Jam" so its red icon is always visible

### 4. Try it on your own (two Chrome profiles)

The easiest test is two Chrome profiles on the same computer, acting as two people:

1. Make a second Chrome profile (click your profile picture top-right → **Add**). Load the extension there too (step 3).
2. In **both** profiles, open <https://music.youtube.com> and sign in (each profile can use a different Google account, or the same one).
3. In profile 1, click the Jam icon → type your name → **Start a Jam**. Play any song.
4. In profile 2, click the Jam icon → type a name → type the code from profile 1 → **Join**.
5. Profile 2's YouTube Music should switch to the same song and play it in sync. Try pausing, skipping around, and adding songs to the queue.

> The first time a guest joins, Chrome may block autoplay. If you see a red **"Click to start syncing"** button in the bottom-left of YouTube Music, click it once.

---

## Listening with friends on other computers

Your friends' extensions need to reach your server over the internet. Pick one:

### Option A: Deploy the server for free on Render (recommended)

1. Put this project on GitHub (VS Code: **Source Control** → **Publish to GitHub**).
2. Sign up at <https://render.com> and click **New → Blueprint**, then choose your repository. Render reads `render.yaml` and sets everything up. (Or **New → Web Service**, root directory `server`, build command `npm install`, start command `npm start`.)
3. When it's live, Render gives you an address like `https://youtube-jam-abc1.onrender.com`. Your Jam server address is the same thing with **`wss://`** in front: `wss://youtube-jam-abc1.onrender.com`
4. In the extension, open **Server settings**, paste that `wss://` address, and click **Save**.

Free Render servers go to sleep after about 15 minutes with no one connected, and take up to a minute to wake up. If "Start a Jam" says it can't reach the server, wait 30 seconds and try again. Railway and Fly.io work too: anything that runs `npm start` in the `server` folder and supports WebSockets.

### Option B: Quick tunnel from your own computer

Keep `npm start` running and, in a second terminal, run a free tunnel such as Cloudflare's:

```
npx cloudflared tunnel --url http://localhost:8080
```

It prints an address like `https://random-words.trycloudflare.com`. Use `wss://random-words.trycloudflare.com` as the server address. The address changes every time you restart the tunnel.

### Inviting people

- Click **Copy invite link** and send it. When a friend (with the extension installed) opens the link, the extension joins the Jam automatically and switches to the right server.
- Or just send the 6-letter code; they type it into the extension. (Then they need to set the same server address first.)

---

## How to use it

**Host**
- Start a Jam, then play music on YouTube Music as normal. Everyone follows what you do.
- Songs in the Jam queue play automatically when your current song ends, before YouTube Music's own "up next".
- Turn on **Let guests control playback** to let guests play/pause/skip for everyone.
- **End Jam for everyone** closes it.

**Guest**
- Your player follows the host. If you pause on your own, it'll start again to stay in sync (unless the host has given guests control).
- Add songs with **Add the song I'm on**, by pasting a link, or by right-clicking a song link on YouTube Music → **Add to Jam queue**.
- You can remove songs you added.

The little pill above the player bar on YouTube Music shows the Jam code, how many people are listening, and whether you're hosting.

---

## Good to know

- **Everyone needs their own YouTube Music access.** Each person streams from their own account. Free accounts get ads; while a guest sees an ad they'll fall behind, and the extension catches them up when the ad ends. YouTube Music Premium avoids this.
- **Songs must be available to everyone.** If a song is region-locked or unavailable for a guest, their player can't follow it.
- **YouTube Music can change its page at any time.** The extension relies on parts of the YouTube Music web page (the player, the player bar). If YouTube changes them, song switching or song titles may break and need a small code update. Play/pause/seek sync uses the standard audio/video element and is the most robust part. Song switching tries three methods in turn (in-app navigation, loading into the player directly, and finally opening the song's page).
- **Terms of service.** This extension only controls *your own* player in *your own* browser and doesn't download, re-stream or share audio, so each listener is a normal YouTube Music user. It is still an unofficial tool that automates the YouTube Music website, which YouTube's terms don't explicitly allow, so keep it for personal use with friends. If you ever publish it on the Chrome Web Store, don't use YouTube's logo or name it in a way that suggests it's an official YouTube product, and say clearly that it's not affiliated with YouTube.
- **Privacy.** The server only sees display names, Jam codes, and which songs are playing. Nothing is saved to disk; a Jam disappears when it ends.

---

## Project layout

```
youtube-jam/
├── extension/          ← load this folder in chrome://extensions
│   ├── manifest.json   extension settings and permissions
│   ├── background.js   connection to the server; relays between popup, server and the YouTube Music tab
│   ├── content.js      runs on music.youtube.com: watches the player and follows the Jam
│   ├── page-bridge.js  runs inside the YouTube Music page to read the player and switch songs
│   ├── sync.js         drift-correction math and link parsing (shared, tested)
│   ├── popup.html/css/js  the window you see when you click the extension icon
│   ├── overlay.css     the small "Jam ABC123" pill on YouTube Music
│   └── icons/
├── server/
│   ├── server.js       the WebSocket sync server
│   └── test/           server tests
├── tests/              end-to-end test: real server + real extension code on a fake YouTube Music page
└── render.yaml         one-click deploy settings for Render
```

### How syncing works

1. The host's tab reports `{song, position, playing}` whenever something changes, plus a heartbeat every 4 seconds.
2. The server stamps each report with its own clock time and sends it to everyone else.
3. Each guest knows the difference between its clock and the server's (measured with pings), so it can work out exactly where the host's song is *right now*.
4. If a guest is off by more than 1.5 seconds it jumps to the right spot; if it's slightly off (0.35 to 1.5 seconds) it plays 5% faster or slower until it catches up, which you won't notice.

### Running the tests

```
cd server && npm install && npm test
cd ../tests && npm install && npm test
```

The end-to-end test starts the real server, runs two copies of the extension (host and guest) against a fake YouTube Music page, and checks join, play/pause, seek, the shared queue, auto-advance, guest control, skip, and ending the Jam. It does not test against the live YouTube Music site, so try it there yourself with step 4 above.
