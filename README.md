# QUBRO WebBoost — Your Network Is Your Supercomputer, for the web

Derived from [hadiaymen/Qubro](https://github.com/hadiaymen/Qubro) (QR-paired
distributed compute nodes). Qubro's UI/design system (light-zinc, Inter +
Spline Sans Mono, Material Symbols) is preserved; the workload is converted
from GLB vertex transforms to **helping high-end graphical websites load on
mobile phones with less lag**.

## How it works

1. **Host dashboard** — enter a website URL, create a session, get a QR code.
2. **Helper devices** — phones/laptops scan the QR and join as compute nodes
   in the browser. No install, no account.
3. **Scan** — the backend reads the page HTML and lists heavy graphical
   assets (images, `.glb`/`.gltf` models), or paste asset URLs manually.
4. **Offload** — helpers fetch each asset (via a CORS proxy), decode it,
   resize it to mobile width, re-encode as WebP, inspect GLB models
   (meshes/vertices/embedded images), or prefetch-and-measure assets.
5. **Results** — the dashboard shows before/after bytes and dimensions,
   helper timings, previews, and WebP downloads.
6. **Chrome extension** (`extension/`, MV3, load unpacked — no Web Store
   fee) detects heavy images/models on the page you're browsing, sends them
   to your session's helpers, and swaps in the optimized versions.

## Honest limitations

- A website's own rendering/JavaScript **cannot** be magically offloaded to
  another device. WebBoost offloads the heavy graphical *asset* work —
  decode, resize, re-encode, model inspection, prefetch — which is where
  most mobile lag and data cost on graphical sites comes from.
- Sessions persist in a **private Vercel Blob store** connected to the
  project (`BLOB_READ_WRITE_TOKEN` is provisioned automatically — still no
  manual database step, replacing Qubro's Prisma/Postgres setup). Each
  session is one JSON blob, so sessions survive serverless cold starts and
  instance recycling. Trade-off: Blob is last-write-wins, so two mutations
  in the same instant can race; clients poll and re-read. Locally / on a
  long-lived host without the token, the store falls back to in-memory.
- Asset fetching blocks private/localhost URLs (SSRF guard) and caps sizes
  (asset/page 15 MB, result 10 MB). Assets are classified by content
  (magic bytes + Content-Type), never by URL guess: pasting a *page* link
  (e.g. a Sketchfab model page) queues that page's preview images instead
  of feeding HTML to an image decoder. Sketchfab model files themselves
  require their API/auth and cannot be fetched from a page link — paste a
  direct `.glb` URL for model inspection.

## Structure

- `frontend/` — React 19 + TypeScript + Vite + Tailwind, Qubro UI preserved
- `backend/` — Node + Express + Socket.IO, in-memory session/task store
- `api/` — Vercel serverless entry wrapping the same Express app
- `extension/` — Chrome MV3 extension (popup + content script + worker)

## Local dev

```bash
cd backend && npm install && npm start        # :4000, in-memory locally; set BLOB_READ_WRITE_TOKEN for Blob persistence
cd frontend && npm install && npm run dev     # :5173, proxies /api to :4000
```

## Deployment (free)

- **Frontend + API:** one Vercel project (Hobby). `vercel.json` builds the
  frontend and serves `api/index.js` as a serverless function; sessions
  persist in a private Vercel Blob store connected to the project
  (`qubro-webboost-sessions`, free tier). The UI polls REST, so no
  long-lived socket server is required in production.
- **Long-lived backend (optional):** `backend/` runs anywhere free that
  keeps a Node process alive (e.g. Render free tier): build none, start
  `node src/server.js`, no env vars required. Socket.IO then pushes change
  pings; REST polling remains the source of truth.

## Extension

`chrome://extensions` → Developer mode → **Load unpacked** → select
`extension/`. See `extension/README.md`.
