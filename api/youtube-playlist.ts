/**
 * ARTSS DJ CREATOR — Vercel Serverless YouTube & YouTube Music Playlist + Liked Tracks API
 *
 * Modes:
 *  1) GET /api/youtube-playlist?list=<ID> (or ?url=<music.youtube.com/playlist?list=...>)
 *     - If Authorization / X-Stream-Auth Bearer token is provided: queries YouTube Data API v3
 *       `playlistItems` first (supports private playlists & Liked Music `LM` / `LL`).
 *     - Otherwise (ZERO key / ZERO login): parses public/unlisted playlists via YouTube Innertube
 *       `youtubei/v1/browse`, falling back to HTML `ytInitialData` and official Atom XML feed.
 *  2) GET /api/youtube-playlist?mode=liked (with Bearer OAuth token)
 *     - Loads the authenticated user's Liked Music / Liked Videos (`videos?myRating=like`).
 *  3) GET /api/youtube-playlist?mode=my-playlists (with Bearer OAuth token)
 *     - Lists the authenticated user's YouTube & YouTube Music playlists (`playlists?mine=true`).
 */

interface VercelRequestLike {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
  headers?: Record<string, string | string[] | undefined>;
}

interface VercelResponseLike {
  status(code: number): VercelResponseLike;
  setHeader(name: string, value: string): void;
  json(body: unknown): void;
  end(): void;
}

interface PlaylistTrackDto {
  videoId: string;
  title: string;
  artist: string;
  durationSec: number;
  artworkUrl: string;
  watchUrl: string;
}

interface PlaylistResponseDto {
  playlistId: string;
  title: string;
  author: string;
  trackCount: number;
  tracks: PlaylistTrackDto[];
}

interface UserPlaylistItemDto {
  id: string;
  title: string;
  itemCount: number;
  artworkUrl: string | null;
}

const TIMEOUT_MS = 14000;
const MAX_TRACKS = 100;

function readQueryString(req: VercelRequestLike, key: string): string {
  const val = req.query?.[key];
  if (Array.isArray(val)) return (val[0] ?? '').trim();
  return (val ?? '').trim();
}

function readBearerToken(req: VercelRequestLike): string {
  const raw = req.headers?.['x-stream-auth'] ?? req.headers?.authorization;
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val) return '';
  const trimmed = val.trim();
  if (trimmed.startsWith('Bearer ')) return trimmed.slice(7).trim();
  return '';
}

function extractPlaylistId(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (/^[A-Za-z0-9_-]{2,128}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    const listParam = parsed.searchParams.get('list')?.trim() ?? '';
    if (listParam && /^[A-Za-z0-9_-]{2,128}$/.test(listParam)) {
      return listParam;
    }
  } catch {
    // fallback regex below
  }
  const m = /[?&]list=([A-Za-z0-9_-]{2,128})/i.exec(trimmed);
  return m ? m[1] : null;
}

function cleanArtistName(raw: string): string {
  return raw
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*VEVO$/i, '')
    .trim();
}

function parseIso8601Duration(iso: string | undefined): number {
  if (!iso) return 0;
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(iso.trim());
  if (!m) return 0;
  const h = Number.parseInt(m[1] ?? '0', 10) || 0;
  const min = Number.parseInt(m[2] ?? '0', 10) || 0;
  const sec = Number.parseInt(m[3] ?? '0', 10) || 0;
  return h * 3600 + min * 60 + sec;
}

