import express from 'express';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type MixStyle = 'BASS_SWAP' | 'FILTER_SWEEP' | 'ECHO_OUT' | 'STEM_DROP' | 'ENERGY';

interface DeckSummary {
  id: 'A' | 'B';
  title: string;
  bpm: number;
  camelotKey: string;
  currentTime: number;
  duration: number;
}

interface AiMixResponse {
  style: MixStyle;
  transitionBars: 4 | 8 | 16;
  bassSwapPoint: number;
  filterArc: number;
  targetBpm: number;
  reasonRu: string;
  reasonEn: string;
  source: 'gemini' | 'dsp';
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeDeck(raw: unknown, fallbackId: 'A' | 'B'): DeckSummary {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    id: obj.id === 'B' ? 'B' : fallbackId,
    title: String(obj.title ?? `Deck ${fallbackId}`).slice(0, 80),
    bpm: clampNum(obj.bpm, 60, 200, 124),
    camelotKey: String(obj.camelotKey ?? '8A').slice(0, 6),
    currentTime: clampNum(obj.currentTime, 0, 7200, 0),
    duration: clampNum(obj.duration, 1, 7200, 180),
  };
}

function buildDspFallbackPlan(from: DeckSummary, to: DeckSummary): AiMixResponse {
  const bpmDiff = Math.abs(from.bpm - to.bpm);
  const style: MixStyle = bpmDiff > 9 ? 'ECHO_OUT' : bpmDiff > 4.5 ? 'FILTER_SWEEP' : 'BASS_SWAP';
  const transitionBars: 4 | 8 | 16 = bpmDiff > 9 ? 4 : 8;
  const targetBpm = Number((from.bpm + Math.max(-6, Math.min(6, to.bpm - from.bpm))).toFixed(1));
  return {
    style,
    transitionBars,
    bassSwapPoint: 0.5,
    filterArc: style === 'FILTER_SWEEP' ? 0.65 : 0.22,
    targetBpm,
    reasonRu: `ИИ-DSP: ${style.replace('_', ' ')} · ${transitionBars} тактов`,
    reasonEn: `AI-DSP: ${style.replace('_', ' ')} · ${transitionBars} bars`,
    source: 'dsp',
  };
}

