/**
 * ARTSS DJ CREATOR — Vercel Serverless Full-Length YouTube / YouTube Music Audio Resolver
 *
 * Streams FULL-LENGTH (3–10 min, ZERO 30-second preview cap!) M4A / WebM audio for any
 * YouTube / YouTube Music videoId using a multi-client fallback chain:
 *  1) Innertube IOS player client (`audio/mp4` itag 140 / highest audio bitrate)
 *  2) Innertube ANDROID_VR player client
 *  3) Innertube TVHTML5_SIMPLY_EMBEDDED_PLAYER client
 *  4) Public Piped API audioStreams fallback
 *  5) Public Invidious API adaptiveFormats fallback
 *
 * Enforces strict videoId validation, 32 MB memory cap, and CORS headers for PWA/WebAudio decoding.
 */

interface VercelRequestLike {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
}

interface VercelResponseLike {
  status(code: number): VercelResponseLike;
  setHeader(name: string, value: string): void;
  send(body: Buffer | string): void;
  json(body: unknown): void;
  end(): void;
}

interface ResolvedAudioSource {
  url: string;
  mimeType: string;
  userAgent?: string;
}

interface InnertubeFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  audioQuality?: string;
}

interface InnertubePlayerResponse {
  streamingData?: {
    adaptiveFormats?: InnertubeFormat[];
    formats?: InnertubeFormat[];
  };
}

const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
const RESOLVE_TIMEOUT_MS = 9000;
const DOWNLOAD_TIMEOUT_MS = 22000;

const PIPED_INSTANCES: readonly string[] = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://api.piped.private.coffee',
];

const INVIDIOUS_INSTANCES: readonly string[] = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
];

function extractVideoId(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    const v = u.searchParams.get('v')?.trim() ?? '';
    if (/^[A-Za-z0-9_-]{11}$/.test(v)) return v;
    const parts = u.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1] ?? '';
    if (/^[A-Za-z0-9_-]{11}$/.test(last)) return last;
  } catch {
    // ignore invalid URL
  }
  return null;
}

function pickBestAudioFormat(formats: InnertubeFormat[]): ResolvedAudioSource | null {
  const audioOnly = formats.filter(
    (f) => typeof f.url === 'string' && f.url.startsWith('https://') && typeof f.mimeType === 'string' && f.mimeType.startsWith('audio/')
  );
  if (audioOnly.length === 0) return null;

  // Prefer M4A (audio/mp4, itag 140) for universal Safari/iOS WebAudio decode compatibility!
  const m4a = audioOnly
    .filter((f) => f.mimeType!.toLowerCase().includes('audio/mp4'))
    .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  if (m4a.length > 0 && m4a[0].url) {
    return { url: m4a[0].url, mimeType: 'audio/mp4' };
  }

  // Fallback to WebM/Opus or any direct audio stream
  const sorted = [...audioOnly].sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  const best = sorted[0];
  if (!best?.url) return null;
  const cleanMime = (best.mimeType ?? 'audio/mp4').split(';')[0].trim() || 'audio/mp4';
  return { url: best.url, mimeType: cleanMime };
}