function parseClockDuration(raw: string | undefined): number {
  if (!raw) return 0;
  const parts = raw
    .trim()
    .split(':')
    .map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function splitArtistAndTitle(rawTitle: string, fallbackChannel: string): { title: string; artist: string } {
  const cleanedChannel = cleanArtistName(fallbackChannel);
  const sep = rawTitle.indexOf(' - ');
  if (sep > 1 && sep < rawTitle.length - 3) {
    const left = rawTitle.slice(0, sep).trim();
    const right = rawTitle.slice(sep + 3).trim();
    if (left.length <= 56 && right.length >= 2) {
      return { artist: left, title: right };
    }
  }
  return {
    title: rawTitle.trim(),
    artist: cleanedChannel || 'YouTube Music',
  };
}

function readTextField(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const obj = node as { simpleText?: unknown; runs?: Array<{ text?: unknown }> };
  if (typeof obj.simpleText === 'string') return obj.simpleText.trim();
  if (Array.isArray(obj.runs)) {
    return obj.runs
      .map((r) => (typeof r?.text === 'string' ? r.text : ''))
      .join('')
      .trim();
  }
  return '';
}

function collectTracksFromYtJson(root: unknown, out: PlaylistTrackDto[], seen: Set<string>): void {
  if (!root || typeof root !== 'object' || out.length >= MAX_TRACKS) return;
  if (Array.isArray(root)) {
    for (const item of root) {
      collectTracksFromYtJson(item, out, seen);
      if (out.length >= MAX_TRACKS) return;
    }
    return;
  }

  const obj = root as Record<string, unknown>;
  const pvr = obj.playlistVideoRenderer as Record<string, unknown> | undefined;
  if (pvr && typeof pvr === 'object') {
    const videoId = typeof pvr.videoId === 'string' ? pvr.videoId.trim() : '';
    const rawTitle = readTextField(pvr.title);
    if (videoId && rawTitle && !seen.has(videoId)) {
      seen.add(videoId);
      const channel = readTextField(pvr.shortBylineText) || readTextField(pvr.longBylineText);
      const parsed = splitArtistAndTitle(rawTitle, channel);
      const lengthSec =
        typeof pvr.lengthSeconds === 'string'
          ? Number.parseInt(pvr.lengthSeconds, 10) || 0
          : parseClockDuration(readTextField(pvr.lengthText));
      out.push({
        videoId,
        title: parsed.title,
        artist: parsed.artist,
        durationSec: lengthSec,
        artworkUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        watchUrl: `https://music.youtube.com/watch?v=${videoId}`,
      });
      if (out.length >= MAX_TRACKS) return;
    }
  }

  for (const key of Object.keys(obj)) {
    if (key === 'playlistVideoRenderer') continue;
    const child = obj[key];
    if (child && typeof child === 'object') {
      collectTracksFromYtJson(child, out, seen);
      if (out.length >= MAX_TRACKS) return;
    }
  }
}

function findPlaylistTitleInYtJson(root: unknown): { title: string; author: string } {
  const res = { title: '', author: '' };
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object' || (res.title && res.author)) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    const header = obj.playlistHeaderRenderer as Record<string, unknown> | undefined;
    if (header && typeof header === 'object') {
      if (!res.title) res.title = readTextField(header.title);
      if (!res.author) res.author = cleanArtistName(readTextField(header.ownerText));
    }
    const meta = obj.playlistMetadataRenderer as Record<string, unknown> | undefined;
    if (meta && typeof meta === 'object' && typeof meta.title === 'string' && !res.title) {
      res.title = meta.title.trim();
    }
    for (const key of Object.keys(obj)) {
      const child = obj[key];
      if (child && typeof child === 'object') walk(child);
    }
  };
  walk(root);
  return res;
}

async function fetchPublicPlaylistViaInnertube(
  playlistId: string,
  signal: AbortSignal
): Promise<PlaylistResponseDto | null> {
  const browseId = playlistId.startsWith('VL') ? playlistId : `VL${playlistId}`;
  const res = await fetch('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    body: JSON.stringify({
      browseId,
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20250101.00.00',
          hl: 'en',
          gl: 'US',
        },
      },
    }),
    signal,
  });
  if (!res.ok) return null;
  const json = (await res.json()) as unknown;
  const tracks: PlaylistTrackDto[] = [];
  collectTracksFromYtJson(json, tracks, new Set<string>());
  if (tracks.length === 0) return null;
  const meta = findPlaylistTitleInYtJson(json);
  return {
    playlistId,
    title: meta.title || `YouTube Playlist (${playlistId.slice(0, 10)})`,
    author: meta.author || 'YouTube Music',
    trackCount: tracks.length,
    tracks,
  };
}

