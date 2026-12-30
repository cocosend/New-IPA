/**
 * ARTSS DJ CREATOR — Vercel Serverless Streaming CORS Proxy (`/api/stream-proxy`)
 *
 * Enables zero-CORS Apple Music, Spotify, SoundCloud, and YouTube Music metadata & audio
 * preview streaming for browser & installed PWA clients deployed on Vercel.
 * Strict HTTPS allowlist + 32 MB response ceiling prevents SSRF & memory abuse.
 */

const ALLOWED_HOST_PATTERNS: readonly RegExp[] = [
  /^itunes\.apple\.com$/i,
  /^audio-ssl\.itunes\.apple\.com$/i,
  /^[a-z0-9-]+\.mzstatic\.com$/i,
  /^open\.spotify\.com$/i,
  /^api\.spotify\.com$/i,
  /^p\.scdn\.co$/i,
  /^soundcloud\.com$/i,
  /^api-v2\.soundcloud\.com$/i,
  /^[a-z0-9-]+\.sndcdn\.com$/i,
  /^noembed\.com$/i,
  /^(?:www\.|music\.)?youtube\.com$/i,
  /^www\.googleapis\.com$/i,
  /^i\.ytimg\.com$/i,
  /^lh3\.googleusercontent\.com$/i,
  /^(?:api|[a-z0-9-]+)\.audius\.co$/i,
  /^[a-z0-9-]+\.audius\.org$/i,
];

const MAX_PROXY_BYTES = 32 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 14000;

interface VercelRequestLike {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
  headers?: Record<string, string | string[] | undefined>;
}

interface VercelResponseLike {
  status(code: number): VercelResponseLike;
  setHeader(name: string, value: string): void;
  send(body: Buffer | string): void;
  json(body: unknown): void;
  end(): void;
}

function isAllowedUpstream(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_HOST_PATTERNS.some((re) => re.test(host))) return null;
    return parsed;
  } catch {
    return null;
  }
}

export default async function handler(
  req: VercelRequestLike,
  res: VercelResponseLike
): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Stream-Auth');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const rawParam = req.query?.url;
  const targetStr = Array.isArray(rawParam) ? rawParam[0] : rawParam;
  if (!targetStr) {
    res.status(400).json({ error: 'Missing url query parameter' });
    return;
  }

  const targetUrl = isAllowedUpstream(targetStr);
  if (!targetUrl) {
    res.status(403).json({ error: 'Upstream host is not on the streaming allowlist' });
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const upstreamHeaders: Record<string, string> = {
      'User-Agent': 'ARTSS-DJ-PWA/2.0',
      Accept: '*/*',
    };
    const authHeader = req.headers?.['x-stream-auth'] ?? req.headers?.authorization;
    const authStr = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    if (authStr && authStr.startsWith('Bearer ')) {
      upstreamHeaders.Authorization = authStr;
    }

    const upstream = await fetch(targetUrl.toString(), {
      method: 'GET',
      headers: upstreamHeaders,
      redirect: 'follow',
      signal: controller.signal,
    });

    const contentLen = Number.parseInt(upstream.headers.get('content-length') ?? '0', 10);
    if (Number.isFinite(contentLen) && contentLen > MAX_PROXY_BYTES) {
      res.status(413).json({ error: 'Stream exceeds 32 MB limit' });
      return;
    }

    const arrayBuf = await upstream.arrayBuffer();
    if (arrayBuf.byteLength > MAX_PROXY_BYTES) {
      res.status(413).json({ error: 'Stream exceeds 32 MB limit' });
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.status(upstream.status).send(Buffer.from(arrayBuf));
  } catch {
    res.status(502).json({ error: 'Upstream streaming fetch failed' });
  } finally {
    clearTimeout(timer);
  }
}
