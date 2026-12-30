/**
 * ARTSS DJ CREATOR — Unified Streaming Catalog Service
 *
 * Integrates Apple Music, Spotify, SoundCloud, YouTube Music, and Direct HTTPS Audio Streams
 * directly into the DJ Crate & Live Set pipeline with:
 * - Zero hardcoded API secrets (user-provided OAuth / Client ID / Custom Endpoint stored locally)
 * - Out-of-the-box live search + playable AAC/M4A previews via Apple Music / iTunes Search API
 * - Instant URL resolution for Spotify, Apple Music, SoundCloud, YouTube Music, and Direct Audio links
 * - Native iOS Capacitor HTTPS proxy (`ArtssStreamingProxy`) eliminating WKWebView CORS failures
 * - Strict bounded download ceiling (<= 32 MB on iOS) to protect WebKit Jetsam memory budgets
 */

export type StreamingProviderId =
  | 'apple_music'
  | 'spotify'
  | 'soundcloud'
  | 'youtube_music';

export type StreamingFilterId = 'all' | StreamingProviderId;

export interface StreamingTrackItem {
  readonly id: string;
  readonly provider: StreamingProviderId;
  readonly title: string;
  readonly artist: string;
  readonly album: string;
  readonly durationSec: number;
  readonly artworkUrl: string | null;
  readonly streamUrl: string | null;
  readonly externalUrl: string | null;
  readonly genre: string | null;
  readonly isPreview: boolean;
  readonly format: string;
}

export interface StreamingConnectionsConfig {
  appleMusicToken: string;
  spotifyAccessToken: string;
  soundcloudClientId: string;
  youtubeStreamEndpoint: string;
  googleClientId: string;
  youtubeAccessToken: string;
}

export interface StreamingPlaylistSummary {
  readonly id: string;
  readonly provider: StreamingProviderId;
  readonly title: string;
  readonly author: string;
  readonly url: string;
  readonly trackCount: number;
  readonly artworkUrl: string | null;
}

export interface StreamingPlaylistPayload extends StreamingPlaylistSummary {
  readonly tracks: StreamingTrackItem[];
}

export interface StreamingProviderMeta {
  readonly id: StreamingProviderId;
  readonly label: string;
  readonly shortLabel: string;
  readonly accentHex: string;
  readonly hintRu: string;
  readonly hintEn: string;
}

export const STREAMING_PROVIDERS: readonly StreamingProviderMeta[] = [
  {
    id: 'apple_music',
    label: 'Apple Music',
    shortLabel: 'APPLE',
    accentHex: '#FA243C',
    hintRu: 'Поиск каталога, ссылки music.apple.com и мгновенные AAC-потоки',
    hintEn: 'Live catalog search, music.apple.com links & instant AAC streams',
  },
  {
    id: 'spotify',
    label: 'Spotify',
    shortLabel: 'SPOTIFY',
    accentHex: '#1DB954',
    hintRu: 'OAuth-токен или вставка ссылки open.spotify.com/track/...',
    hintEn: 'OAuth token or paste any open.spotify.com/track/... link',
  },
  {
    id: 'soundcloud',
    label: 'SoundCloud',
    shortLabel: 'SC',
    accentHex: '#FF5500',
    hintRu: 'Client ID или вставка ссылки soundcloud.com/...',
    hintEn: 'Client ID or paste any soundcloud.com/... track link',
  },
  {
    id: 'youtube_music',
    label: 'YouTube Music',
    shortLabel: 'YT MUSIC',
    accentHex: '#FF0033',
    hintRu: 'Вставьте ссылку на трек или плейлист music.youtube.com/playlist?list=… либо войдите в YouTube для Лайков',
    hintEn: 'Paste any music.youtube.com track or playlist URL, or sign in to YouTube for Liked Music',
  },
];

export const STREAMING_GENRE_PRESETS: readonly { readonly id: string; readonly label: string; readonly query: string }[] = [
  { id: 'house', label: 'HOUSE', query: 'deep house club mix' },
  { id: 'techno', label: 'TECHNO', query: 'melodic techno peak time' },
  { id: 'afro', label: 'AFRO', query: 'afro house keinemusik' },
  { id: 'dnb', label: 'D&B', query: 'drum and bass liquid' },
  { id: 'hiphop', label: 'HIP-HOP', query: 'hip hop club instrumental' },
  { id: 'trance', label: 'TRANCE', query: 'progressive trance club' },
];

interface NativeStreamingProxyPlugin {
  fetchJson(opts: {
    url: string;
    headers?: Record<string, string>;
  }): Promise<{ status: number; body: string }>;
  fetchAudioBase64(opts: {
    url: string;
    headers?: Record<string, string>;
    maxBytes?: number;
  }): Promise<{ status: number; mimeType: string; dataBase64: string }>;
}

interface CapacitorWindowLike {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      ArtssStreamingProxy?: NativeStreamingProxyPlugin;
    };
  };
}

const CONNECTIONS_STORAGE_KEY = 'artss_streaming_connections_v1';
const RECENT_STORAGE_KEY = 'artss_streaming_recent_v1';
const LIKED_STORAGE_KEY = 'artss_streaming_liked_v1';
const PLAYLISTS_STORAGE_KEY = 'artss_streaming_playlists_v1';
const MAX_RECENT_ITEMS = 16;
const MAX_LIKED_ITEMS = 120;
const MAX_SAVED_PLAYLISTS = 24;
const MAX_IOS_AUDIO_BYTES = 32 * 1024 * 1024;
const MAX_DESKTOP_AUDIO_BYTES = 64 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 14000;

function getNativeProxy(): NativeStreamingProxyPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as CapacitorWindowLike).Capacitor;
  const plugin = cap?.Plugins?.ArtssStreamingProxy;
  if (plugin && typeof plugin.fetchJson === 'function' && typeof plugin.fetchAudioBase64 === 'function') {
    return plugin;
  }
  return null;
}

function isIosRuntime(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return (
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1)
  );
}

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

function isSafeStreamUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.startsWith('/api/youtube-audio?')) return true;
  return isSafeHttpsUrl(trimmed);
}

function extractYouTubeVideoId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith('yt:')) {
    const candidate = trimmed.slice(3).trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(candidate)) return candidate;
  }
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    const v = u.searchParams.get('v')?.trim() ?? '';
    if (/^[A-Za-z0-9_-]{11}$/.test(v)) return v;
    const parts = u.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1] ?? '';
    if (/^[A-Za-z0-9_-]{11}$/.test(last)) return last;
  } catch {
    // ignore malformed url
  }
  return null;
}

function decodeBase64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const len = bin.length;
  const buf = new ArrayBuffer(len);
  const out = new Uint8Array(buf);
  for (let i = 0; i < len; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function sanitizeFilename(raw: string): string {
  return raw
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 88) || 'stream-track';
}