async function fetchPublicPlaylistViaHtml(
  playlistId: string,
  signal: AbortSignal
): Promise<PlaylistResponseDto | null> {
  const res = await fetch(
    `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}&hl=en`,
    {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
        Cookie: 'CONSENT=YES+cb.20210328-17-p0.en+FX+999',
      },
      signal,
    }
  );
  if (!res.ok) return null;
  const html = await res.text();
  const marker = 'var ytInitialData = ';
  const start = html.indexOf(marker);
  if (start === -1) return null;
  const jsonStart = start + marker.length;
  const end = html.indexOf(';</script>', jsonStart);
  if (end === -1) return null;
  const parsed = JSON.parse(html.slice(jsonStart, end)) as unknown;
  const tracks: PlaylistTrackDto[] = [];
  collectTracksFromYtJson(parsed, tracks, new Set<string>());
  if (tracks.length === 0) return null;
  const meta = findPlaylistTitleInYtJson(parsed);
  return {
    playlistId,
    title: meta.title || `YouTube Playlist (${playlistId.slice(0, 10)})`,
    author: meta.author || 'YouTube Music',
    trackCount: tracks.length,
    tracks,
  };
}

async function fetchPublicPlaylistViaRss(
  playlistId: string,
  signal: AbortSignal
): Promise<PlaylistResponseDto | null> {
  const res = await fetch(
    `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`,
    {
      method: 'GET',
      headers: { 'User-Agent': 'ARTSS-DJ-PWA/2.0' },
      signal,
    }
  );
  if (!res.ok) return null;
  const xml = await res.text();
  const feedTitleMatch = /<feed[\s\S]*?<title>([\s\S]*?)<\/title>/i.exec(xml);
  const feedTitle = feedTitleMatch ? decodeXmlEntities(feedTitleMatch[1].trim()) : 'YouTube Playlist';
  const entryRe = /<entry>([\s\S]*?)<\/entry>/gi;
  const tracks: PlaylistTrackDto[] = [];
  let match: RegExpExecArray | null;
  while ((match = entryRe.exec(xml)) !== null && tracks.length < MAX_TRACKS) {
    const block = match[1];
    const vid = /<yt:videoId>([^<]+)<\/yt:videoId>/i.exec(block)?.[1]?.trim() ?? '';
    const rawTitle = decodeXmlEntities(/<title>([\s\S]*?)<\/title>/i.exec(block)?.[1]?.trim() ?? '');
    const rawAuthor = decodeXmlEntities(
      /<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/i.exec(block)?.[1]?.trim() ?? ''
    );
    if (!vid || !rawTitle) continue;
    const parsed = splitArtistAndTitle(rawTitle, rawAuthor);
    tracks.push({
      videoId: vid,
      title: parsed.title,
      artist: parsed.artist,
      durationSec: 0,
      artworkUrl: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
      watchUrl: `https://music.youtube.com/watch?v=${vid}`,
    });
  }
  if (tracks.length === 0) return null;
  return {
    playlistId,
    title: feedTitle,
    author: 'YouTube Music',
    trackCount: tracks.length,
    tracks,
  };
}

interface YtApiListResponse {
  items?: Array<{
    id?: string | { videoId?: string };
    snippet?: {
      title?: string;
      channelTitle?: string;
      videoOwnerChannelTitle?: string;
      resourceId?: { videoId?: string };
      thumbnails?: {
        high?: { url?: string };
        medium?: { url?: string };
        default?: { url?: string };
      };
    };
    contentDetails?: {
      duration?: string;
      videoId?: string;
      itemCount?: number;
    };
  }>;
}

