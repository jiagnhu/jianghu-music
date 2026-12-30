// 本地音乐库，由本机服务提供。
let cache = null;

export function toTrack(t) {
  const detail = t.lossless && t.bits && t.sampleRate ? ` ${t.bits}bit/${+(t.sampleRate / 1000).toFixed(1)}k` : t.bitrate ? ` ${t.bitrate}k` : '';
  return {
    source: 'local',
    id: t.id,
    title: t.title,
    artist: t.artist || '未知歌手',
    album: t.album || t.folder || '',
    cover: `/api/library/cover/${t.id}`,
    duration: t.duration || null,
    streams: { [t.lossless ? 'lossless' : 'standard']: { url: `/api/library/audio/${t.id}`, label: t.codec + detail } },
  };
}

async function call(path, method = 'GET', body) {
  const res = await fetch(`/api/library${path}`, {
    method,
    headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `本机服务返回 ${res.status}`);
  cache = { ...data, tracks: data.tracks.map(toTrack) };
  return cache;
}

export const load = () => call('');
export const scan = () => call('/scan', 'POST');
export const addFolder = (path) => call('/folders', 'POST', { path });
export const removeFolder = (path) => call('/folders', 'DELETE', { path });

export async function lyricsText(id, signal) {
  const res = await fetch(`/api/library/lyrics/${id}`, { signal });
  return res.ok ? (await res.json()).text : null;
}

export async function searchTracks(q) {
  const { tracks } = cache || (await load());
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return tracks.filter((t) => {
    const text = `${t.title} ${t.artist} ${t.album}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