async function resolveViaInnertubeClient(
  videoId: string,
  clientName: string,
  clientVersion: string,
  userAgent: string,
  extraClient?: Record<string, unknown>
): Promise<ResolvedAudioSource | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RESOLVE_TIMEOUT_MS);
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': userAgent,
        'Accept-Language': 'en-US,en;q=0.9',
      },
      body: JSON.stringify({
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
        context: {
          client: {
            clientName,
            clientVersion,
            hl: 'en',
            gl: 'US',
            ...extraClient,
          },
        },
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as InnertubePlayerResponse;
    const formats = [
      ...(data.streamingData?.adaptiveFormats ?? []),
      ...(data.streamingData?.formats ?? []),
    ];
    const picked = pickBestAudioFormat(formats);
    if (!picked) return null;
    return { ...picked, userAgent };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveViaPiped(videoId: string): Promise<ResolvedAudioSource | null> {
  for (const host of PIPED_INSTANCES) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    try {
      const res = await fetch(`${host}/streams/${encodeURIComponent(videoId)}`, {
        headers: { 'User-Agent': 'ARTSS-DJ-PWA/2.0', Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const data = (await res.json()) as {
        audioStreams?: Array<{ url?: string; mimeType?: string; bitrate?: number }>;
      };
      const streams = (data.audioStreams ?? []).filter(
        (s) => typeof s.url === 'string' && s.url.startsWith('https://')
      );
      if (streams.length === 0) continue;
      const m4a = streams
        .filter((s) => (s.mimeType ?? '').toLowerCase().includes('mp4'))
        .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
      const picked = m4a[0] ?? streams.sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0))[0];
      if (picked?.url) {
        return {
          url: picked.url,
          mimeType: (picked.mimeType ?? 'audio/mp4').split(';')[0].trim() || 'audio/mp4',
        };
      }
    } catch {
      // try next instance
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function resolveViaInvidious(videoId: string): Promise<ResolvedAudioSource | null> {
  for (const host of INVIDIOUS_INSTANCES) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    try {
      const res = await fetch(
        `${host}/api/v1/videos/${encodeURIComponent(videoId)}?fields=adaptiveFormats`,
        {
          headers: { 'User-Agent': 'ARTSS-DJ-PWA/2.0', Accept: 'application/json' },
          signal: controller.signal,
        }
      );
      if (!res.ok) continue;
      const data = (await res.json()) as {
        adaptiveFormats?: Array<{ url?: string; type?: string; bitrate?: string }>;
      };
      const formats: InnertubeFormat[] = (data.adaptiveFormats ?? []).map((f) => ({
        url: f.url,
        mimeType: f.type,
        bitrate: Number.parseInt(f.bitrate ?? '0', 10) || 0,
      }));
      const picked = pickBestAudioFormat(formats);
      if (picked) return picked;
    } catch {
      // try next instance
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function resolveFullAudioSource(videoId: string): Promise<ResolvedAudioSource | null> {
  const attempts: Array<() => Promise<ResolvedAudioSource | null>> = [
    () =>
      resolveViaInnertubeClient(
        videoId,
        'IOS',
        '19.45.4',
        'com.google.ios.youtube/19.45.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)',
        { deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.1.0' }
      ),
    () =>
      resolveViaInnertubeClient(
        videoId,
        'ANDROID_VR',
        '1.60.19',
        'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
        { androidSdkVersion: 32 }
      ),
    () =>
      resolveViaInnertubeClient(
        videoId,
        'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
        '2.0',
        'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version'
      ),
    () => resolveViaPiped(videoId),
    () => resolveViaInvidious(videoId),
  ];

  for (const run of attempts) {
    const found = await run();
    if (found) return found;
  }
  return null;
}

export default async function handler(
  req: VercelRequestLike,
  res: VercelResponseLike
): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const rawV = req.query?.v ?? req.query?.url;
  const targetStr = Array.isArray(rawV) ? (rawV[0] ?? '') : (rawV ?? '');
  const videoId = extractVideoId(targetStr);
  if (!videoId) {
    res.status(400).json({ error: 'Missing or invalid YouTube videoId' });
    return;
  }

  const source = await resolveFullAudioSource(videoId);
  if (!source) {
    res.status(404).json({
      error: 'Full-length YouTube audio stream unavailable for this track',
    });
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const upstream = await fetch(source.url, {
      method: 'GET',
      headers: {
        'User-Agent': source.userAgent ?? 'ARTSS-DJ-PWA/2.0',
        Accept: '*/*',
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!upstream.ok) {
      res.status(502).json({ error: `Audio CDN HTTP ${upstream.status}` });
      return;
    }

    const contentLen = Number.parseInt(upstream.headers.get('content-length') ?? '0', 10);
    if (Number.isFinite(contentLen) && contentLen > MAX_AUDIO_BYTES) {
      res.status(413).json({ error: 'Audio track exceeds 32 MB mobile limit' });
      return;
    }

    const arr = await upstream.arrayBuffer();
    if (arr.byteLength === 0 || arr.byteLength > MAX_AUDIO_BYTES) {
      res.status(arr.byteLength === 0 ? 502 : 413).json({
        error: arr.byteLength === 0 ? 'Empty audio response' : 'Audio track exceeds 32 MB mobile limit',
      });
      return;
    }

    res.setHeader('Content-Type', source.mimeType);
    res.setHeader('X-Artss-Audio-Full', '1');
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.status(200).send(Buffer.from(arr));
  } catch {
    res.status(502).json({ error: 'Failed to stream full-length audio' });
  } finally {
    clearTimeout(timer);
  }
}