async function fetchLikedViaOAuth(token: string, signal: AbortSignal): Promise<PlaylistResponseDto> {
  const url =
    'https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&myRating=like&maxResults=50';
  const res = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if (!res.ok) {
    throw new Error(`YouTube API HTTP ${res.status}`);
  }
  const data = (await res.json()) as YtApiListResponse;
  const tracks: PlaylistTrackDto[] = [];
  for (const item of data.items ?? []) {
    const vid = typeof item.id === 'string' ? item.id.trim() : '';
    const rawTitle = (item.snippet?.title ?? '').trim();
    if (!vid || !rawTitle || rawTitle === 'Deleted video' || rawTitle === 'Private video') continue;
    const channel = item.snippet?.channelTitle ?? '';
    const parsed = splitArtistAndTitle(rawTitle, channel);
    const thumb =
      item.snippet?.thumbnails?.medium?.url ??
      item.snippet?.thumbnails?.high?.url ??
      `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
    tracks.push({
      videoId: vid,
      title: parsed.title,
      artist: parsed.artist,
      durationSec: parseIso8601Duration(item.contentDetails?.duration),
      artworkUrl: thumb,
      watchUrl: `https://music.youtube.com/watch?v=${vid}`,
    });
  }
  return {
    playlistId: 'LM',
    title: 'YouTube Liked Music',
    author: 'Your YouTube Account',
    trackCount: tracks.length,
    tracks,
  };
}

async function fetchMyPlaylistsViaOAuth(
  token: string,
  signal: AbortSignal
): Promise<UserPlaylistItemDto[]> {
  const url =
    'https://www.googleapis.com/youtube/v3/playlists?part=snippet,contentDetails&mine=true&maxResults=30';
  const res = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if (!res.ok) {
    throw new Error(`YouTube API HTTP ${res.status}`);
  }
  const data = (await res.json()) as YtApiListResponse;
  const out: UserPlaylistItemDto[] = [];
  for (const item of data.items ?? []) {
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const title = (item.snippet?.title ?? '').trim();
    if (!id || !title) continue;
    const thumb =
      item.snippet?.thumbnails?.medium?.url ??
      item.snippet?.thumbnails?.high?.url ??
      item.snippet?.thumbnails?.default?.url ??
      null;
    out.push({
      id,
      title,
      itemCount: item.contentDetails?.itemCount ?? 0,
      artworkUrl: thumb,
    });
  }
  return out;
}

async function fetchPlaylistViaOAuth(
  playlistId: string,
  token: string,
  signal: AbortSignal
): Promise<PlaylistResponseDto | null> {
  const url =
    `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails` +
    `&playlistId=${encodeURIComponent(playlistId)}&maxResults=50`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if (!res.ok) return null;
  const data = (await res.json()) as YtApiListResponse;
  const tracks: PlaylistTrackDto[] = [];
  for (const item of data.items ?? []) {
    const vid = (item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId ?? '').trim();
    const rawTitle = (item.snippet?.title ?? '').trim();
    if (!vid || !rawTitle || rawTitle === 'Deleted video' || rawTitle === 'Private video') continue;
    const channel = item.snippet?.videoOwnerChannelTitle ?? item.snippet?.channelTitle ?? '';
    const parsed = splitArtistAndTitle(rawTitle, channel);
    const thumb =
      item.snippet?.thumbnails?.medium?.url ??
      item.snippet?.thumbnails?.high?.url ??
      `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
    tracks.push({
      videoId: vid,
      title: parsed.title,
      artist: parsed.artist,
      durationSec: 0,
      artworkUrl: thumb,
      watchUrl: `https://music.youtube.com/watch?v=${vid}`,
    });
  }
  if (tracks.length === 0) return null;
  return {
    playlistId,
    title: `YouTube Playlist (${playlistId.slice(0, 10)})`,
    author: 'YouTube Music',
    trackCount: tracks.length,
    tracks,
  };
}