async function computeGeminiMixPlan(from: DeckSummary, to: DeckSummary): Promise<AiMixResponse> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim().length < 8) return buildDspFallbackPlan(from, to);

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Direct a smooth DJ transition from Deck ${from.id} ("${from.title}", ${from.bpm} BPM, ${from.camelotKey}) to Deck ${to.id} ("${to.title}", ${to.bpm} BPM, ${to.camelotKey}). Return strict JSON.`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            style: { type: Type.STRING, enum: ['BASS_SWAP', 'FILTER_SWEEP', 'ECHO_OUT', 'STEM_DROP', 'ENERGY'] },
            transitionBars: { type: Type.INTEGER },
            bassSwapPoint: { type: Type.NUMBER },
            filterArc: { type: Type.NUMBER },
            targetBpm: { type: Type.NUMBER },
            reasonRu: { type: Type.STRING },
            reasonEn: { type: Type.STRING },
          },
          required: ['style', 'transitionBars', 'bassSwapPoint', 'filterArc', 'targetBpm', 'reasonRu', 'reasonEn'],
        },
      },
    });
    if (!response.text) return buildDspFallbackPlan(from, to);
    const parsed = JSON.parse(response.text) as Record<string, unknown>;
    const rawBars = Number(parsed.transitionBars);
    const transitionBars: 4 | 8 | 16 = rawBars <= 4 ? 4 : rawBars >= 14 ? 16 : 8;
    return {
      style: (['BASS_SWAP', 'FILTER_SWEEP', 'ECHO_OUT', 'STEM_DROP', 'ENERGY'].includes(String(parsed.style))
        ? parsed.style
        : 'BASS_SWAP') as MixStyle,
      transitionBars,
      bassSwapPoint: Number(clampNum(parsed.bassSwapPoint, 0.36, 0.64, 0.5).toFixed(2)),
      filterArc: Number(clampNum(parsed.filterArc, 0, 0.85, 0.25).toFixed(2)),
      targetBpm: Number(clampNum(parsed.targetBpm, Math.max(70, from.bpm - 8), Math.min(190, from.bpm + 8), to.bpm).toFixed(1)),
      reasonRu: String(parsed.reasonRu ?? `ИИ-Сводка · ${transitionBars} тактов`).slice(0, 72),
      reasonEn: String(parsed.reasonEn ?? `AI Mix · ${transitionBars} bars`).slice(0, 72),
      source: 'gemini',
    };
  } catch {
    return buildDspFallbackPlan(from, to);
  }
}

async function startServer(): Promise<void> {
  const app = express();
  const port = Number(process.env.PORT) || 3000;
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, aiDirector: Boolean(process.env.GEMINI_API_KEY) });
  });

  app.post('/api/ai-mix', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const plan = await computeGeminiMixPlan(sanitizeDeck(body.fromDeck, 'A'), sanitizeDeck(body.toDeck, 'B'));
      res.json(plan);
    } catch {
      res.status(400).json({ error: 'Invalid AI mix payload' });
    }
  });

  const MAX_AUDIO_PROXY_BYTES = 40 * 1024 * 1024;
  const AUDIUS_ID_RE = /^[a-zA-Z0-9_-]{3,40}$/;
  const ALLOWED_OEMBED_HOSTS = new Set([
    'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be',
    'soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com',
  ]);
  const AUDIO_URL_EXT_RE = /\.(wav|wave|mp3|flac|m4a|aac|ogg|opus|aiff|aif|webm)(\?|$)/i;

  function isPrivateOrReservedIp(ip: string): boolean {
    const clean = ip.replace(/^::ffff:/i, '');
    if (net.isIPv4(clean)) {
      const parts = clean.split('.').map(Number);
      if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) return true;
      const [a, b] = parts as [number, number, number, number];
      return (
        a === 0 || a === 10 || a === 127 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        a >= 224
      );
    }
    if (net.isIPv6(clean)) {
      const low = clean.toLowerCase();
      return low === '::' || low === '::1' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe8') || low.startsWith('fe9') || low.startsWith('fea') || low.startsWith('feb') || low.startsWith('ff');
    }
    return true;
  }

  async function validatePublicHttpsUrl(raw: string): Promise<URL> {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') throw new Error('Only HTTPS URLs are permitted');
    if (parsed.username || parsed.password) throw new Error('Credentials in URL are not permitted');
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
      throw new Error('Blocked host');
    }
    if (net.isIP(host)) {
      if (isPrivateOrReservedIp(host)) throw new Error('Blocked IP');
      return parsed;
    }
    const resolved = await dns.lookup(host, { all: true, verbatim: true });
    if (!resolved.length || resolved.some((r) => isPrivateOrReservedIp(r.address))) {
      throw new Error('Blocked private network address');
    }
    return parsed;
  }

  async function fetchPublicHttpsWithRedirects(initialUrl: string, maxHops = 3): Promise<Response> {
    let current = initialUrl;
    for (let hop = 0; hop <= maxHops; hop++) {
      const safeUrl = await validatePublicHttpsUrl(current);
      const upstream = await fetch(safeUrl.toString(), {
        redirect: 'manual',
        headers: { 'User-Agent': 'ARTSS-DJ-Creator/1.0' },
        signal: AbortSignal.timeout(15000),
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        const loc = upstream.headers.get('location');
        if (!loc) throw new Error('Empty redirect');
        current = new URL(loc, safeUrl).toString();
        continue;
      }
      return upstream;
    }
    throw new Error('Too many redirects');
  }

  async function pipeLimitedAudioResponse(upstream: Response, res: express.Response, fallbackMime: string): Promise<void> {
    const body = upstream.body;
    if (!body) {
      res.status(502).json({ error: 'Empty audio response' });
      return;
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_AUDIO_PROXY_BYTES) {
          await reader.cancel();
          res.status(413).json({ error: 'Audio exceeds 40 MB limit' });
          return;
        }
        chunks.push(value);
      }
    }
    res.setHeader('Content-Type', upstream.headers.get('content-type') || fallbackMime);
    res.send(Buffer.concat(chunks, total));
  }

  app.get('/api/music/audius', async (req, res) => {
    try {
      const q = String(req.query.q ?? '').trim().slice(0, 80);
      const url = q
        ? `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=ARTSS_DJ_CREATOR`
        : 'https://discoveryprovider.audius.co/v1/tracks/trending?genre=Electronic&time=week&app_name=ARTSS_DJ_CREATOR';
      const upstream = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (!upstream.ok) return void res.json({ tracks: [] });
      const payload = (await upstream.json()) as { data?: Array<Record<string, unknown>> };
      const tracks = (Array.isArray(payload.data) ? payload.data : [])
        .filter((i) => typeof i.id === 'string' && AUDIUS_ID_RE.test(i.id))
        .slice(0, 18)
        .map((i) => {
          const id = String(i.id);
          const u = (i.user && typeof i.user === 'object' ? i.user : {}) as Record<string, unknown>;
          return {
            id,
            title: String(i.title ?? 'Untitled').slice(0, 96),
            artist: String(u.name ?? u.handle ?? 'Audius').slice(0, 72),
            durationSec: clampNum(i.duration, 0, 7200, 0),
            genre: String(i.genre ?? 'Electronic').slice(0, 32),
            artworkUrl: null,
            streamUrl: `/api/music/audius-stream/${encodeURIComponent(id)}`,
          };
        });
      res.json({ tracks });
    } catch {
      res.json({ tracks: [] });
    }
  });

  app.get('/api/music/audius-stream/:id', async (req, res) => {
    try {
      const id = String(req.params.id ?? '');
      if (!AUDIUS_ID_RE.test(id)) return void res.status(400).json({ error: 'Invalid ID' });
      const upstream = await fetchPublicHttpsWithRedirects(
        `https://discoveryprovider.audius.co/v1/tracks/${encodeURIComponent(id)}/stream?app_name=ARTSS_DJ_CREATOR`
      );
      if (!upstream.ok) return void res.status(502).json({ error: 'Stream unavailable' });
      await pipeLimitedAudioResponse(upstream, res, 'audio/mpeg');
    } catch {
      res.status(502).json({ error: 'Failed to load stream' });
    }
  });

  app.get('/api/music/oembed', async (req, res) => {
    try {
      const parsed = new URL(String(req.query.url ?? '').trim());
      const host = parsed.hostname.toLowerCase();
      if (!ALLOWED_OEMBED_HOSTS.has(host)) return void res.status(400).json({ error: 'Unsupported host' });
      if (host.includes('youtube.com') || host === 'youtu.be') {
        const vid = host === 'youtu.be' ? parsed.pathname.slice(1).split('/')[0] : parsed.searchParams.get('v') || '';
        if (!/^[a-zA-Z0-9_-]{11}$/.test(vid)) return void res.status(400).json({ error: 'Invalid YouTube ID' });
        const canonicalUrl = `https://www.youtube.com/watch?v=${vid}`;
        let title = `YouTube · ${vid}`;
        try {
          const oe = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`, { signal: AbortSignal.timeout(7000) });
          if (oe.ok) {
            const m = (await oe.json()) as Record<string, unknown>;
            if (typeof m.title === 'string') title = m.title.slice(0, 110);
          }
        } catch {
          // fallback
        }
        return void res.json({ provider: 'youtube', title, author: 'YouTube', thumbnailUrl: null, canonicalUrl, videoId: vid });
      }
      const canonicalUrl = `https://soundcloud.com${parsed.pathname}`;
      res.json({ provider: 'soundcloud', title: parsed.pathname.split('/').filter(Boolean).pop() || 'SoundCloud', author: 'SoundCloud', thumbnailUrl: null, canonicalUrl });
    } catch {
      res.status(400).json({ error: 'Invalid URL' });
    }
  });

  app.get('/api/music/proxy', async (req, res) => {
    try {
      const rawUrl = String(req.query.url ?? '').trim();
      const upstream = await fetchPublicHttpsWithRedirects(rawUrl, 3);
      if (!upstream.ok) return void res.status(502).json({ error: 'Upstream error' });
      const ct = (upstream.headers.get('content-type') || '').toLowerCase();
      if (!ct.startsWith('audio/') && !ct.includes('octet-stream') && !AUDIO_URL_EXT_RE.test(rawUrl)) {
        return void res.status(415).json({ error: 'Unsupported media type' });
      }
      await pipeLimitedAudioResponse(upstream, res, ct.startsWith('audio/') ? ct : 'audio/mpeg');
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Blocked URL' });
    }
  });

  app.get('/api/music/youtube', async (req, res) => {
    try {
      const q = String(req.query.q ?? '').trim().slice(0, 90) || 'house dj mix';
      const upstream = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=EgIQAQ%253D%253D`, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(9000),
      });
      if (!upstream.ok) return void res.json({ items: [] });
      const html = await upstream.text();
      const m = html.indexOf('var ytInitialData = ');
      if (m < 0) return void res.json({ items: [] });
      const rest = html.slice(m + 20);
      const end = rest.indexOf(';</script>');
      if (end < 0) return void res.json({ items: [] });
      const data = JSON.parse(rest.slice(0, end)) as unknown;
      const items: Array<Record<string, unknown>> = [];
      const seen = new Set<string>();
      const walk = (n: unknown, d: number) => {
        if (!n || typeof n !== 'object' || d > 14 || items.length >= 14) return;
        if (Array.isArray(n)) return void n.forEach((c) => walk(c, d + 1));
        const r = n as Record<string, unknown>;
        if (r.videoRenderer && typeof r.videoRenderer === 'object') {
          const vr = r.videoRenderer as Record<string, unknown>;
          const vid = typeof vr.videoId === 'string' ? vr.videoId : '';
          if (/^[a-zA-Z0-9_-]{11}$/.test(vid) && !seen.has(vid)) {
            seen.add(vid);
            const titleRuns = (vr.title as { runs?: Array<{ text?: string }> } | undefined)?.runs;
            const ownerRuns = (vr.ownerText as { runs?: Array<{ text?: string }> } | undefined)?.runs;
            items.push({
              provider: 'youtube',
              videoId: vid,
              title: (titleRuns?.map((x) => x.text ?? '').join('') || `YouTube ${vid}`).slice(0, 100),
              author: (ownerRuns?.[0]?.text || 'YouTube').slice(0, 64),
              durationLabel: String((vr.lengthText as { simpleText?: string } | undefined)?.simpleText || 'LIVE').slice(0, 12),
              thumbnailUrl: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
              canonicalUrl: `https://www.youtube.com/watch?v=${vid}`,
            });
          }
        }
        Object.values(r).forEach((v) => walk(v, d + 1));
      };
      walk(data, 0);
      res.json({ items });
    } catch {
      res.json({ items: [] });
    }
  });

  app.get('/api/music/soundcloud', async (req, res) => {
    try {
      const q = String(req.query.q ?? '').trim().slice(0, 90) || 'tech house';
      const upstream = await fetch(`https://soundcloud.com/search/sounds?q=${encodeURIComponent(q)}`, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(9000),
      });
      if (!upstream.ok) return void res.json({ items: [] });
      const html = await upstream.text();
      const items: Array<Record<string, unknown>> = [];
      const seen = new Set<string>();
      const re = /<a[^>]+href="(\/[a-zA-Z0-9_-]{2,48}\/[a-zA-Z0-9_-]{2,80})"[^>]*>([^<]{2,110})<\/a>/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(html)) !== null && items.length < 14) {
        const segs = match[1]!.split('/').filter(Boolean);
        if (segs.length !== 2) continue;
        const [artist, slug] = segs as [string, string];
        if (['search', 'discover', 'charts', 'terms-of-use', 'pages', 'people', 'tags'].includes(artist.toLowerCase())) continue;
        const canonicalUrl = `https://soundcloud.com/${artist}/${slug}`;
        if (seen.has(canonicalUrl)) continue;
        seen.add(canonicalUrl);
        items.push({
          provider: 'soundcloud',
          title: match[2]!.trim().slice(0, 100),
          author: artist.replace(/[-_]+/g, ' ').slice(0, 64),
          thumbnailUrl: null,
          canonicalUrl,
        });
      }
      res.json({ items });
    } catch {
      res.json({ items: [] });
    }
  });

  app.get('/api/music/radio', async (req, res) => {
    try {
      const q = String(req.query.q ?? '').trim().slice(0, 50) || 'house';
      const upstream = await fetch(
        `https://de1.api.radio-browser.info/json/stations/search?tag=${encodeURIComponent(q.toLowerCase())}&order=clickcount&reverse=true&hidebroken=true&limit=20`,
        { headers: { 'User-Agent': 'ARTSS-DJ-Creator/1.0' }, signal: AbortSignal.timeout(9000) }
      );
      if (!upstream.ok) return void res.json({ stations: [] });
      const raw = (await upstream.json()) as Array<Record<string, unknown>>;
      const stations = (Array.isArray(raw) ? raw : [])
        .filter((s) => typeof s.url_resolved === 'string' && s.url_resolved.startsWith('https://'))
        .slice(0, 14)
        .map((s) => ({
          id: String(s.stationuuid ?? '').slice(0, 40),
          name: String(s.name ?? 'Live Stream').trim().slice(0, 80),
          genre: String(s.tags ?? q).split(',').slice(0, 2).join(' · ').slice(0, 48),
          bitrate: clampNum(s.bitrate, 0, 512, 128),
          country: String(s.countrycode ?? '').slice(0, 4),
          streamUrl: String(s.url_resolved),
        }));
      res.json({ stations });
    } catch {
      res.json({ stations: [] });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    const noHmrViteClient = `
export function updateStyle(id, content) {
  let s = document.querySelector(\`style[data-vite-dev-id="\${CSS.escape(id)}"]\`);
  if (!s) { s = document.createElement('style'); s.setAttribute('data-vite-dev-id', id); document.head.appendChild(s); }
  if (s.textContent !== content) s.textContent = content;
}
export function removeStyle(id) {
  document.querySelectorAll(\`style[data-vite-dev-id="\${CSS.escape(id)}"]\`).forEach((el) => el.remove());
}
export function createHotContext() {
  return { data: {}, accept() {}, acceptExports() {}, dispose() {}, prune() {}, decline() {}, invalidate() {}, on() {}, off() {}, send() {} };
}
export function injectQuery(url) { return url; }
export class ErrorOverlay {}
`;
    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript; charset=utf-8').send(noHmrViteClient);
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((_req, res) => res.sendFile(path.join(distDir, 'index.html')));
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`[ARTSS DJ] Server listening on http://0.0.0.0:${port}`);
  });
}

void startServer();
