import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Button } from './components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './components/ui/card';
import { Badge } from './components/ui/badge';
import { Icon, LogoTile } from './components/common/Icon';

const API = (import.meta.env.VITE_API_URL as string | undefined) ?? '';
type Task = { id: string; type: string; assetUrl: string; targetWidth: number; status: string; error?: string;
  result?: { originalBytes?: number; optimizedBytes?: number; width?: number; height?: number; originalWidth?: number; originalHeight?: number; ms?: number; note?: string; hasFile?: boolean } };
type NodeT = { id: string; name: string; cores?: number; online: boolean; tasksDone: number; tasksFailed?: number };
type Session = { id: string; url: string; nodes: NodeT[]; tasks: Task[] };
type Asset = { url: string; type: string };

async function api(path: string, opts?: RequestInit) {
  const r = await fetch(API + path, { headers: { 'content-type': 'application/json' }, ...opts });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `request failed (${r.status})`);
  return data;
}
const kb = (n?: number | null) => n == null ? '—' : n > 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${Math.round(n / 1024)} KB`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const validUrl = (v: string) => { try { const u = new URL(v); return ['http:', 'https:'].includes(u.protocol); } catch { return false; } };

function Shell({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-surface font-body text-on-surface">
      <header className="sticky top-0 z-40 border-b border-outline-variant bg-surface">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 lg:px-6">
          <a href="/" className="flex items-center gap-3"><LogoTile /><span className="font-label text-label-lg tracking-wide">QUBRO <span className="text-on-surface-variant">WEBBOOST</span></span></a>
          {right}
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6 lg:px-6">{children}</main>
    </div>
  );
}

function Host() {
  const [url, setUrl] = useState('');
  const [session, setSession] = useState<Session | null>(null);
  const [tokens, setTokens] = useState<{ hostToken: string; joinToken: string } | null>(null);
  const [qr, setQr] = useState('');
  const [assets, setAssets] = useState<Asset[]>([]);
  const [manual, setManual] = useState('');
  const [width, setWidth] = useState(1080);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');
  const copy = async (label: string, text: string) => { try { await navigator.clipboard.writeText(text); setCopied(label); setTimeout(() => setCopied(''), 2000); } catch { setMsg(`Copy failed — select and copy manually: ${text}`); } };
  // Restore a previous host session after a page refresh.
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('webboost-session') || 'null');
      if (!saved?.id || !saved?.hostToken || !saved?.joinToken) return;
      setTokens({ hostToken: saved.hostToken, joinToken: saved.joinToken });
      setSession({ id: saved.id, url: saved.url || '', nodes: [], tasks: [] });
      if (saved.url) setUrl(saved.url);
      QRCode.toDataURL(`${location.origin}${saved.joinPath || `/join/${saved.id}.${saved.joinToken}`}`, { width: 280, margin: 1 }).then(setQr).catch(() => {});
      api(`/api/sessions/${saved.id}?token=${saved.hostToken}`).then(setSession).catch(() => { localStorage.removeItem('webboost-session'); setSession(null); setTokens(null); setQr(''); setMsg('Your previous session has expired. Create a new one.'); });
    } catch {}
  }, []);

  const refresh = useCallback(async () => {
    if (!session || !tokens) return;
    try { setSession(await api(`/api/sessions/${session.id}?token=${tokens.hostToken}`)); } catch {}
  }, [session?.id, tokens]);
  useEffect(() => { const t = setInterval(refresh, 2500); return () => clearInterval(t); }, [refresh]);

  async function create() {
    if (!validUrl(url.trim())) { setMsg('Enter a valid public website URL first, e.g. https://example.com/heavy-page'); return; }
    setBusy(true); setMsg('');
    try {
      const s = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ url }) });
      setTokens({ hostToken: s.hostToken, joinToken: s.joinToken });
      setSession({ id: s.id, url: s.url, nodes: [], tasks: [] });
      setQr(await QRCode.toDataURL(`${location.origin}${s.joinPath}`, { width: 280, margin: 1 }));
      localStorage.setItem('webboost-session', JSON.stringify({ id: s.id, hostToken: s.hostToken, joinToken: s.joinToken, joinPath: s.joinPath, url: s.url }));
      setMsg('Session created. Scan the QR with a helper phone or laptop, then scan the site for heavy assets.');
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  async function scan() {
    if (!session || !tokens) return;
    if (!validUrl(url.trim())) { setMsg('Enter a valid public website URL to scan.'); return; }
    setBusy(true); setMsg('Scanning page for heavy images and 3D models…');
    try {
      const r = await api(`/api/sessions/${session.id}/scan`, { method: 'POST', body: JSON.stringify({ hostToken: tokens.hostToken, url }) });
      setAssets(r.assets); setMsg([r.note, r.assets.length ? `Found ${r.assets.length} graphical assets.` : 'No image/model assets found in the page HTML. Add asset URLs manually below.'].filter(Boolean).join(' '));
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  async function dispatch(list: Asset[]) {
    if (!session || !tokens || !list.length) return; setBusy(true);
    try {
      const r = await api(`/api/sessions/${session.id}/tasks`, { method: 'POST', body: JSON.stringify({ hostToken: tokens.hostToken, assets: list, targetWidth: width }) });
      const online = session.nodes.filter(n => n.online).length;
      const sent = r.tasks?.length ?? list.length;
      const base = online ? `Sent ${plural(sent, 'task')} to ${plural(online, 'helper')}. Keep this tab open and watch results arrive.` : `Sent ${plural(sent, 'task')}, but no helper is online yet — tasks will wait until a helper scans the QR and joins.`;
      setMsg([...(r.notices ?? []), base].join(' '));
      await refresh();
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }

  const done = session?.tasks.filter(t => t.status === 'done') ?? [];
  const saved = done.reduce((a, t) => a + Math.max(0, (t.result?.originalBytes ?? 0) - (t.result?.optimizedBytes ?? 0)), 0);
  return (
    <Shell right={<Badge variant="muted">{session ? plural(session.nodes.filter(n => n.online).length, 'helper') + ' online' : 'No session'}</Badge>}>
      <div className="mb-6">
        <h1 className="text-3xl font-semibold tracking-tight">Your network is your supercomputer — for the web.</h1>
        <p className="mt-2 max-w-3xl text-on-surface-variant">Heavy graphical sites lag on phones mostly because of oversized images and 3D models. Qubro WebBoost pairs helper devices by QR and offloads decoding, resizing and re-encoding those assets to mobile size, so the phone downloads and renders far less.</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader><CardTitle>1 · Website & session</CardTitle><CardDescription>Enter a graphical website, create a session, pair helpers by QR.</CardDescription></CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://example.com/heavy-page" className="h-10 flex-1 rounded-md border border-outline-variant bg-surface-container px-3 text-sm outline-none focus:border-outline" />
              <Button onClick={create} disabled={busy}>Create session</Button>
              <Button variant="secondary" onClick={scan} disabled={busy || !session}>Scan assets</Button>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-sm text-on-surface-variant">
              <label>Mobile target width <input type="number" value={width} min={320} max={2560} onChange={e => setWidth(Number(e.target.value))} className="ml-1 h-8 w-24 rounded-md border border-outline-variant px-2" /> px</label>
              <button className="underline" onClick={() => { setManual('https://picsum.photos/2400/1600'); setMsg('Demo heavy image filled in below. Create a session, pair a helper, then Send to helpers.'); }}>Use a demo heavy image</button>
            </div>
            {msg && <p className="rounded-md bg-surface-container-low px-3 py-2 text-sm">{msg}</p>}
            {assets.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between"><span className="text-sm font-medium">{assets.length} assets found</span>
                <Button size="sm" onClick={() => dispatch(assets)} disabled={busy}>Optimize all on helpers</Button></div>
                <ul className="max-h-48 space-y-1 overflow-auto text-xs text-on-surface-variant">
                  {assets.map(a => <li key={a.url} className="flex justify-between gap-2"><span className="truncate">{a.url}</span><Badge variant="muted">{a.type}</Badge></li>)}
                </ul>
              </div>
            )}
            <div className="flex flex-col gap-2 sm:flex-row">
              <input value={manual} onChange={e => setManual(e.target.value)} placeholder="…or paste a heavy image / .glb URL, or a model page link (e.g. Sketchfab)" className="h-10 flex-1 rounded-md border border-outline-variant bg-surface-container px-3 text-sm outline-none" />
              <Button variant="secondary" disabled={busy || !session || !manual} onClick={() => dispatch([{ url: manual.trim(), type: 'auto' }])}>Send to helpers</Button>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>2 · Pair helper devices</CardTitle><CardDescription>Phones or laptops scan and become compute nodes. No install, no account.</CardDescription></CardHeader>
          <CardContent className="flex flex-col items-center gap-3">
            {qr ? <img src={qr} alt="Join QR code" className="h-56 w-56 rounded-lg border border-outline-variant" /> : <div className="flex h-56 w-56 items-center justify-center rounded-lg border border-dashed border-outline-variant text-sm text-on-surface-variant">Create a session first</div>}
            {session && tokens && (
              <div className="w-full space-y-2 text-xs">
                <code className="block break-all text-center text-on-surface-variant">{location.origin}/join/{session.id}.{tokens.joinToken}</code>
                <Button size="sm" variant="secondary" className="w-full" onClick={() => copy('link', `${location.origin}/join/${session.id}.${tokens.joinToken}`)}>{copied === 'link' ? 'Copied' : 'Copy join link'}</Button>
                <div className="rounded-md bg-surface-container-low p-2">
                  <p className="mb-1 font-medium">Chrome extension pairing</p>
                  <div className="flex items-center justify-between gap-2"><span className="truncate">Session ID: <code>{session.id}</code></span><button className="underline" onClick={() => copy('id', session.id)}>{copied === 'id' ? 'Copied' : 'Copy'}</button></div>
                  <div className="flex items-center justify-between gap-2"><span className="truncate">Host token: <code>{tokens.hostToken}</code></span><button className="underline" onClick={() => copy('token', tokens.hostToken)}>{copied === 'token' ? 'Copied' : 'Copy'}</button></div>
                  <p className="mt-1 text-on-surface-variant">Backend URL: <code>{location.origin}</code></p>
                </div>
              </div>
            )}
            <div className="w-full space-y-1 text-sm">
              {session?.nodes.map(n => <div key={n.id} className="flex justify-between"><span><Icon name="smartphone" className="mr-1 text-[16px]" />{n.name}</span><Badge variant={n.online ? "success" : "muted"}>{n.online ? 'online' : 'offline'} · {n.tasksDone} done{(n.tasksFailed ?? 0) > 0 ? ` · ${n.tasksFailed} failed` : ''}</Badge></div>)}
              {session && !session.nodes.length && <p className="text-on-surface-variant">Waiting for the first helper…</p>}
            </div>
          </CardContent>
        </Card>
      </div>
      <Card className="mt-4">
        <CardHeader><CardTitle>3 · Results</CardTitle><CardDescription>{done.length} optimized · {kb(saved)} saved so far. Download the mobile-sized WebP or let the Chrome extension swap it in automatically.</CardDescription></CardHeader>
        <CardContent>
          {!session?.tasks.length && <p className="text-sm text-on-surface-variant">No tasks yet.</p>}
          <div className="space-y-2">
            {session?.tasks.map(t => (
              <div key={t.id} className="flex flex-col gap-2 rounded-lg border border-outline-variant p-3 sm:flex-row sm:items-center">
                {t.status === 'done' && t.result?.hasFile && tokens ? <img src={`/api/sessions/${session.id}/tasks/${t.id}/download?token=${tokens.hostToken}`} alt="" className="h-16 w-24 rounded object-cover" onError={e => (e.currentTarget.style.display = 'none')} /> : <div className="flex h-16 w-24 items-center justify-center rounded bg-surface-container-low text-xs">{t.type}</div>}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{t.assetUrl}</div>
                  <div className="text-xs text-on-surface-variant">
                    {t.status}{t.error ? ` — ${t.error}` : ''}{t.result ? ` · ${kb(t.result.originalBytes)} → ${kb(t.result.optimizedBytes)} · ${t.result.originalWidth ?? '?'}×${t.result.originalHeight ?? '?'} → ${t.result.width ?? '?'}×${t.result.height ?? '?'} · ${t.result.ms ?? '?'} ms on helper${t.result.note ? ` · ${t.result.note}` : ''}` : ''}
                  </div>
                </div>
                {t.status === 'done' && t.result?.hasFile && tokens && <a className="text-sm underline" href={`/api/sessions/${session.id}/tasks/${t.id}/download?token=${tokens.hostToken}`}>Download WebP</a>}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
      <p className="mt-4 text-xs text-on-surface-variant">Honest limit: a website's own rendering/JavaScript cannot be magically offloaded. WebBoost offloads the heavy graphical asset work — decode, resize, re-encode, model inspection, prefetch — and the Chrome extension (in the repo's <code>extension/</code> folder, load unpacked) swaps optimized assets into pages you browse.</p>
    </Shell>
  );
}

async function runTask(task: Task) {
  const started = performance.now();
  const res = await fetch(`${API}/api/proxy?url=${encodeURIComponent(task.assetUrl)}`);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Could not fetch that asset (proxy ${res.status}).`);
  const blob = await res.blob();
  const originalBytes = blob.size;
  if (!originalBytes) throw new Error('That link returned an empty file — nothing to optimize.');
  const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const headText = new TextDecoder().decode(head).trimStart().toLowerCase();
  const isHtml = headText.startsWith('<!doctype') || headText.startsWith('<html') || (res.headers.get('content-type') || '').includes('text/html');
  if (isHtml) throw new Error('That link is a web page, not a direct image/model file. Send it from the dashboard asset field and its preview images will be queued instead.');
  const isGlb = headText.startsWith('gltf');
  const isImage = (head[0] === 0xff && head[1] === 0xd8) || (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) ||
    headText.startsWith('gif8') || (headText.startsWith('riff') && new TextDecoder().decode(head.slice(8, 12)) === 'WEBP') ||
    (res.headers.get('content-type') || '').startsWith('image/');
  if (task.type === 'glb' || isGlb) {
    if (!isGlb) throw new Error('That link is not a GLB model file. Paste a direct .glb URL — model page links cannot be downloaded without the site\'s API/auth.');
    const buf = await blob.arrayBuffer();
    const view = new DataView(buf);
    let note = 'GLB inspected';
    try {
      const jsonLen = view.getUint32(12, true);
      const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
      const verts = (json.accessors ?? []).filter((a: any) => a.type === 'VEC3').reduce((s: number, a: any) => s + (a.count ?? 0), 0);
      note = `GLB: ${json.meshes?.length ?? 0} meshes, ~${verts.toLocaleString()} vertices, ${(json.images?.length ?? 0)} embedded images`;
    } catch {}
    return { originalBytes, optimizedBytes: originalBytes, ms: Math.round(performance.now() - started), note };
  }
  if (task.type === 'prefetch') return { originalBytes, optimizedBytes: originalBytes, ms: Math.round(performance.now() - started), note: 'prefetched & measured' };
  if (!isImage) throw new Error('That link is not an image file we can decode. Paste a direct image URL, or a page link and its preview images will be queued.');
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(blob); }
  catch { throw new Error('This helper could not decode that image (unsupported or corrupt file). Try a direct JPG/PNG/WebP URL.'); }
  const scale = Math.min(1, task.targetWidth / bitmap.width);
  const w = Math.max(1, Math.round(bitmap.width * scale)), h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
  const out: Blob = await new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('WebP encode failed on this helper.')), 'image/webp', 0.82));
  const dataUrl: string = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = reject; r.readAsDataURL(out); });
  return { originalBytes, optimizedBytes: out.size, originalWidth: bitmap.width, originalHeight: bitmap.height, width: w, height: h, ms: Math.round(performance.now() - started), dataUrl };
}