function collectSearchTracksFromYtJson(root: unknown, out: PlaylistTrackDto[], seen: Set<string>): void {
  if (!root || typeof root !== 'object' || out.length >= 20) return;
  if (Array.isArray(root)) {
    for (const item of root) {
      collectSearchTracksFromYtJson(item, out, seen);
      if (out.length >= 20) return;
    }
    return;
  }

  const obj = root as Record<string, unknown>;
  const vr = obj.videoRenderer as Record<string, unknown> | undefined;
  if (vr && typeof vr === 'object') {
    const videoId = typeof vr.videoId === 'string' ? vr.videoId.trim() : '';
    const rawTitle = readTextField(vr.title);
    const durSec = parseClockDuration(readTextField(vr.lengthText));
    // Skip livestreams (0s) and >18m long DJ mixes so tracks fit cleanly inside 32 MB mobile decode cap
    if (videoId && rawTitle && durSec >= 45 && durSec <= 1080 && !seen.has(videoId)) {
      seen.add(videoId);
      const channel = readTextField(vr.ownerText) || readTextField(vr.longBylineText);
      const parsed = splitArtistAndTitle(rawTitle, channel);
      out.push({
        videoId,
        title: parsed.title,
        artist: parsed.artist,
        durationSec: durSec,
        artworkUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        watchUrl: `https://music.youtube.com/watch?v=${videoId}`,
      });
      if (out.length >= 20) return;
    }
  }

  for (const key of Object.keys(obj)) {
    if (key === 'videoRenderer') continue;
    const child = obj[key];
    if (child && typeof child === 'object') {
      collectSearchTracksFromYtJson(child, out, seen);
      if (out.length >= 20) return;
    }
  }
}

async function searchYouTubeViaInnertube(
  query: string,
  signal: AbortSignal
): Promise<PlaylistTrackDto[]> {
  const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    body: JSON.stringify({
      query,
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20250101.00.00',
          hl: 'en',
          gl: 'US',
        },
      },
    }),
    signal,
  });
  if (!res.ok) return [];
  const json = (await res.json()) as unknown;
  const tracks: PlaylistTrackDto[] = [];
  collectSearchTracksFromYtJson(json, tracks, new Set<string>());
  return tracks;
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

  const mode = readQueryString(req, 'mode');
  const token = readBearerToken(req);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    if (mode === 'search') {
      const q = readQueryString(req, 'q');
      if (!q) {
        res.status(400).json({ error: 'Missing query parameter q' });
        return;
      }
      const tracks = await searchYouTubeViaInnertube(q, controller.signal);
      res.setHeader('Cache-Control', 'public, max-age=180');
      res.status(200).json({ tracks });
      return;
    }

    if (mode === 'liked') {
      if (!token) {
        res.status(401).json({ error: 'YouTube OAuth token required for Liked Music' });
        return;
      }
      const liked = await fetchLikedViaOAuth(token, controller.signal);
      res.setHeader('Cache-Control', 'private, max-age=60');
      res.status(200).json(liked);
      return;
    }

    if (mode === 'my-playlists') {
      if (!token) {
        res.status(401).json({ error: 'YouTube OAuth token required for user playlists' });
        return;
      }
      const playlists = await fetchMyPlaylistsViaOAuth(token, controller.signal);
      res.setHeader('Cache-Control', 'private, max-age=60');
      res.status(200).json({ playlists });
      return;
    }

    const rawList = readQueryString(req, 'list') || readQueryString(req, 'url');
    const playlistId = extractPlaylistId(rawList);
    if (!playlistId) {
      res.status(400).json({ error: 'Invalid or missing YouTube playlist ID / URL' });
      return;
    }

    let payload: PlaylistResponseDto | null = null;
    if (token) {
      payload = await fetchPlaylistViaOAuth(playlistId, token, controller.signal).catch(() => null);
    }
    if (!payload) {
      payload = await fetchPublicPlaylistViaInnertube(playlistId, controller.signal).catch(() => null);
    }
    if (!payload) {
      payload = await fetchPublicPlaylistViaHtml(playlistId, controller.signal).catch(() => null);
    }
    if (!payload) {
      payload = await fetchPublicPlaylistViaRss(playlistId, controller.signal).catch(() => null);
    }

    if (!payload || payload.tracks.length === 0) {
      res.status(404).json({
        error:
          'Playlist is private, empty, or unavailable. Set playlist visibility to Unlisted/Public or sign in with YouTube.',
      });
      return;
    }

    res.setHeader('Cache-Control', 'public, max-age=180');
    res.status(200).json(payload);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to load YouTube playlist',
    });
  } finally {
    clearTimeout(timer);
  }
}
