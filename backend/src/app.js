import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

// Session store: Vercel Blob (private) when BLOB_READ_WRITE_TOKEN is set —
// provisioned free on the existing Vercel account and connected to the
// project, so there is still no manual database step. Each session is one
// JSON blob (sessions/<id>.json), loaded and saved on every request, so
// sessions survive serverless cold starts and instance recycling.
// Without the token (local dev, long-lived host) it falls back to an
// in-memory map. Trade-off: Blob is last-write-wins, so two mutations in
// the same instant can race; polling clients re-read, and task claiming is
// the only contended write in normal use.
const memory = globalThis.__webboostStore ??= { sessions: new Map() };
const blobEnabled = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);
let blobSdk = null;
async function blob() {
  blobSdk ??= await import('@vercel/blob');
  return blobSdk;
}
const sessionPath = (sid) => `sessions/${sid}.json`;

async function loadSession(sid) {
  if (!/^[a-f0-9]{6,32}$/.test(String(sid))) return null;
  if (blobEnabled()) {
    try {
      const { get } = await blob();
      const file = await get(sessionPath(sid), { access: 'private', useCache: false });
      if (!file || file.statusCode !== 200) return null;
      return JSON.parse(await new Response(file.stream).text());
    } catch { return null; }
  }
  return memory.sessions.get(sid) ?? null;
}
async function saveSession(s) {
  s.updatedAt = Date.now();
  if (blobEnabled()) {
    const { put } = await blob();
    await put(sessionPath(s.id), JSON.stringify(s), {
      access: 'private', allowOverwrite: true, contentType: 'application/json', cacheControlMaxAge: 0,
    });
  } else {
    memory.sessions.set(s.id, s);
  }
}

const id = (n = 8) => crypto.randomBytes(n).toString('hex');
const now = () => Date.now();
const timingSafeEq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
  crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ---- SSRF guard: literal private hosts, DNS resolution to private IPs,
// and every redirect hop revalidated. ----
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const h = ip.toLowerCase();
  return h === '::1' || h === '::' || h.startsWith('fe8') || h.startsWith('fe9') ||
    h.startsWith('fea') || h.startsWith('feb') || h.startsWith('fc') || h.startsWith('fd') ||
    h.startsWith('::ffff:127.') || h.startsWith('::ffff:10.') || h.startsWith('::ffff:192.168.');
}
function isPrivateHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') ||
    (net.isIP(h) ? isPrivateIp(h) : false);
}
function safeUrl(raw) {
  try {
    const u = new URL(raw);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || isPrivateHost(u.hostname)) return null;
    return u;
  } catch { return null; }
}
async function assertPublicHost(u) {
  if (net.isIP(u.hostname.replace(/^\[|\]$/g, ''))) return; // literal already checked
  const records = await dns.lookup(u.hostname, { all: true });
  if (!records.length || records.some(r => isPrivateIp(r.address))) throw new Error('host resolves to a private address');
}
async function fetchCapped(rawUrl, maxBytes, timeoutMs = 15000) {
  let target = safeUrl(rawUrl);
  if (!target) throw new Error('bad or private URL');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    for (let hop = 0; hop <= 5; hop++) {
      await assertPublicHost(target);
      const res = await fetch(target.href, {
        signal: ctrl.signal, redirect: 'manual',
        headers: { 'user-agent': 'QubroWebBoost/0.2' },
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location');
        if (!loc || hop === 5) throw new Error('too many redirects');
        target = safeUrl(new URL(loc, target.href).href);
        if (!target) throw new Error('redirect to a private or invalid URL blocked');
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) throw new Error(`asset too large (${buf.length} bytes, cap ${maxBytes})`);
      return { res, buf, finalUrl: target.href };
    }
    throw new Error('too many redirects');
  } finally { clearTimeout(t); }
}


