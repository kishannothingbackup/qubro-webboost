import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';

// In-memory store: no database, no DATABASE_URL. Sessions live for the
// lifetime of the process (on serverless, the warm instance). This is the
// deliberate simplification over Qubro's Prisma/Postgres setup.
const store = globalThis.__webboostStore ??= { sessions: new Map() };
const id = (n = 8) => crypto.randomBytes(n).toString('hex');
const now = () => Date.now();

function isPrivateHost(hostname) {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h.endsWith('.local') || h === '::1' ||
    /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h) || h === '0.0.0.0';
}
function safeUrl(raw) {
  try {
    const u = new URL(raw);
    if (!['http:', 'https:'].includes(u.protocol) || isPrivateHost(u.hostname)) return null;
    return u;
  } catch { return null; }
}
async function fetchCapped(url, maxBytes, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'user-agent': 'QubroWebBoost/0.1' } });
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`asset too large (${buf.length} bytes, cap ${maxBytes})`);
    return { res, buf };
  } finally { clearTimeout(t); }
}

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '12mb' }));

  const getSession = (req, res) => {
    const s = store.sessions.get(req.params.id);
    if (!s) { res.status(404).json({ error: 'session not found (it may have expired with the server process)' }); return null; }
    return s;
  };
  const publicSession = (s) => ({
    id: s.id, url: s.url, createdAt: s.createdAt,
    nodes: [...s.nodes.values()].map(n => ({ ...n, online: now() - n.lastSeen < 15000 })),
    tasks: s.tasks.map(t => ({ ...t, result: t.result ? { ...t.result, dataUrl: t.result.dataUrl ? '[stored]' : undefined } : undefined })),
  });

  app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'qubro-webboost', store: 'in-memory', sessions: store.sessions.size, time: new Date().toISOString() }));

  app.post('/api/sessions', (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const s = { id: id(6), hostToken: id(16), joinToken: id(16), url, createdAt: now(), nodes: new Map(), tasks: [] };
    store.sessions.set(s.id, s);
    res.status(201).json({ id: s.id, hostToken: s.hostToken, joinToken: s.joinToken, joinPath: `/join/${s.id}.${s.joinToken}`, url: s.url });
  });

  app.get('/api/sessions/:id', (req, res) => {
    const s = getSession(req, res); if (!s) return;
    const token = req.query.token || req.headers['x-token'];
    if (token !== s.hostToken && token !== s.joinToken) return res.status(403).json({ error: 'bad token' });
    res.json(publicSession(s));
  });

  app.post('/api/sessions/:id/join', (req, res) => {
    const s = getSession(req, res); if (!s) return;
    if (req.body?.joinToken !== s.joinToken) return res.status(403).json({ error: 'bad join token' });
    const node = { id: id(6), name: String(req.body?.name || 'Helper device').slice(0, 60), cores: req.body?.cores ?? null, joinedAt: now(), lastSeen: now(), tasksDone: 0 };
    s.nodes.set(node.id, node);
    res.status(201).json({ nodeId: node.id, session: publicSession(s) });
  });

  app.post('/api/sessions/:id/heartbeat', (req, res) => {
    const s = getSession(req, res); if (!s) return;
    const n = s.nodes.get(req.body?.nodeId);
    if (!n) return res.status(404).json({ error: 'node not found' });
    n.lastSeen = now();
    res.json({ ok: true, pending: s.tasks.filter(t => t.status === 'pending').length });
  });

  // Scan a page for heavy graphical assets (images + 3D models).
  app.post('/api/sessions/:id/scan', async (req, res) => {
    const s = getSession(req, res); if (!s) return;
    if (req.body?.hostToken !== s.hostToken) return res.status(403).json({ error: 'bad host token' });
    const target = safeUrl(req.body?.url || s.url);
    if (!target) return res.status(400).json({ error: 'enter a public http(s) website URL' });
    try {
      const { res: page, buf } = await fetchCapped(target.href, 3 * 1024 * 1024);
      const html = buf.toString('utf8');
      const found = new Set();
      const re = /(?:src|href|data-src|poster)\s*=\s*["']([^"']+)["']/gi;
      let m;
      while ((m = re.exec(html)) && found.size < 60) {
        try {
          const u = new URL(m[1], target.href);
          if (/\.(png|jpe?g|webp|avif|gif|glb|gltf)(\?|#|$)/i.test(u.href) && safeUrl(u.href)) found.add(u.href);
        } catch {}
      }
      // srcset entries
      const re2 = /srcset\s*=\s*["']([^"']+)["']/gi;
      while ((m = re2.exec(html)) && found.size < 60) {
        for (const part of m[1].split(',')) {
          const u0 = part.trim().split(/\s+/)[0];
          try { const u = new URL(u0, target.href); if (safeUrl(u.href)) found.add(u.href); } catch {}
        }
      }
      s.url = target.href;
      res.json({ url: target.href, status: page.status, assets: [...found].map(u => ({ url: u, type: /\.(glb|gltf)(\?|#|$)/i.test(u) ? 'glb' : 'image' })) });
    } catch (e) { res.status(502).json({ error: `could not fetch page: ${e.message}` }); }
  });

  app.post('/api/sessions/:id/tasks', (req, res) => {
    const s = getSession(req, res); if (!s) return;
    if (req.body?.hostToken !== s.hostToken) return res.status(403).json({ error: 'bad host token' });
    const assets = Array.isArray(req.body?.assets) ? req.body.assets : [{ url: req.body?.assetUrl, type: req.body?.type }];
    const created = [];
    for (const a of assets.slice(0, 30)) {
      if (!a?.url || !safeUrl(a.url)) continue;
      const task = {
        id: id(6), type: a.type === 'glb' ? 'glb' : a.type === 'prefetch' ? 'prefetch' : 'image',
        assetUrl: a.url, targetWidth: Math.min(2560, Math.max(320, Number(req.body?.targetWidth) || 1080)),
        status: 'pending', createdAt: now(), claimedBy: null, result: null, error: null,
      };
      s.tasks.push(task); created.push(task);
    }
    if (!created.length) return res.status(400).json({ error: 'no valid public asset URLs' });
    res.status(201).json({ tasks: created });
  });

  app.get('/api/sessions/:id/tasks/next', (req, res) => {
    const s = getSession(req, res); if (!s) return;
    const node = s.nodes.get(req.query.nodeId);
    if (!node) return res.status(404).json({ error: 'node not found' });
    node.lastSeen = now();
    // Requeue stale claims (>60s)
    for (const t of s.tasks) if (t.status === 'claimed' && now() - t.claimedAt > 60000) { t.status = 'pending'; t.claimedBy = null; }
    const task = s.tasks.find(t => t.status === 'pending');
    if (!task) return res.json({ task: null });
    task.status = 'claimed'; task.claimedBy = node.id; task.claimedAt = now();
    res.json({ task });
  });

  app.post('/api/sessions/:id/tasks/:taskId/result', (req, res) => {
    const s = getSession(req, res); if (!s) return;
    const task = s.tasks.find(t => t.id === req.params.taskId);
    if (!task) return res.status(404).json({ error: 'task not found' });
    const node = s.nodes.get(req.body?.nodeId);
    if (req.body?.error) { task.status = 'failed'; task.error = String(req.body.error).slice(0, 300); }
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
      if (node) node.tasksDone += 1;
    }
    res.json({ ok: true, task: { ...task, result: task.result ? { ...task.result, dataUrl: task.result.dataUrl ? '[stored]' : undefined } : null } });
  });

  app.get('/api/sessions/:id/tasks/:taskId/download', (req, res) => {
    const s = getSession(req, res); if (!s) return;
    if (req.query.token !== s.hostToken && req.query.token !== s.joinToken) return res.status(403).json({ error: 'bad token' });
    const task = s.tasks.find(t => t.id === req.params.taskId);
    if (!task?.result?.dataUrl) return res.status(404).json({ error: 'no optimized file for this task' });
    const [meta, b64] = task.result.dataUrl.split(',');
    const mime = /data:([^;]+)/.exec(meta)?.[1] || 'image/webp';
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Disposition', `attachment; filename="optimized-${task.id}.webp"`);
    res.send(Buffer.from(b64, 'base64'));
  });

  // Asset proxy so helper nodes are not blocked by CORS when fetching assets.
  app.get('/api/proxy', async (req, res) => {
    const target = safeUrl(String(req.query.url || ''));
    if (!target) return res.status(400).json({ error: 'bad or private URL' });
    try {
      const { res: up, buf } = await fetchCapped(target.href, 15 * 1024 * 1024, 25000);
      if (!up.ok) return res.status(502).json({ error: `upstream ${up.status}` });
      res.setHeader('Content-Type', up.headers.get('content-type') || 'application/octet-stream');
      res.setHeader('X-Original-Bytes', String(buf.length));
      res.send(buf);
    } catch (e) { res.status(502).json({ error: e.message }); }
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'unknown api route' }));
  return app;
}
export default createApp();
