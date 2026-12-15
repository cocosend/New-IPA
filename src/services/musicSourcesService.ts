export interface AudiusTrackResult {
  id: string;
  title: string;
  artist: string;
  durationSec: number;
  genre: string;
  artworkUrl: string | null;
  streamUrl: string;
}

export interface ExternalEmbedMeta {
  provider: 'youtube' | 'soundcloud' | 'radio';
  title: string;
  author: string;
  thumbnailUrl: string | null;
  canonicalUrl: string;
  videoId?: string;
  durationLabel?: string;
  streamUrl?: string;
}

export interface RadioStationResult {
  id: string;
  name: string;
  genre: string;
  bitrate: number;
  country: string;
  streamUrl: string;
}

export async function searchAudiusTracks(query: string): Promise<AudiusTrackResult[]> {
  const res = await fetch(`/api/music/audius?q=${encodeURIComponent(query.trim())}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { tracks?: AudiusTrackResult[] };
  return Array.isArray(data.tracks) ? data.tracks : [];
}

export async function searchYouTubeTracks(query: string): Promise<ExternalEmbedMeta[]> {
  const res = await fetch(`/api/music/youtube?q=${encodeURIComponent(query.trim())}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { items?: ExternalEmbedMeta[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function searchSoundCloudTracks(query: string): Promise<ExternalEmbedMeta[]> {
  const res = await fetch(`/api/music/soundcloud?q=${encodeURIComponent(query.trim())}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { items?: ExternalEmbedMeta[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function searchLiveRadioStreams(genre = 'house'): Promise<RadioStationResult[]> {
  const res = await fetch(`/api/music/radio?q=${encodeURIComponent(genre.trim() || 'house')}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { stations?: RadioStationResult[] };
  return Array.isArray(data.stations) ? data.stations : [];
}

export async function fetchTrackAsFile(streamOrProxyUrl: string, displayTitle: string): Promise<File> {
  const res = await fetch(streamOrProxyUrl);
  if (!res.ok) throw new Error(`Audio fetch failed (${res.status})`);
  const blob = await res.blob();
  const mime = blob.type && blob.type.startsWith('audio/') ? blob.type : 'audio/mpeg';
  const ext = mime.includes('wav')
    ? '.wav'
    : mime.includes('flac')
      ? '.flac'
      : mime.includes('ogg')
        ? '.ogg'
        : mime.includes('mp4')
          ? '.m4a'
          : '.mp3';
  const safeName = displayTitle.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 72) || 'Track';
  const fileName = /\.(wav|mp3|flac|m4a|ogg|aac|aiff|webm)$/i.test(safeName) ? safeName : `${safeName}${ext}`;
  return new File([blob], fileName, { type: mime });
}

export async function fetchDirectAudioUrlAsFile(rawUrl: string): Promise<File> {
  const url = rawUrl.trim();
  if (!/^https:\/\//i.test(url)) throw new Error('Only HTTPS audio URLs are supported');
  const proxyUrl = `/api/music/proxy?url=${encodeURIComponent(url)}`;
  let name = 'Stream Track';
  try {
    const seg = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    if (seg.length > 2) name = seg;
  } catch {
    // keep default
  }
  return fetchTrackAsFile(proxyUrl, name);
}

export async function resolveExternalMediaUrl(rawUrl: string): Promise<ExternalEmbedMeta | null> {
  const url = rawUrl.trim();
  if (!url) return null;
  const res = await fetch(`/api/music/oembed?url=${encodeURIComponent(url)}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return null;
  return (await res.json()) as ExternalEmbedMeta;
}