function extFromMimeOrUrl(mime: string, url: string): string {
  const lowerMime = mime.toLowerCase();
  if (lowerMime.includes('wav')) return 'wav';
  if (lowerMime.includes('flac')) return 'flac';
  if (lowerMime.includes('mpeg') || lowerMime.includes('mp3')) return 'mp3';
  if (lowerMime.includes('ogg')) return 'ogg';
  if (lowerMime.includes('mp4') || lowerMime.includes('aac') || lowerMime.includes('m4a')) return 'm4a';
  const match = /\.(wav|mp3|m4a|aac|flac|ogg)(?:$|\?)/i.exec(url);
  return match ? match[1].toLowerCase() : 'm4a';
}

function canUseVercelStreamProxy(): boolean {
  if (typeof window === 'undefined') return false;
  const proto = window.location?.protocol ?? '';
  return proto === 'https:' || proto === 'http:';
}

function buildVercelProxyUrl(targetUrl: string): string {
  return `/api/stream-proxy?url=${encodeURIComponent(targetUrl)}`;
}

async function fetchJsonCrossPlatform(
  url: string,
  headers?: Record<string, string>,
  signal?: AbortSignal
): Promise<unknown> {
  if (!isSafeHttpsUrl(url)) {
    throw new Error('Only HTTPS streaming URLs are supported');
  }

  const nativeProxy = getNativeProxy();
  if (nativeProxy) {
    const res = await nativeProxy.fetchJson({ url, headers });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }
    return JSON.parse(res.body) as unknown;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as unknown;
    } catch (directErr) {
      if (!canUseVercelStreamProxy() || controller.signal.aborted) {
        throw directErr;
      }
      const proxyHeaders: Record<string, string> = {};
      if (headers?.Authorization) {
        proxyHeaders['X-Stream-Auth'] = headers.Authorization;
      }
      const proxyRes = await fetch(buildVercelProxyUrl(url), {
        method: 'GET',
        headers: proxyHeaders,
        signal: controller.signal,
      });
      if (!proxyRes.ok) {
        throw new Error(`HTTP ${proxyRes.status}`);
      }
      return (await proxyRes.json()) as unknown;
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

interface ItunesResultRow {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
  artworkUrl100?: string;
  previewUrl?: string;
  trackViewUrl?: string;
  primaryGenreName?: string;
}

interface ItunesResponse {
  results?: ItunesResultRow[];
}

interface SpotifyTrackRow {
  id?: string;
  name?: string;
  duration_ms?: number;
  preview_url?: string | null;
  external_urls?: { spotify?: string };
  artists?: Array<{ name?: string }>;
  album?: {
    name?: string;
    images?: Array<{ url?: string }>;
  };
}

interface SpotifySearchResponse {
  tracks?: {
    items?: SpotifyTrackRow[];
  };
}

interface SoundCloudTrackRow {
  id?: number;
  title?: string;
  duration?: number;
  artwork_url?: string | null;
  permalink_url?: string;
  genre?: string | null;
  user?: { username?: string };
  media?: {
    transcodings?: Array<{
      url?: string;
      format?: { protocol?: string; mime_type?: string };
    }>;
  };
}

interface SoundCloudSearchResponse {
  collection?: SoundCloudTrackRow[];
}

interface OEmbedResponse {
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
}

function mapItunesRow(
  row: ItunesResultRow,
  providerOverride: StreamingProviderId = 'apple_music',
  externalOverride?: string | null
): StreamingTrackItem | null {
  const title = (row.trackName ?? '').trim();
  const artist = (row.artistName ?? '').trim();
  const streamUrl = (row.previewUrl ?? '').trim();
  if (!title || !streamUrl || !isSafeHttpsUrl(streamUrl)) return null;
  const artRaw = (row.artworkUrl100 ?? '').trim();
  const artworkUrl = artRaw ? artRaw.replace(/100x100bb/i, '300x300bb') : null;
  return {
    id: `${providerOverride}:${row.trackId ?? `${artist}:${title}`}`,
    provider: providerOverride,
    title,
    artist: artist || 'Unknown Artist',
    album: (row.collectionName ?? '').trim(),
    durationSec: row.trackTimeMillis ? Math.max(1, Math.round(row.trackTimeMillis / 1000)) : 30,
    artworkUrl,
    streamUrl,
    externalUrl: externalOverride ?? row.trackViewUrl ?? null,
    genre: row.primaryGenreName ?? null,
    isPreview: true,
    format: 'AAC',
  };
}

export function extractYouTubePlaylistId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(?:PL|OLAK5uy_|RDCLAK5uy_|UU|FL|LL|LM)[A-Za-z0-9_-]{0,120}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (!host.includes('youtube.com') && !host.includes('youtu.be')) return null;
    const listParam = u.searchParams.get('list')?.trim() ?? '';
    if (listParam && /^[A-Za-z0-9_-]{2,128}$/.test(listParam)) {
      return listParam;
    }
  } catch {
    // ignore malformed URL
  }
  return null;
}

export function detectProviderFromUrl(raw: string): StreamingProviderId | 'direct_audio' | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^spotify:track:/i.test(trimmed)) return 'spotify';
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (host.includes('music.apple.com') || host.includes('itunes.apple.com')) return 'apple_music';
    if (host.includes('spotify.com')) return 'spotify';
    if (host.includes('soundcloud.com') || host.includes('snd.sc')) return 'soundcloud';
    if (host.includes('youtube.com') || host.includes('youtu.be')) return 'youtube_music';
    if (/\.(mp3|m4a|wav|aac|flac|ogg)(?:$|\?)/i.test(u.pathname + u.search)) return 'direct_audio';
  } catch {
    return null;
  }
  return null;
}

interface YoutubePlaylistTrackDto {
  videoId: string;
  title: string;
  artist: string;
  durationSec: number;
  artworkUrl: string;
  watchUrl: string;
}

interface YoutubePlaylistApiResponse {
  playlistId?: string;
  title?: string;
  author?: string;
  trackCount?: number;
  tracks?: YoutubePlaylistTrackDto[];
  error?: string;
}

interface YoutubeUserPlaylistsApiResponse {
  playlists?: Array<{
    id?: string;
    title?: string;
    itemCount?: number;
    artworkUrl?: string | null;
  }>;
  error?: string;
}

function getEnvGoogleClientId(): string {
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  return (metaEnv?.VITE_GOOGLE_CLIENT_ID ?? '').trim();
}

export class StreamingCatalogService {
  private connections: StreamingConnectionsConfig;
  private recentTracks: StreamingTrackItem[] = [];
  private likedTracks: StreamingTrackItem[] = [];
  private savedPlaylists: StreamingPlaylistSummary[] = [];
  private searchCache = new Map<string, StreamingTrackItem[]>();
  private resolvedStreamCache = new Map<string, { streamUrl: string; isPreview: boolean; format: string; durationSec: number }>();

  constructor() {
    this.connections = this.loadConnections();
    this.captureOAuthTokenFromHash();
    this.recentTracks = this.loadRecent();
    this.likedTracks = this.loadLiked();
    this.savedPlaylists = this.loadSavedPlaylists();
  }

  public getConnections(): Readonly<StreamingConnectionsConfig> {
    return { ...this.connections };
  }

