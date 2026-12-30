// Audius：独立音乐人自己发布的作品，320k，免费开放收听。
import { getJson } from '../net.js';

const HOST = 'https://api.audius.co/v1';
const APP = 'app_name=music-player';

export function toTrack(t) {
  return {
    source: 'audius',
    id: t.id,
    title: t.title,
    artist: t.user?.name || '佚名',
    album: '',
    cover: t.artwork?.['480x480'] || t.artwork?.['150x150'] || '',
    duration: t.duration || null,
    streams: { standard: { url: `${HOST}/tracks/${encodeURIComponent(t.id)}/stream?${APP}`, label: 'MP3 320k' } },
  };
}

const POOL = 50;

/** 能免费完整收听、没有下架或付费门槛的曲目。 */
export const isPlayable = (t) =>
  t.is_streamable !== false && !t.is_stream_gated && t.access?.stream !== false && !t.is_delete;

/**
 * 按名字搜索时，额外只认证账号。
 * Audius 谁都能上传，未认证账号里有大量冒名盗传的商业歌曲（搜「周杰伦」全是这种）。
 * 但按流派浏览（下面的 browse）用的是平台算法排出的当代原创榜，冒名的极少，所以放宽到 isPlayable，
 * 这样真正的独立音乐人——他们大多没有认证——才进得来。
 */
export const isListed = (t) => isPlayable(t) && !!t.user?.is_verified;

async function get(path, { signal, filter = isListed } = {}) {
  const { data } = await getJson(`${HOST}${path}&${APP}`, { signal, from: 'Audius' });
  return (data || []).filter(filter).map(toTrack);
}

export const trending = ({ signal, limit = 20 } = {}) => get(`/tracks/trending?limit=${POOL}`, { signal }).then((t) => t.slice(0, limit));
export const searchTracks = (q, { signal, limit = 20 } = {}) =>
  get(`/tracks/search?query=${encodeURIComponent(q)}&limit=${POOL}`, { signal }).then((t) => t.slice(0, limit));

// 「独立音乐」页的流派。hot 为综合热门，其余按 Audius 的流派取当代榜单。
export const BROWSE = [
  { id: 'hot', name: '热门' },
  { id: 'electronic', name: '电子', genre: 'Electronic' },
  { id: 'hiphop', name: '嘻哈', genre: 'Hip-Hop/Rap' },
  { id: 'house', name: 'House', genre: 'House' },
  { id: 'techno', name: 'Techno', genre: 'Techno' },
  { id: 'dnb', name: '鼓打贝斯', genre: 'Drum & Bass' },
  { id: 'lofi', name: 'Lo-Fi', genre: 'Lo-Fi' },
  { id: 'ambient', name: '氛围', genre: 'Ambient' },
  { id: 'pop', name: '流行', genre: 'Pop' },
  { id: 'rock', name: '摇滚', genre: 'Rock' },
  { id: 'rnb', name: 'R&B', genre: 'R&B/Soul' },
  { id: 'jazz', name: '爵士', genre: 'Jazz' },
  { id: 'folk', name: '民谣', genre: 'Folk' },
  { id: 'world', name: '世界音乐', genre: 'World' },
];

/** 按流派浏览当代独立音乐。未知流派退回综合热门。 */
export function browse(id, { signal, limit = 60 } = {}) {
  const g = BROWSE.find((x) => x.id === id) || BROWSE[0];
  const genre = g.genre ? `&genre=${encodeURIComponent(g.genre)}` : '';
  return get(`/tracks/trending?limit=100${genre}`, { signal, filter: isPlayable }).then((t) => t.slice(0, limit));
}
