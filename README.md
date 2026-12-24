# YouTube Live Comment Overlay

Local StreamYard-style comment picker for YouTube Live and OBS.

## What is this?

A localhost tool for streamers: pick a message from YouTube Live chat and display it as a lower-third card in an OBS browser source. Everything runs on the local machine for a single user — there is no auth, no persistence, and no multi-user concern by design.

## How it works

The pieces only ever talk over `http://127.0.0.1:3000`. Nothing leaves the machine.

1. **Chrome extension** (`extension/`, MV3) is injected into `studio.youtube.com/live_chat*`. It adds a **Show** button to every chat row plus a floating **Clear** button, then `POST`s the selected comment to the local server. It never talks to the overlay directly.
2. **Backend server** (`src/`) is a tiny .NET 10 minimal-API app on Kestrel. It sanitizes and stores exactly one `currentComment` in memory — the last one shown — serves the overlay/control pages and extension files, and broadcasts every show/clear to all connected clients over a WebSocket at `/ws` (new clients get the current comment on connect).
3. **Overlay page** (`public/overlay.html`) is the OBS browser source; it connects to `/ws` and shows each comment on an animated card, with three.js effects. The **control page** (`public/index.html`) is the operator dashboard: live preview, Clear button, a manual-message box, and a "Test messages" fixture panel.

## Screenshots

### Operator dashboard (control page)

Open `http://127.0.0.1:3000/` to copy the OBS Browser Source URL, type manual messages, and preview the comment that's currently live.

![Operator dashboard showing the OBS controls, a manual-message box, and the current comment preview](docs/screenshots/dashboard.png)

### Overlay (OBS browser source)

`http://127.0.0.1:3000/overlay` renders the selected comment as a code editor window held between two 3D braces. Code symbols gather into a shut `{}`, the braces slide open, and the message is typed out while the status bar builds. Showing another message shuts and reopens the braces; clearing bursts them into symbols. A new request during an animation speeds up the rest of it. Between messages nothing is drawn. If WebGL is unavailable or too slow, or the system asks for reduced motion, a simple HTML animation is used instead. The dark background here is only a placeholder to show contrast; in OBS the overlay is transparent and composites straight over your live video.

![Overlay lower-third card with a Persian comment over a placeholder background](docs/screenshots/overlay.png)

![The braces opening while a message is typed out](docs/screenshots/overlay-compile.png)

## Run

```sh
cd src && dotnet run
```

Requires the .NET 10 SDK. Open `http://127.0.0.1:3000/`; the console prints the control and overlay URLs. Set `PORT` to change the port (the host is always `127.0.0.1`). `dotnet run` targets a single project, so it is run from `src/` (from the repo root you can also use `dotnet run --project src`).

## Chrome Extension

1. Open `chrome://extensions`.
2. Enable Developer Mode.
3. Load unpacked extension from this repo's `extension/` folder.
4. Open your live chat as a popout from YouTube Studio (**Pop out chat**) — the extension injects into any `studio.youtube.com/live_chat*` page.

The extension only matches `https://studio.youtube.com/live_chat*` and posts selected plain-text comments to `http://127.0.0.1:3000`.

## OBS

Add a Browser Source:

- URL: `http://127.0.0.1:3000/overlay`
- Width: `1920`
- Height: `1080`
- Background: transparent

Click `Show` on a regular YouTube text chat row to display it. Click another `Show` to replace it, or `Clear` to remove it. After updating the overlay files, refresh the source in OBS. If the 3D effects don't appear, check that browser source hardware acceleration is enabled in OBS's advanced settings.

## Manual Messages

The control page has a "Manual message" box: type any text and click `Show on Overlay`. Manual messages render on the overlay without the avatar and username, under a `>_` tab and in cyan instead of violet.

## Test Messages

Expand the "Test messages" panel on the control page (`http://127.0.0.1:3000/`) to test extraction, injected buttons, dynamic rows, RTL/LTR text, emoji, long messages, and missing avatars without going live.

## Testing

```sh
dotnet test   # backend: HTTP + WebSocket + sanitizer tests (needs .NET 10 SDK; run from the repo root)
npm test      # client: extension tests (Node >= 22)
```

The backend tests host the app in-memory with `WebApplicationFactory` and drive it over real HTTP/WebSocket. The Node tests cover the browser/extension code (`test/comment-extractor.test.js`, `test/decorator.test.js`) against hand-built fake DOM objects.