  public getEffectiveGoogleClientId(): string {
    return this.connections.googleClientId.trim() || getEnvGoogleClientId();
  }

  public isYouTubeConnected(): boolean {
    return this.connections.youtubeAccessToken.trim().length > 16;
  }

  public isProviderConnected(provider: StreamingProviderId): boolean {
    switch (provider) {
      case 'apple_music':
        return true; // Apple Music catalog search works out-of-the-box + optional MusicKit token
      case 'spotify':
        return this.connections.spotifyAccessToken.trim().length > 10;
      case 'soundcloud':
        return this.connections.soundcloudClientId.trim().length > 6;
      case 'youtube_music':
        return (
          this.connections.youtubeAccessToken.trim().length > 16 ||
          this.connections.youtubeStreamEndpoint.trim().length > 8
        );
    }
  }

  public saveConnections(next: Partial<StreamingConnectionsConfig>): void {
    this.connections = {
      appleMusicToken: (next.appleMusicToken ?? this.connections.appleMusicToken).trim(),
      spotifyAccessToken: (next.spotifyAccessToken ?? this.connections.spotifyAccessToken).trim(),
      soundcloudClientId: (next.soundcloudClientId ?? this.connections.soundcloudClientId).trim(),
      youtubeStreamEndpoint: (next.youtubeStreamEndpoint ?? this.connections.youtubeStreamEndpoint).trim(),
      googleClientId: (next.googleClientId ?? this.connections.googleClientId).trim(),
      youtubeAccessToken: (next.youtubeAccessToken ?? this.connections.youtubeAccessToken).trim(),
    };
    this.searchCache.clear();
    try {
      localStorage.setItem(CONNECTIONS_STORAGE_KEY, JSON.stringify(this.connections));
    } catch {
      // ignore storage quota errors
    }
  }

  public disconnectYouTubeAccount(): void {
    this.saveConnections({ youtubeAccessToken: '' });
  }