// ---- Content classification by magic bytes + Content-Type, never URL guess.
// A page link (e.g. a Sketchfab model page) must never be fed to an image
// decoder; HTML is detected here and handled as a page instead. ----
export function classifyContent(buf, contentType = '') {
  const ct = String(contentType).toLowerCase();
  if (!buf || buf.length === 0) return { kind: 'empty', mime: null };
  const head = buf.subarray(0, 512);
  const text = head.toString('utf8').trimStart().toLowerCase();
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { kind: 'image', mime: 'image/jpeg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return { kind: 'image', mime: 'image/png' };
  if (text.startsWith('gif87a') || text.startsWith('gif89a')) return { kind: 'image', mime: 'image/gif' };
  if (buf.subarray(0,4).toString() === 'RIFF' && buf.subarray(8,12).toString() === 'WEBP') return { kind: 'image', mime: 'image/webp' };
  if (buf.subarray(4,8).toString() === 'ftyp' && /avif|avis|heic|heix|mif1/.test(buf.subarray(8,16).toString())) return { kind: 'image', mime: 'image/avif' };
  if (buf.subarray(0,4).toString() === 'glTF') return { kind: 'glb', mime: 'model/gltf-binary' };
  if (text.startsWith('<!doctype html') || text.startsWith('<html') || text.startsWith('<head') || ct.includes('text/html')) return { kind: 'html', mime: 'text/html' };
  if (ct.startsWith('image/')) return { kind: 'image', mime: ct.split(';')[0] };
  if (ct.includes('gltf') || ct.includes('model/')) return { kind: 'glb', mime: ct.split(';')[0] };
  return { kind: 'other', mime: ct.split(';')[0] || null };
}
const isSketchfabPage = (u) => /(^|\.)sketchfab\.com$/i.test(new URL(u).hostname) || /(^|\.)skfb\.ly$/i.test(new URL(u).hostname);

// Extract heavy graphical assets from page HTML: social preview images first
// (og:image / twitter:image — for Sketchfab these are the model thumbnails),
// then img/srcset/poster/data-src, then Sketchfab thumbnail URLs embedded in
// page JSON. Avatars/icons/favicons are skipped.
export function extractPageAssets(html, finalUrl, cap = 60) {
  const ordered = [];
  const seen = new Set();
  const add = (raw) => {
    if (!raw || ordered.length >= cap) return;
    try {
      const u = new URL(String(raw).replace(/&amp;/g, '&').replace(/\\u0026/g, '&'), finalUrl);
      if (!safeUrl(u.href)) return;
      if (/\/(avatars?|favicon|icons?|sprites?)\//i.test(u.pathname) || /favicon/i.test(u.pathname)) return;
      if (seen.has(u.href)) return;
      seen.add(u.href);
      ordered.push({ url: u.href, type: /\.(glb|gltf)(\?|#|$)/i.test(u.href) ? 'glb' : 'image' });
    } catch {}
  };
  let m;
  const metaRe = /<meta[^>]+(?:property|name)\s*=\s*["'](?:og:image(?::url)?|twitter:image(?::src)?)["'][^>]*>/gi;
  while ((m = metaRe.exec(html))) { const c = /content\s*=\s*["']([^"']+)["']/i.exec(m[0]); if (c) add(c[1]); }
  const attrRe = /(?:src|data-src|poster|href)\s*=\s*["']([^"']+)["']/gi;
  while ((m = attrRe.exec(html)) && ordered.length < cap) {
    if (/\.(png|jpe?g|webp|avif|gif|glb|gltf)(\?|#|$)/i.test(m[1])) add(m[1]);
  }
  const srcsetRe = /srcset\s*=\s*["']([^"']+)["']/gi;
  while ((m = srcsetRe.exec(html)) && ordered.length < cap) {
    const parts = m[1].split(',').map(x => x.trim().split(/\s+/)).filter(x => x[0]);
    parts.sort((a, b) => (parseInt(b[1]) || 0) - (parseInt(a[1]) || 0));
    if (parts[0]) add(parts[0][0]);
  }
  // Sketchfab thumbnails embedded in JSON (often HTML-escaped).
  const thumbRe = /https:\\?\/\\?\/media\.sketchfab\.com\\?\/models\\?\/[a-f0-9]+\\?\/thumbnails\\?\/[a-f0-9]+\\?\/(\d+)x(\d+)\.(?:jpe?g|png|webp)/gi;
  const thumbs = [];
  while ((m = thumbRe.exec(html))) thumbs.push({ url: m[0].replace(/\\\//g, '/'), area: Number(m[1]) * Number(m[2]) });
  thumbs.sort((a, b) => b.area - a.area);
  for (const t of thumbs.slice(0, 4)) add(t.url);
  return ordered;
}

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '12mb' }));

  const publicSession = (s) => ({
    id: s.id, url: s.url, createdAt: s.createdAt,
    nodes: s.nodes.map(n => ({
      id: n.id, name: n.name, cores: n.cores, joinedAt: n.joinedAt,
      lastSeen: n.lastSeen, tasksDone: n.tasksDone, tasksFailed: n.tasksFailed ?? 0,
      // A helper running a long task does not poll; 45s avoids it reading
      // 'offline' immediately after finishing/failing work.
      online: now() - n.lastSeen < 45000,
    })),
    tasks: s.tasks.map(t => ({
      ...t,
      result: t.result ? { ...t.result, dataUrl: undefined, hasFile: Boolean(t.result.dataUrl) } : null,
    })),
  });
  // Load session or 404. Returns null after responding.
  const withSession = async (req, res) => {
    const s = await loadSession(req.params.id);
    if (!s) res.status(404).json({ error: 'session not found (it may have expired)' });
    return s;
  };
  const authNode = (s, nodeId, nodeToken) => {
    const n = s.nodes.find(n => n.id === nodeId);
    return n && timingSafeEq(nodeToken, n.nodeToken) ? n : null;
  };

  app.get('/api/health', (_req, res) => res.json({
    ok: true, service: 'qubro-webboost',
    store: blobEnabled() ? 'vercel-blob' : 'in-memory',
    sessions: blobEnabled() ? null : memory.sessions.size,
    time: new Date().toISOString(),
  }));

  app.post('/api/sessions', async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (url && !safeUrl(url)) return res.status(400).json({ error: 'enter a public http(s) website URL' });
    const s = { id: id(6), hostToken: id(16), joinToken: id(16), url, createdAt: now(), nodes: [], tasks: [] };
    await saveSession(s);
    res.status(201).json({ id: s.id, hostToken: s.hostToken, joinToken: s.joinToken, joinPath: `/join/${s.id}.${s.joinToken}`, url: s.url });
  });

  app.get('/api/sessions/:id', async (req, res) => {
    const s = await withSession(req, res); if (!s) return;
    const token = req.query.token || req.headers['x-token'];
    if (!timingSafeEq(token, s.hostToken) && !timingSafeEq(token, s.joinToken)) return res.status(403).json({ error: 'bad token' });
    res.json(publicSession(s));
  });

  app.post('/api/sessions/:id/join', async (req, res) => {
    const s = await withSession(req, res); if (!s) return;
    if (!timingSafeEq(req.body?.joinToken, s.joinToken)) return res.status(403).json({ error: 'bad join token' });
    const node = {
      id: id(6), nodeToken: id(16),
      name: String(req.body?.name || 'Helper device').slice(0, 60),
      cores: req.body?.cores ?? null, joinedAt: now(), lastSeen: now(), tasksDone: 0, tasksFailed: 0,
    };
    s.nodes.push(node);
    await saveSession(s);
    res.status(201).json({ nodeId: node.id, nodeToken: node.nodeToken, session: publicSession(s) });
  });

  app.post('/api/sessions/:id/heartbeat', async (req, res) => {
    const s = await withSession(req, res); if (!s) return;
    const n = authNode(s, req.body?.nodeId, req.body?.nodeToken);
    if (!n) return res.status(403).json({ error: 'bad node credentials' });
    n.lastSeen = now();
    await saveSession(s);
    res.json({ ok: true, pending: s.tasks.filter(t => t.status === 'pending').length });
  });

  // Scan a page for heavy graphical assets (images + 3D models). If the
  // target itself is a direct image/model file, return it as the one asset.
  app.post('/api/sessions/:id/scan', async (req, res) => {
    const s = await withSession(req, res); if (!s) return;
    if (!timingSafeEq(req.body?.hostToken, s.hostToken)) return res.status(403).json({ error: 'bad host token' });
    const target = safeUrl(req.body?.url || s.url);
    if (!target) return res.status(400).json({ error: 'enter a public http(s) website URL' });
    try {
      const { res: page, buf, finalUrl } = await fetchCapped(target.href, 15 * 1024 * 1024);
      const kind = classifyContent(buf, page.headers.get('content-type'));
      s.url = finalUrl;
      await saveSession(s);
      if (kind.kind === 'image' || kind.kind === 'glb') {
        return res.json({ url: finalUrl, status: page.status, note: 'That link is a direct file, not a page — queued as a single asset.', assets: [{ url: finalUrl, type: kind.kind }] });
      }
      if (kind.kind !== 'html') {
        return res.json({ url: finalUrl, status: page.status, assets: [], note: `That link did not return a web page or a direct image/model file (upstream ${page.status}, ${kind.mime || 'unknown type'}), so there is nothing to scan. Try again in a moment.` });
      }
      const assets = extractPageAssets(buf.toString('utf8'), finalUrl);
      const note = isSketchfabPage(finalUrl)
        ? 'Sketchfab model page: queued its preview images. The model file itself needs Sketchfab API/auth and cannot be fetched from a page link.'
        : undefined;
      res.json({ url: finalUrl, status: page.status, assets, note });
    } catch (e) { res.status(502).json({ error: `could not fetch page: ${e.message}` }); }
  });

  app.post('/api/sessions/:id/tasks', async (req, res) => {
    const s = await withSession(req, res); if (!s) return;
    if (!timingSafeEq(req.body?.hostToken, s.hostToken)) return res.status(403).json({ error: 'bad host token' });
    const assets = Array.isArray(req.body?.assets) ? req.body.assets : [{ url: req.body?.assetUrl, type: req.body?.type }];
    const created = [];
    const notices = [];
    const targetWidth = Math.min(2560, Math.max(320, Number(req.body?.targetWidth) || 1080));
    const queue = (url, type) => {
      const task = { id: id(6), type, assetUrl: url, targetWidth, status: 'pending', createdAt: now(), claimedBy: null, result: null, error: null };
      s.tasks.push(task); created.push(task);
    };
    for (const a of assets.slice(0, 30)) {
      if (!a?.url || !safeUrl(a.url)) { if (a?.url) notices.push(`Skipped invalid or private URL: ${a.url}`); continue; }
      const looksDirect = /\.(png|jpe?g|webp|avif|gif|glb|gltf)(\?|#|$)/i.test(a.url);
      // Assets found by scan / extension already look like direct files.
      // Anything else (short links, page URLs) is probed by content first,
      // so an HTML page is never queued as an "image" task.
      if (looksDirect && a.type && a.type !== 'auto') { queue(a.url, a.type === 'glb' ? 'glb' : a.type === 'prefetch' ? 'prefetch' : 'image'); continue; }
      try {
        const { res: up, buf, finalUrl } = await fetchCapped(a.url, 15 * 1024 * 1024, 25000);
        if (!up.ok) { notices.push(`Could not fetch ${a.url} (upstream ${up.status}).`); continue; }
        const kind = classifyContent(buf, up.headers.get('content-type'));
        if (kind.kind === 'image' || kind.kind === 'glb') { queue(finalUrl, kind.kind); continue; }
        if (kind.kind === 'html') {
          const found = extractPageAssets(buf.toString('utf8'), finalUrl, 12)
            .filter(x => !/\/(avatars?)\//i.test(x.url)).slice(0, 6);
          if (found.length) {
            for (const f of found) queue(f.url, f.type);
            notices.push(isSketchfabPage(finalUrl)
              ? `That was a Sketchfab model page, not a direct file — queued its ${found.length} preview image(s) instead. The model file itself needs Sketchfab API/auth, so it cannot be fetched from a page link; paste a direct .glb URL if you have one.`
              : `That was a web page, not a direct file — queued ${found.length} heavy image(s) found on it instead.`);
          } else {
            notices.push(isSketchfabPage(finalUrl)
              ? 'That is a Sketchfab model page with no preview images we could read. A direct image/.glb URL is needed — Sketchfab model downloads require their API/auth.'
              : 'That link is a web page with no heavy images we could find. Paste a direct image or .glb URL instead.');
          }
          continue;
        }
        notices.push(kind.kind === 'empty'
          ? `That link returned an empty file, so there is nothing to optimize: ${a.url}`
          : `That link is not an image, model, or web page we can use (${kind.mime || 'unknown type'}): ${a.url}`);
      } catch (e) { notices.push(`Could not fetch ${a.url}: ${e.message}`); }
    }
    if (!created.length) return res.status(400).json({ error: notices.join(' ') || 'no valid public asset URLs', notices });
    await saveSession(s);
    res.status(201).json({ tasks: created, notices });
  });

  app.get('/api/sessions/:id/tasks/next', async (req, res) => {
    const s = await withSession(req, res); if (!s) return;
    const node = authNode(s, req.query.nodeId, req.query.nodeToken);
    if (!node) return res.status(403).json({ error: 'bad node credentials' });
    node.lastSeen = now();
    for (const t of s.tasks) if (t.status === 'claimed' && now() - t.claimedAt > 60000) { t.status = 'pending'; t.claimedBy = null; }
    const task = s.tasks.find(t => t.status === 'pending');
    if (task) { task.status = 'claimed'; task.claimedBy = node.id; task.claimedAt = now(); }
    await saveSession(s);
    res.json({ task: task ?? null });
  });

  app.post('/api/sessions/:id/tasks/:taskId/result', async (req, res) => {
    const s = await withSession(req, res); if (!s) return;
    const node = authNode(s, req.body?.nodeId, req.body?.nodeToken);
    if (!node) return res.status(403).json({ error: 'bad node credentials' });
    const task = s.tasks.find(t => t.id === req.params.taskId);
    if (!task) return res.status(404).json({ error: 'task not found' });
    if (task.claimedBy !== node.id) return res.status(403).json({ error: 'task was not claimed by this node' });
    node.lastSeen = now();
    if (req.body?.error) { task.status = 'failed'; task.error = String(req.body.error).slice(0, 300); node.tasksFailed = (node.tasksFailed ?? 0) + 1; }
    else {
      const r = req.body?.result ?? {};
      if (r.dataUrl && r.dataUrl.length > 10 * 1024 * 1024) return res.status(413).json({ error: 'result too large' });
      task.status = 'done'; task.completedAt = now();
      task.result = {
        originalBytes: r.originalBytes ?? null, optimizedBytes: r.optimizedBytes ?? null,
        width: r.width ?? null, height: r.height ?? null, originalWidth: r.originalWidth ?? null, originalHeight: r.originalHeight ?? null,
        ms: r.ms ?? null, checksum: r.checksum ?? null, note: r.note ?? null,
        dataUrl: typeof r.dataUrl === 'string' && r.dataUrl.startsWith('data:image/') ? r.dataUrl : undefined,
      };
      node.tasksDone += 1;
    }
    await saveSession(s);
    res.json({ ok: true, task: { ...task, result: task.result ? { ...task.result, dataUrl: undefined, hasFile: Boolean(task.result.dataUrl) } : null } });
  });

  app.get('/api/sessions/:id/tasks/:taskId/download', async (req, res) => {
    const s = await withSession(req, res); if (!s) return;
    if (!timingSafeEq(req.query.token, s.hostToken) && !timingSafeEq(req.query.token, s.joinToken)) return res.status(403).json({ error: 'bad token' });
    const task = s.tasks.find(t => t.id === req.params.taskId);
    if (!task?.result?.dataUrl) return res.status(404).json({ error: 'no optimized file for this task' });
    const [meta, b64] = task.result.dataUrl.split(',');
    const mime = /data:([^;]+)/.exec(meta)?.[1] || 'image/webp';
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Disposition', `attachment; filename="optimized-${task.id}.webp"`);
    res.send(Buffer.from(b64, 'base64'));
  });

  // Asset proxy so helper nodes are not blocked by CORS when fetching assets.
  // Content is classified by magic bytes: HTML pages and empty bodies are
  // rejected with a clear error instead of reaching an image decoder.
  app.get('/api/proxy', async (req, res) => {
    const target = safeUrl(String(req.query.url || ''));
    if (!target) return res.status(400).json({ error: 'bad or private URL' });
    try {
      const { res: up, buf, finalUrl } = await fetchCapped(target.href, 15 * 1024 * 1024, 25000);
      if (!up.ok) return res.status(502).json({ error: `upstream ${up.status} for ${finalUrl}` });
      const kind = classifyContent(buf, up.headers.get('content-type'));
      if (kind.kind === 'html') return res.status(415).json({ error: 'That link is a web page, not a direct image/model file. Send it from the dashboard asset field and its preview images will be queued instead.' });
      if (kind.kind === 'empty') return res.status(502).json({ error: 'That link returned an empty file — nothing to optimize.' });
      if (kind.kind === 'other') return res.status(415).json({ error: `That link is not an image or model file (${kind.mime || 'unknown type'}).` });
      res.setHeader('Content-Type', kind.mime || 'application/octet-stream');
      res.setHeader('X-Asset-Type', kind.kind);
      res.setHeader('X-Original-Bytes', String(buf.length));
      res.send(buf);
    } catch (e) { res.status(502).json({ error: e.message }); }
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'unknown api route' }));
  return app;
}
export default createApp();