function Join({ sessionId, joinToken }: { sessionId: string; joinToken: string }) {
  const [status, setStatus] = useState('Joining session…');
  const [done, setDone] = useState(0);
  const nodeRef = useRef<string>('');
  const nodeTokenRef = useRef<string>('');
  useEffect(() => {
    let stop = false;
    (async () => {
      try {
        const name = /Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'Helper phone' : 'Helper computer';
        const r = await api(`/api/sessions/${sessionId}/join`, { method: 'POST', body: JSON.stringify({ joinToken, name, cores: navigator.hardwareConcurrency }) });
        nodeRef.current = r.nodeId; nodeTokenRef.current = r.nodeToken;
        setStatus('Connected. This device is now a compute node — keep this tab open.');
        while (!stop) {
          try {
            const { task } = await api(`/api/sessions/${sessionId}/tasks/next?nodeId=${nodeRef.current}&nodeToken=${nodeTokenRef.current}`);
            if (!task) { await new Promise(r2 => setTimeout(r2, 2000)); continue; }
            setStatus(`Working: ${task.type} ${task.assetUrl.slice(0, 60)}…`);
            try {
              const result = await runTask(task);
              await api(`/api/sessions/${sessionId}/tasks/${task.id}/result`, { method: 'POST', body: JSON.stringify({ nodeId: nodeRef.current, nodeToken: nodeTokenRef.current, result }) });
              setDone(d => d + 1); setStatus('Task done. Waiting for the next one…');
            } catch (e: any) {
              await api(`/api/sessions/${sessionId}/tasks/${task.id}/result`, { method: 'POST', body: JSON.stringify({ nodeId: nodeRef.current, nodeToken: nodeTokenRef.current, error: e.message }) }).catch(() => {});
              setStatus(`Task failed: ${e.message}`);
            }
          } catch (e: any) { setStatus(e.message); await new Promise(r2 => setTimeout(r2, 3000)); }
        }
      } catch (e: any) { setStatus(e.message); }
    })();
    return () => { stop = true; };
  }, [sessionId, joinToken]);
  return (
    <Shell right={<Badge>{plural(done, 'task')} done</Badge>}>
      <Card className="mx-auto max-w-xl">
        <CardHeader><CardTitle>Helper node</CardTitle><CardDescription>Your device is lending its CPU to shrink heavy website graphics for a phone.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <p className="rounded-md bg-surface-container-low px-3 py-2 text-sm">{status}</p>
          <p className="text-sm text-on-surface-variant">Session <code>{sessionId}</code> · {navigator.hardwareConcurrency ?? '?'} cores reported. Nothing is installed and no files are kept on this device.</p>
        </CardContent>
      </Card>
    </Shell>
  );
}

export default function App() {
  const m = location.pathname.match(/^\/join\/([^.]+)\.(.+)$/);
  if (m) return <Join sessionId={m[1]} joinToken={m[2]} />;
  return <Host />;
}