  public startYouTubeOAuthLogin(): { ok: boolean; error?: string } {
    if (typeof window === 'undefined') {
      return { ok: false, error: 'Browser window unavailable' };
    }
    const clientId = this.getEffectiveGoogleClientId();
    if (!clientId) {
      return {
        ok: false,
        error: 'MISSING_CLIENT_ID',
      };
    }
    const redirectUri = `${window.location.origin}${window.location.pathname}`;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'token',
      scope: 'https://www.googleapis.com/auth/youtube.readonly',
      include_granted_scopes: 'true',
      state: 'artss_yt_oauth',
      prompt: 'select_account',
    });
    window.location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
    return { ok: true };
  }

  public getRecentTracks(): readonly StreamingTrackItem[] {
    return this.recentTracks;
  }

  public recordRecentTrack(track: StreamingTrackItem): void {
    const filtered = this.recentTracks.filter((item) => item.id !== track.id);
    filtered.unshift(track);
    this.recentTracks = filtered.slice(0, MAX_RECENT_ITEMS);
    try {
      localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(this.recentTracks));
    } catch {
      // ignore storage errors
    }
  }

  public getLikedTracks(): readonly StreamingTrackItem[] {
    return this.likedTracks;
  }

  public isTrackLiked(id: string): boolean {
    return this.likedTracks.some((t) => t.id === id);
  }

  public toggleLikeTrack(track: StreamingTrackItem): boolean {
    const exists = this.likedTracks.some((t) => t.id === track.id);
    if (exists) {
      this.likedTracks = this.likedTracks.filter((t) => t.id !== track.id);
    } else {
      this.likedTracks = [track, ...this.likedTracks].slice(0, MAX_LIKED_ITEMS);
    }
    try {
      localStorage.setItem(LIKED_STORAGE_KEY, JSON.stringify(this.likedTracks));
    } catch {
      // ignore storage errors
    }
    return !exists;
  }

  public getSavedPlaylists(): readonly StreamingPlaylistSummary[] {
    return this.savedPlaylists;
  }

  public savePlaylist(summary: StreamingPlaylistSummary): void {
    const filtered = this.savedPlaylists.filter((p) => p.id !== summary.id);
    filtered.unshift(summary);
    this.savedPlaylists = filtered.slice(0, MAX_SAVED_PLAYLISTS);
    try {
      localStorage.setItem(PLAYLISTS_STORAGE_KEY, JSON.stringify(this.savedPlaylists));
    } catch {
      // ignore storage errors
    }
  }

  public removeSavedPlaylist(id: string): void {
    this.savedPlaylists = this.savedPlaylists.filter((p) => p.id !== id);
    try {
      localStorage.setItem(PLAYLISTS_STORAGE_KEY, JSON.stringify(this.savedPlaylists));
    } catch {
      // ignore storage errors
    }
  }

  public async fetchYouTubePlaylist(
    urlOrId: string,
    signal?: AbortSignal
  ): Promise<StreamingPlaylistPayload> {
    const playlistId = extractYouTubePlaylistId(urlOrId);
    if (!playlistId) {
      throw new Error('Некорректная ссылка на плейлист YouTube Music');
    }

    const token = this.connections.youtubeAccessToken.trim();
    const headers: Record<string, string> = {};
    if (token) {
      headers['X-Stream-Auth'] = `Bearer ${token}`;
    }

    let data: YoutubePlaylistApiResponse | null = null;
    if (canUseVercelStreamProxy() && !getNativeProxy()) {
      const apiUrl = `/api/youtube-playlist?list=${encodeURIComponent(playlistId)}`;
      const res = await fetch(apiUrl, { method: 'GET', headers, signal });
      const parsed = (await res.json().catch(() => ({}))) as YoutubePlaylistApiResponse;
      if (!res.ok) {
        throw new Error(parsed.error || `Playlist HTTP ${res.status}`);
      }
      data = parsed;
    } else if (token) {
      const apiUrl =
        `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails` +
        `&playlistId=${encodeURIComponent(playlistId)}&maxResults=50`;
      const raw = (await fetchJsonCrossPlatform(apiUrl, { Authorization: `Bearer ${token}` }, signal)) as {
        items?: Array<{
          snippet?: {
            title?: string;
            channelTitle?: string;
            videoOwnerChannelTitle?: string;
            resourceId?: { videoId?: string };
            thumbnails?: { medium?: { url?: string }; high?: { url?: string } };
          };
          contentDetails?: { videoId?: string };
        }>;
      };
      const tracks: YoutubePlaylistTrackDto[] = [];
      for (const item of raw.items ?? []) {
        const vid = (item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId ?? '').trim();
        const title = (item.snippet?.title ?? '').trim();
        if (!vid || !title || title === 'Deleted video' || title === 'Private video') continue;
        tracks.push({
          videoId: vid,
          title,
          artist: (item.snippet?.videoOwnerChannelTitle ?? item.snippet?.channelTitle ?? 'YouTube Music').replace(/\s*-\s*Topic$/i, ''),
          durationSec: 0,
          artworkUrl:
            item.snippet?.thumbnails?.medium?.url ??
            item.snippet?.thumbnails?.high?.url ??
            `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          watchUrl: `https://music.youtube.com/watch?v=${vid}`,
        });
      }
      data = {
        playlistId,
        title: `YouTube Playlist (${playlistId.slice(0, 10)})`,
        author: 'YouTube Music',
        trackCount: tracks.length,
        tracks,
      };
    } else {
      const nativeProxy = getNativeProxy();
      if (nativeProxy) {
        const rssUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`;
        const rssRes = await nativeProxy.fetchJson({ url: rssUrl });
        if (rssRes.status >= 200 && rssRes.status < 300 && rssRes.body) {
          const xml = rssRes.body;
          const titleMatch = /<feed[\s\S]*?<title>([\s\S]*?)<\/title>/i.exec(xml);
          const entryRe = /<entry>([\s\S]*?)<\/entry>/gi;
          const tracks: YoutubePlaylistTrackDto[] = [];
          let m: RegExpExecArray | null;
          while ((m = entryRe.exec(xml)) !== null && tracks.length < 100) {
            const blk = m[1];
            const vid = /<yt:videoId>([^<]+)<\/yt:videoId>/i.exec(blk)?.[1]?.trim() ?? '';
            const t = /<title>([\s\S]*?)<\/title>/i.exec(blk)?.[1]?.trim() ?? '';
            const a = /<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/i.exec(blk)?.[1]?.trim() ?? '';
            if (!vid || !t) continue;
            tracks.push({
              videoId: vid,
              title: t,
              artist: a.replace(/\s*-\s*Topic$/i, '') || 'YouTube Music',
              durationSec: 0,
              artworkUrl: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
              watchUrl: `https://music.youtube.com/watch?v=${vid}`,
            });
          }
          data = {
            playlistId,
            title: titleMatch?.[1]?.trim() || `YouTube Playlist (${playlistId.slice(0, 10)})`,
            author: 'YouTube Music',
            trackCount: tracks.length,
            tracks,
          };
        }
      }
    }

    const dtoTracks = data?.tracks ?? [];
    if (dtoTracks.length === 0) {
      throw new Error(
        data?.error ||
          'Плейлист пустой или приватный. Откройте доступ «По ссылке / Открытый» в YouTube Music или войдите в аккаунт YouTube.'
      );
    }

    const mappedTracks = dtoTracks.map((row) => this.mapYoutubeDtoToTrack(row));
    const payload: StreamingPlaylistPayload = {
      id: playlistId,
      provider: 'youtube_music',
      title: data?.title || `YouTube Playlist (${playlistId.slice(0, 10)})`,
      author: data?.author || 'YouTube Music',
      url: `https://music.youtube.com/playlist?list=${playlistId}`,
      trackCount: mappedTracks.length,
      artworkUrl: mappedTracks[0]?.artworkUrl ?? null,
      tracks: mappedTracks,
    };

    this.savePlaylist({
      id: payload.id,
      provider: payload.provider,
      title: payload.title,
      author: payload.author,
      url: payload.url,
      trackCount: payload.trackCount,
      artworkUrl: payload.artworkUrl,
    });
    return payload;
  }

  public async fetchYouTubeLikedTracks(signal?: AbortSignal): Promise<StreamingTrackItem[]> {
    const token = this.connections.youtubeAccessToken.trim();
    if (!token) {
      throw new Error('Войдите в аккаунт YouTube, чтобы синхронизировать лайкнутые треки');
    }

    let dtoTracks: YoutubePlaylistTrackDto[] = [];
    if (canUseVercelStreamProxy() && !getNativeProxy()) {
      const res = await fetch('/api/youtube-playlist?mode=liked', {
        method: 'GET',
        headers: { 'X-Stream-Auth': `Bearer ${token}` },
        signal,
      });
      const parsed = (await res.json().catch(() => ({}))) as YoutubePlaylistApiResponse;
      if (res.status === 401) {
        this.disconnectYouTubeAccount();
        throw new Error('Сессия YouTube истекла — войдите снова');
      }
      if (!res.ok) {
        throw new Error(parsed.error || `YouTube Liked HTTP ${res.status}`);
      }
      dtoTracks = parsed.tracks ?? [];
    } else {
      const apiUrl =
        'https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&myRating=like&maxResults=50';
      const raw = (await fetchJsonCrossPlatform(apiUrl, { Authorization: `Bearer ${token}` }, signal)) as {
        items?: Array<{
          id?: string;
          snippet?: {
            title?: string;
            channelTitle?: string;
            thumbnails?: { medium?: { url?: string }; high?: { url?: string } };
          };
        }>;
      };
      for (const item of raw.items ?? []) {
        const vid = (item.id ?? '').trim();
        const title = (item.snippet?.title ?? '').trim();
        if (!vid || !title) continue;
        dtoTracks.push({
          videoId: vid,
          title,
          artist: (item.snippet?.channelTitle ?? 'YouTube Music').replace(/\s*-\s*Topic$/i, ''),
          durationSec: 0,
          artworkUrl:
            item.snippet?.thumbnails?.medium?.url ??
            item.snippet?.thumbnails?.high?.url ??
            `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          watchUrl: `https://music.youtube.com/watch?v=${vid}`,
        });
      }
    }

    return dtoTracks.map((row) => this.mapYoutubeDtoToTrack(row));
  }

  public async fetchYouTubeUserPlaylists(signal?: AbortSignal): Promise<StreamingPlaylistSummary[]> {
    const token = this.connections.youtubeAccessToken.trim();
    if (!token) return [];
    if (canUseVercelStreamProxy() && !getNativeProxy()) {
      const res = await fetch('/api/youtube-playlist?mode=my-playlists', {
        method: 'GET',
        headers: { 'X-Stream-Auth': `Bearer ${token}` },
        signal,
      });
      if (!res.ok) return [];
      const parsed = (await res.json().catch(() => ({}))) as YoutubeUserPlaylistsApiResponse;
      return (parsed.playlists ?? [])
        .filter((p): p is { id: string; title: string; itemCount?: number; artworkUrl?: string | null } =>
          Boolean(p.id && p.title)
        )
        .map((p) => ({
          id: p.id,
          provider: 'youtube_music' as const,
          title: p.title,
          author: 'YouTube Account',
          url: `https://music.youtube.com/playlist?list=${p.id}`,
          trackCount: p.itemCount ?? 0,
          artworkUrl: p.artworkUrl ?? null,
        }));
    }
    return [];
  }

  public async resolvePlayableStream(
    track: StreamingTrackItem,
    signal?: AbortSignal
  ): Promise<StreamingTrackItem> {
    if (track.streamUrl && isSafeStreamUrl(track.streamUrl)) {
      return track;
    }

    const cached = this.resolvedStreamCache.get(track.id);
    if (cached) {
      return {
        ...track,
        streamUrl: cached.streamUrl,
        isPreview: cached.isPreview,
        format: cached.format,
        durationSec: track.durationSec || cached.durationSec,
      };
    }

    // 1. Custom YouTube audio endpoint if configured
    const customEp = this.connections.youtubeStreamEndpoint.trim();
    if (track.provider === 'youtube_music' && customEp && track.externalUrl) {
      const resolvedUrl = customEp.includes('{url}')
        ? customEp.replace('{url}', encodeURIComponent(track.externalUrl))
        : `${customEp}${customEp.includes('?') ? '&' : '?'}url=${encodeURIComponent(track.externalUrl)}`;
      if (isSafeHttpsUrl(resolvedUrl)) {
        const next: StreamingTrackItem = {
          ...track,
          streamUrl: resolvedUrl,
          isPreview: false,
          format: 'FULL',
        };
        this.resolvedStreamCache.set(track.id, {
          streamUrl: resolvedUrl,
          isPreview: false,
          format: 'FULL',
          durationSec: track.durationSec,
        });
        return next;
      }
    }

    // 2. Full-length Vercel YouTube Audio endpoint (/api/youtube-audio?v=<videoId>) — ZERO 30s cap!
    const ytVid = extractYouTubeVideoId(track.id) ?? extractYouTubeVideoId(track.externalUrl);
    if (ytVid && canUseVercelStreamProxy() && !getNativeProxy()) {
      const fullUrl = `/api/youtube-audio?v=${encodeURIComponent(ytVid)}`;
      this.resolvedStreamCache.set(track.id, {
        streamUrl: fullUrl,
        isPreview: false,
        format: 'FULL',
        durationSec: track.durationSec,
      });
      return {
        ...track,
        streamUrl: fullUrl,
        isPreview: false,
        format: 'FULL',
      };
    }

    const searchPhrase = `${track.artist} ${track.title}`
      .replace(/\([^)]*(?:official|video|audio|lyrics|hd|4k|visualizer)[^)]*\)/gi, '')
      .replace(/\[[^\]]*(?:official|video|audio|lyrics|hd|4k)[^\]]*\]/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

    // 3. Full-length YouTube Music search match on Vercel/PWA (returns full 3-8 min track)
    if (canUseVercelStreamProxy() && !getNativeProxy() && searchPhrase) {
      const ytMatches = await this.searchYouTubeFullCatalog(searchPhrase, signal);
      const ytBest = ytMatches.find((m) => m.streamUrl && isSafeStreamUrl(m.streamUrl));
      if (ytBest?.streamUrl) {
        this.resolvedStreamCache.set(track.id, {
          streamUrl: ytBest.streamUrl,
          isPreview: false,
          format: 'FULL',
          durationSec: ytBest.durationSec,
        });
        return {
          ...track,
          streamUrl: ytBest.streamUrl,
          isPreview: false,
          format: 'FULL',
          durationSec: track.durationSec || ytBest.durationSec,
          artworkUrl: track.artworkUrl ?? ytBest.artworkUrl,
        };
      }
    }

    // 4. Full-length Audius open DJ catalog match (zero 30s limit!)
    if (searchPhrase) {
      const audiusMatches = await this.searchAudiusFullCatalog(searchPhrase, track.provider, signal);
      const audiusBest = audiusMatches.find((m) => m.streamUrl && isSafeStreamUrl(m.streamUrl));
      if (audiusBest?.streamUrl) {
        this.resolvedStreamCache.set(track.id, {
          streamUrl: audiusBest.streamUrl,
          isPreview: false,
          format: 'FULL',
          durationSec: audiusBest.durationSec,
        });
        return {
          ...track,
          streamUrl: audiusBest.streamUrl,
          isPreview: false,
          format: 'FULL',
          durationSec: track.durationSec || audiusBest.durationSec,
          artworkUrl: track.artworkUrl ?? audiusBest.artworkUrl,
        };
      }
    }

    // 5. Last-resort fallback: Apple/iTunes catalog preview
    let matches = await this.searchAppleCatalog(searchPhrase, track.provider, 5, signal);
    if (matches.length === 0 && track.title.trim()) {
      matches = await this.searchAppleCatalog(track.title.trim(), track.provider, 5, signal);
    }
    const best = matches.find((m) => m.streamUrl && isSafeHttpsUrl(m.streamUrl));
    if (!best || !best.streamUrl) {
      throw new Error(`Аудиопоток не найден для «${track.title}»`);
    }

    this.resolvedStreamCache.set(track.id, {
      streamUrl: best.streamUrl,
      isPreview: best.isPreview,
      format: best.format,
      durationSec: best.durationSec,
    });
    return {
      ...track,
      streamUrl: best.streamUrl,
      isPreview: best.isPreview,
      format: best.format,
      durationSec: track.durationSec || best.durationSec,
      artworkUrl: track.artworkUrl ?? best.artworkUrl,
    };
  }

  public async search(
    rawQuery: string,
    filter: StreamingFilterId = 'all',
    signal?: AbortSignal
  ): Promise<StreamingTrackItem[]> {
    const query = rawQuery.trim();
    if (!query) return [];

    // 0. YouTube / YouTube Music playlist URL -> import entire playlist!
    const ytPlaylistId = extractYouTubePlaylistId(query);
    if (ytPlaylistId) {
      const pl = await this.fetchYouTubePlaylist(ytPlaylistId, signal);
      return pl.tracks;
    }

    // 1. Direct URL or Spotify URI detection -> resolve exact track immediately
    const detected = detectProviderFromUrl(query);
    if (detected) {
      const resolved = await this.resolveUrl(query, detected, signal);
      return resolved ? [resolved] : [];
    }

    const cacheKey = `${filter}:${query.toLowerCase()}`;
    const cached = this.searchCache.get(cacheKey);
    if (cached) return cached;

    let results: StreamingTrackItem[] = [];

    if (filter === 'spotify' && this.connections.spotifyAccessToken.length > 10) {
      results = await this.searchSpotifyApi(query, signal);
    } else if (filter === 'soundcloud' && this.connections.soundcloudClientId.length > 6) {
      results = await this.searchSoundCloudApi(query, signal);
    }

    // Prioritize FULL-LENGTH tracks (YouTube Music full search on Vercel + Audius full-length catalog)
    if (results.length === 0 && canUseVercelStreamProxy() && !getNativeProxy()) {
      const ytFull = await this.searchYouTubeFullCatalog(query, signal);
      if (ytFull.length > 0) {
        results = ytFull;
      }
    }

    if (results.length === 0) {
      const providerTag: StreamingProviderId = filter === 'all' ? 'soundcloud' : filter;
      const audiusFull = await this.searchAudiusFullCatalog(query, providerTag, signal);
      if (audiusFull.length > 0) {
        results = audiusFull;
      }
    }

    // Last-resort catalog fallback (30s previews) only if full-length sources returned empty
    if (results.length === 0) {
      const providerTag: StreamingProviderId = filter === 'all' ? 'apple_music' : filter;
      results = await this.searchAppleCatalog(query, providerTag, 20, signal);
    }

    if (this.searchCache.size > 24) {
      const firstKey = this.searchCache.keys().next().value as string | undefined;
      if (firstKey) this.searchCache.delete(firstKey);
    }
    this.searchCache.set(cacheKey, results);
    return results;
  }

  public async resolveUrl(
    rawUrl: string,
    kind: StreamingProviderId | 'direct_audio',
    signal?: AbortSignal
  ): Promise<StreamingTrackItem | null> {
    const trimmed = rawUrl.trim();
    if (kind === 'direct_audio') {
      if (!isSafeHttpsUrl(trimmed)) return null;
      const u = new URL(trimmed);
      const leaf = decodeURIComponent(u.pathname.split('/').pop() || 'Direct Stream');
      const title = leaf.replace(/\.[^/.]+$/, '') || 'Direct Stream';
      return {
        id: `direct:${trimmed}`,
        provider: 'apple_music',
        title,
        artist: u.hostname,
        album: 'Direct HTTPS Stream',
        durationSec: 0,
        artworkUrl: null,
        streamUrl: trimmed,
        externalUrl: trimmed,
        genre: 'STREAM',
        isPreview: false,
        format: extFromMimeOrUrl('', trimmed).toUpperCase(),
      };
    }

    if (kind === 'apple_music') {
      const idMatch = /[?&]i=(\d+)|\/(\d{6,})(?:$|\?)/.exec(trimmed);
      if (idMatch) {
        const trackId = idMatch[1] || idMatch[2];
        const lookupUrl = `https://itunes.apple.com/lookup?id=${encodeURIComponent(trackId)}&entity=song`;
        try {
          const data = (await fetchJsonCrossPlatform(lookupUrl, undefined, signal)) as ItunesResponse;
          const first = (data.results ?? [])
            .map((r) => mapItunesRow(r, 'apple_music', trimmed))
            .find((x): x is StreamingTrackItem => x !== null);
          if (first) return first;
        } catch {
          // fall through to slug search
        }
      }
      const slug = trimmed.split('/').filter(Boolean).pop()?.replace(/[-_]+/g, ' ') ?? '';
      if (slug) {
        const hits = await this.searchAppleCatalog(slug, 'apple_music', 5, signal);
        return hits[0] ?? null;
      }
      return null;
    }

    if (kind === 'spotify') {
      const normalized = /^spotify:track:([A-Za-z0-9]+)/i.test(trimmed)
        ? `https://open.spotify.com/track/${trimmed.split(':')[2]}`
        : trimmed;
      const oembedUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(normalized)}`;
      const meta = (await fetchJsonCrossPlatform(oembedUrl, undefined, signal)) as OEmbedResponse;
      const titleText = (meta.title ?? '').trim();
      const authorText = (meta.author_name ?? '').trim();
      const searchStr = `${titleText} ${authorText}`.trim();
      if (!searchStr) return null;
      const matched = await this.searchAppleCatalog(searchStr, 'spotify', 5, signal);
      if (matched[0]) {
        return {
          ...matched[0],
          provider: 'spotify',
          artworkUrl: meta.thumbnail_url ?? matched[0].artworkUrl,
          externalUrl: normalized,
        };
      }
      return null;
    }

    if (kind === 'soundcloud') {
      const oembedUrl = `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(trimmed)}`;
      const meta = (await fetchJsonCrossPlatform(oembedUrl, undefined, signal)) as OEmbedResponse;
      const rawTitle = (meta.title ?? '').replace(/\s+by\s+.+$/i, '').trim();
      const authorText = (meta.author_name ?? '').trim();
      const searchStr = `${rawTitle} ${authorText}`.trim();
      if (!searchStr) return null;
      const matched = await this.searchAppleCatalog(searchStr, 'soundcloud', 5, signal);
      if (matched[0]) {
        return {
          ...matched[0],
          provider: 'soundcloud',
          artworkUrl: meta.thumbnail_url ?? matched[0].artworkUrl,
          externalUrl: trimmed,
        };
      }
      return null;
    }

    if (kind === 'youtube_music') {
      // Optional user-configured audio stream endpoint (e.g. self-hosted Piped/Invidious audio proxy)
      const videoIdMatch = /(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/.exec(trimmed);
      const customBase = this.connections.youtubeStreamEndpoint.trim().replace(/\/+$/, '');
      const oembedUrl = `https://noembed.com/embed?url=${encodeURIComponent(trimmed)}`;
      let titleText = '';
      let authorText = '';
      let thumb: string | null = null;
      try {
        const meta = (await fetchJsonCrossPlatform(oembedUrl, undefined, signal)) as OEmbedResponse;
        titleText = (meta.title ?? '').replace(/\s*[\[(](official|audio|music\s+video|lyrics|hd|4k)[^\])]*[\])]/gi, '').trim();
        authorText = (meta.author_name ?? '').replace(/\s*-\s*Topic$/i, '').trim();
        thumb = meta.thumbnail_url ?? null;
      } catch {
        // ignore oembed failure
      }

      if (videoIdMatch && customBase && isSafeHttpsUrl(customBase)) {
        const directUrl = `${customBase}/streams/${encodeURIComponent(videoIdMatch[1])}`;
        return {
          id: `youtube_music:${videoIdMatch[1]}`,
          provider: 'youtube_music',
          title: titleText || `YouTube Music (${videoIdMatch[1]})`,
          artist: authorText || 'YouTube Music',
          album: 'Custom Stream Endpoint',
          durationSec: 0,
          artworkUrl: thumb,
          streamUrl: directUrl,
          externalUrl: trimmed,
          genre: 'STREAM',
          isPreview: false,
          format: 'M4A',
        };
      }

      if (videoIdMatch && canUseVercelStreamProxy() && !getNativeProxy()) {
        return {
          id: `yt:${videoIdMatch[1]}`,
          provider: 'youtube_music',
          title: titleText || `YouTube Music (${videoIdMatch[1]})`,
          artist: authorText || 'YouTube Music',
          album: 'YouTube Music',
          durationSec: 0,
          artworkUrl: thumb ?? `https://i.ytimg.com/vi/${videoIdMatch[1]}/hqdefault.jpg`,
          streamUrl: `/api/youtube-audio?v=${encodeURIComponent(videoIdMatch[1])}`,
          externalUrl: trimmed,
          genre: null,
          isPreview: false,
          format: 'FULL',
        };
      }

      const searchStr = `${titleText} ${authorText}`.trim();
      if (!searchStr) return null;
      const audiusMatched = await this.searchAudiusFullCatalog(searchStr, 'youtube_music', signal);
      if (audiusMatched[0]) {
        return {
          ...audiusMatched[0],
          provider: 'youtube_music',
          artworkUrl: thumb ?? audiusMatched[0].artworkUrl,
          externalUrl: trimmed,
        };
      }
      const matched = await this.searchAppleCatalog(searchStr, 'youtube_music', 5, signal);
      if (matched[0]) {
        return {
          ...matched[0],
          provider: 'youtube_music',
          artworkUrl: thumb ?? matched[0].artworkUrl,
          externalUrl: trimmed,
        };
      }
      return null;
    }

    return null;
  }

  public async fetchTrackAsAudioFile(
    rawTrack: StreamingTrackItem,
    signal?: AbortSignal
  ): Promise<{ file: File; artworkUrl: string | null }> {
    const track =
      rawTrack.streamUrl && isSafeStreamUrl(rawTrack.streamUrl)
        ? rawTrack
        : await this.resolvePlayableStream(rawTrack, signal);
    let streamUrl = track.streamUrl?.trim() ?? '';
    if (!streamUrl || !isSafeStreamUrl(streamUrl)) {
      throw new Error('Playable audio stream unavailable for this track');
    }

    const maxBytes = isIosRuntime() ? MAX_IOS_AUDIO_BYTES : MAX_DESKTOP_AUDIO_BYTES;
    const baseName = sanitizeFilename(`${track.artist} - ${track.title}`);
    const nativeProxy = getNativeProxy();

    if (nativeProxy && isSafeHttpsUrl(streamUrl)) {
      const res = await nativeProxy.fetchAudioBase64({
        url: streamUrl,
        maxBytes,
      });
      if (res.status < 200 || res.status >= 300 || !res.dataBase64) {
        throw new Error(`Stream download failed (HTTP ${res.status})`);
      }
      const bytes = decodeBase64ToBytes(res.dataBase64);
      const mime = res.mimeType || 'audio/mp4';
      const ext = extFromMimeOrUrl(mime, streamUrl);
      const file = new File([bytes], `${baseName}.${ext}`, { type: mime });
      this.recordRecentTrack(track);
      return { file, artworkUrl: track.artworkUrl };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 24000);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      let res: Response;
      try {
        res = await fetch(streamUrl, { signal: controller.signal });
        if (!res.ok) {
          throw new Error(`Stream download failed (HTTP ${res.status})`);
        }
      } catch (directErr) {
        if (controller.signal.aborted) {
          throw directErr;
        }
        // If /api/youtube-audio failed (e.g. DRM/age-restricted video), try Audius full-length match by title+artist!
        if (streamUrl.startsWith('/api/youtube-audio?')) {
          const phrase = `${track.artist} ${track.title}`.trim();
          const audius = phrase ? await this.searchAudiusFullCatalog(phrase, track.provider, controller.signal) : [];
          const fallbackTrack = audius.find((a) => a.streamUrl && isSafeHttpsUrl(a.streamUrl));
          if (fallbackTrack?.streamUrl) {
            streamUrl = fallbackTrack.streamUrl;
            res = await fetch(streamUrl, { signal: controller.signal });
            if (!res.ok && canUseVercelStreamProxy()) {
              res = await fetch(buildVercelProxyUrl(streamUrl), { signal: controller.signal });
            }
            if (!res.ok) throw directErr;
          } else {
            throw directErr;
          }
        } else if (canUseVercelStreamProxy() && isSafeHttpsUrl(streamUrl)) {
          res = await fetch(buildVercelProxyUrl(streamUrl), { signal: controller.signal });
          if (!res.ok) {
            throw new Error(`Stream download failed (HTTP ${res.status})`);
          }
        } else {
          throw directErr;
        }
      }
      const contentLen = Number.parseInt(res.headers.get('content-length') ?? '0', 10);
      if (Number.isFinite(contentLen) && contentLen > maxBytes) {
        throw new Error(`Stream exceeds ${(maxBytes / (1024 * 1024)).toFixed(0)} MB mobile memory safety cap`);
      }
      const arr = await res.arrayBuffer();
      if (arr.byteLength === 0 || arr.byteLength > maxBytes) {
        throw new Error(
          arr.byteLength === 0
            ? 'Empty audio stream received'
            : `Stream exceeds ${(maxBytes / (1024 * 1024)).toFixed(0)} MB mobile memory safety cap`
        );
      }
      const mime = res.headers.get('content-type') || 'audio/mp4';
      const ext = extFromMimeOrUrl(mime, streamUrl);
      const file = new File([arr], `${baseName}.${ext}`, { type: mime });
      this.recordRecentTrack(track);
      return { file, artworkUrl: track.artworkUrl };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private async searchYouTubeFullCatalog(
    query: string,
    signal?: AbortSignal
  ): Promise<StreamingTrackItem[]> {
    try {
      const res = await fetch(
        `/api/youtube-playlist?mode=search&q=${encodeURIComponent(query)}`,
        { method: 'GET', signal }
      );
      if (!res.ok) return [];
      const data = (await res.json()) as YoutubePlaylistApiResponse;
      return (data.tracks ?? []).map((row) => this.mapYoutubeDtoToTrack(row));
    } catch {
      return [];
    }
  }

  private async searchAudiusFullCatalog(
    query: string,
    providerTag: StreamingProviderId,
    signal?: AbortSignal
  ): Promise<StreamingTrackItem[]> {
    const url =
      `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=artss_dj`;
    try {
      const data = (await fetchJsonCrossPlatform(url, undefined, signal)) as {
        data?: Array<{
          id?: string;
          title?: string;
          duration?: number;
          genre?: string;
          permalink?: string;
          is_streamable?: boolean;
          user?: { name?: string };
          artwork?: { '480x480'?: string; '150x150'?: string };
        }>;
      };
      const out: StreamingTrackItem[] = [];
      for (const row of data.data ?? []) {
        const id = (row.id ?? '').trim();
        const title = (row.title ?? '').trim();
        const dur = row.duration ?? 0;
        if (!id || !title || row.is_streamable === false || dur < 35 || dur > 1080) continue;
        out.push({
          id: `audius:${id}`,
          provider: providerTag,
          title,
          artist: (row.user?.name ?? 'Artist').trim() || 'Artist',
          album: 'Full Track',
          durationSec: dur,
          artworkUrl: row.artwork?.['480x480'] ?? row.artwork?.['150x150'] ?? null,
          streamUrl: `https://api.audius.co/v1/tracks/${encodeURIComponent(id)}/stream?app_name=artss_dj`,
          externalUrl: row.permalink ? `https://audius.co${row.permalink}` : null,
          genre: row.genre ?? null,
          isPreview: false,
          format: 'MP3',
        });
        if (out.length >= 16) break;
      }
      return out;
    } catch {
      return [];
    }
  }

  private async searchAppleCatalog(
    query: string,
    providerTag: StreamingProviderId,
    limit: number,
    signal?: AbortSignal
  ): Promise<StreamingTrackItem[]> {
    const url =
      `https://itunes.apple.com/search?media=music&entity=song&limit=${Math.min(30, Math.max(1, limit))}` +
      `&term=${encodeURIComponent(query)}`;
    const data = (await fetchJsonCrossPlatform(url, undefined, signal)) as ItunesResponse;
    const out: StreamingTrackItem[] = [];
    for (const row of data.results ?? []) {
      const mapped = mapItunesRow(row, providerTag);
      if (mapped) out.push(mapped);
    }
    return out;
  }

  private async searchSpotifyApi(query: string, signal?: AbortSignal): Promise<StreamingTrackItem[]> {
    const token = this.connections.spotifyAccessToken.trim();
    if (!token) return [];
    const url = `https://api.spotify.com/v1/search?type=track&limit=18&q=${encodeURIComponent(query)}`;
    try {
      const data = (await fetchJsonCrossPlatform(
        url,
        { Authorization: `Bearer ${token}` },
        signal
      )) as SpotifySearchResponse;
      const items = data.tracks?.items ?? [];
      const out: StreamingTrackItem[] = [];
      for (const row of items) {
        const title = (row.name ?? '').trim();
        const artist = (row.artists ?? [])
          .map((a) => a.name ?? '')
          .filter(Boolean)
          .join(', ');
        const preview = (row.preview_url ?? '').trim();
        if (!title || !preview || !isSafeHttpsUrl(preview)) continue;
        out.push({
          id: `spotify:${row.id ?? title}`,
          provider: 'spotify',
          title,
          artist: artist || 'Spotify Artist',
          album: row.album?.name ?? '',
          durationSec: row.duration_ms ? Math.max(1, Math.round(row.duration_ms / 1000)) : 30,
          artworkUrl: row.album?.images?.[1]?.url ?? row.album?.images?.[0]?.url ?? null,
          streamUrl: preview,
          externalUrl: row.external_urls?.spotify ?? null,
          genre: null,
          isPreview: true,
          format: 'MP3',
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  private async searchSoundCloudApi(query: string, signal?: AbortSignal): Promise<StreamingTrackItem[]> {
    const clientId = this.connections.soundcloudClientId.trim();
    if (!clientId) return [];
    const url =
      `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&limit=16` +
      `&client_id=${encodeURIComponent(clientId)}`;
    try {
      const data = (await fetchJsonCrossPlatform(url, undefined, signal)) as SoundCloudSearchResponse;
      const out: StreamingTrackItem[] = [];
      for (const row of data.collection ?? []) {
        const title = (row.title ?? '').trim();
        const progressive = row.media?.transcodings?.find(
          (t) => t.format?.protocol === 'progressive' && t.url && isSafeHttpsUrl(t.url)
        );
        if (!title || !progressive?.url) continue;
        const streamEndpoint = `${progressive.url}?client_id=${encodeURIComponent(clientId)}`;
        try {
          const resolved = (await fetchJsonCrossPlatform(streamEndpoint, undefined, signal)) as {
            url?: string;
          };
          if (!resolved.url || !isSafeHttpsUrl(resolved.url)) continue;
          out.push({
            id: `soundcloud:${row.id ?? title}`,
            provider: 'soundcloud',
            title,
            artist: row.user?.username ?? 'SoundCloud Artist',
            album: 'SoundCloud',
            durationSec: row.duration ? Math.max(1, Math.round(row.duration / 1000)) : 0,
            artworkUrl: row.artwork_url ? row.artwork_url.replace('-large', '-t300x300') : null,
            streamUrl: resolved.url,
            externalUrl: row.permalink_url ?? null,
            genre: row.genre ?? null,
            isPreview: false,
            format: 'MP3',
          });
        } catch {
          // skip tracks that cannot resolve progressive stream
        }
        if (out.length >= 10) break;
      }
      return out;
    } catch {
      return [];
    }
  }

  private mapYoutubeDtoToTrack(row: YoutubePlaylistTrackDto): StreamingTrackItem {
    const fullUrl =
      canUseVercelStreamProxy() && !getNativeProxy() && row.videoId
        ? `/api/youtube-audio?v=${encodeURIComponent(row.videoId)}`
        : null;
    return {
      id: `yt:${row.videoId}`,
      provider: 'youtube_music',
      title: row.title,
      artist: row.artist || 'YouTube Music',
      album: 'YouTube Music',
      durationSec: row.durationSec || 0,
      artworkUrl: row.artworkUrl || `https://i.ytimg.com/vi/${row.videoId}/hqdefault.jpg`,
      streamUrl: fullUrl,
      externalUrl: row.watchUrl || `https://music.youtube.com/watch?v=${row.videoId}`,
      genre: null,
      isPreview: false,
      format: 'FULL',
    };
  }

  private captureOAuthTokenFromHash(): void {
    if (typeof window === 'undefined' || !window.location?.hash) return;
    const rawHash = window.location.hash.replace(/^#/, '');
    if (!rawHash.includes('access_token=')) return;
    const params = new URLSearchParams(rawHash);
    const state = params.get('state');
    const accessToken = params.get('access_token')?.trim() ?? '';
    if (state === 'artss_yt_oauth' && accessToken.length > 16) {
      this.connections = {
        ...this.connections,
        youtubeAccessToken: accessToken,
      };
      try {
        localStorage.setItem(CONNECTIONS_STORAGE_KEY, JSON.stringify(this.connections));
      } catch {
        // ignore storage quota errors
      }
      try {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
      } catch {
        // ignore history errors
      }
    }
  }

  private loadConnections(): StreamingConnectionsConfig {
    try {
      const raw = localStorage.getItem(CONNECTIONS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StreamingConnectionsConfig>;
        return {
          appleMusicToken: typeof parsed.appleMusicToken === 'string' ? parsed.appleMusicToken : '',
          spotifyAccessToken: typeof parsed.spotifyAccessToken === 'string' ? parsed.spotifyAccessToken : '',
          soundcloudClientId: typeof parsed.soundcloudClientId === 'string' ? parsed.soundcloudClientId : '',
          youtubeStreamEndpoint:
            typeof parsed.youtubeStreamEndpoint === 'string' ? parsed.youtubeStreamEndpoint : '',
          googleClientId: typeof parsed.googleClientId === 'string' ? parsed.googleClientId : '',
          youtubeAccessToken: typeof parsed.youtubeAccessToken === 'string' ? parsed.youtubeAccessToken : '',
        };
      }
    } catch {
      // ignore storage errors
    }
    return {
      appleMusicToken: '',
      spotifyAccessToken: '',
      soundcloudClientId: '',
      youtubeStreamEndpoint: '',
      googleClientId: '',
      youtubeAccessToken: '',
    };
  }

  private loadRecent(): StreamingTrackItem[] {
    try {
      const raw = localStorage.getItem(RECENT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          return (parsed as StreamingTrackItem[]).slice(0, MAX_RECENT_ITEMS);
        }
      }
    } catch {
      // ignore storage errors
    }
    return [];
  }

  private loadLiked(): StreamingTrackItem[] {
    try {
      const raw = localStorage.getItem(LIKED_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          return (parsed as StreamingTrackItem[]).slice(0, MAX_LIKED_ITEMS);
        }
      }
    } catch {
      // ignore storage errors
    }
    return [];
  }

  private loadSavedPlaylists(): StreamingPlaylistSummary[] {
    try {
      const raw = localStorage.getItem(PLAYLISTS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          return (parsed as StreamingPlaylistSummary[]).slice(0, MAX_SAVED_PLAYLISTS);
        }
      }
    } catch {
      // ignore storage errors
    }
    return [];
  }
}
