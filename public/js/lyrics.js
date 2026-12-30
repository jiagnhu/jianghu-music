// 歌词：本地歌曲先用同名 .lrc 或文件里自带的，其余到公开歌词库 LRCLIB 查。
import { lyricsText } from './sources/local.js';

const API = 'https://lrclib.net/api/search';
const SYNC_TOLERANCE = 3; // 时长差在几秒内，才认为时间轴对得上
const missed = new Set();

/** 解析 LRC。带时间轴的返回 synced: true；同一时间的第二行视为翻译。 */
export function parseLyrics(text) {
  const stamp = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const offset = Number(/\[offset:\s*([+-]?\d+)\s*\]/i.exec(text)?.[1] || 0) / 1000;
  const timed = [];
  const plain = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const words = raw.replace(stamp, '').replace(/<\d+:\d+(?:[.:]\d+)?>/g, '').trim();
    const marks = [...raw.matchAll(stamp)];
    for (const [, m, s, f = '0'] of marks) timed.push({ time: Math.max(0, m * 60 + Number(s) + Number(`0.${f}`) - offset), text: words });
    if (!marks.length && !/^\[[a-z#]+:.*\]$/i.test(raw.trim())) plain.push({ text: words });
  }
  if (timed.length) {
    timed.sort((a, b) => a.time - b.time);
    const lines = [];
    for (const line of timed) {
      const last = lines.at(-1);
      if (last && last.time === line.time) {
        if (!last.text) last.text = line.text;
        else if (line.text && line.text !== last.text) last.sub = last.sub ? `${last.sub} ${line.text}` : line.text;
      } else lines.push({ ...line });
    }
    return { synced: true, lines };
  }
  while (plain.length && !plain[0].text) plain.shift();
  while (plain.length && !plain.at(-1).text) plain.pop();
  return { synced: false, lines: plain };
}

/** 当前该亮哪一行，还没开始返回 -1。 */
export function lineAt(lines, time) {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

const plainOf = (text) => parseLyrics(text).lines.map((l) => l.text).join('\n');
const norm = (s) => (s || '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');

/** 去掉「feat.」、现场曲目常见的「>」「*」等，便于查找。 */
export function cleanTitle(title, artist = '') {
  let t = title.trim();
  if (artist && t.toLowerCase().startsWith(`${artist.toLowerCase()} - `)) t = t.slice(artist.length + 3);
  t = t
    .replace(/\s*[([](feat|ft|with|live|remaster|explicit|official|\d+\b)[^)\]]*[)\]]/gi, '')
    .replace(/\s+(feat|ft)\.?\s.*$/i, '')
    .replace(/[\s>*]+$/, '')
    .trim();
  return t || title;
}

/** 从查询结果里挑一份。歌名和歌手必须对得上；时长对不上就只用文字，不用时间轴。 */
export function choose(results, track) {
  const title = norm(cleanTitle(track.title, track.artist));
  const artist = norm(track.artist);
  const same = results
    .filter((r) => {
      const a = norm(r.artistName);
      return norm(cleanTitle(r.trackName || '')) === title && a && artist && (a.includes(artist) || artist.includes(a));
    })
    .map((r) => ({ r, gap: track.duration ? Math.abs(r.duration - track.duration) : Infinity }))
    .sort((a, b) => a.gap - b.gap);
  const synced = same.find((x) => x.gap <= SYNC_TOLERANCE && x.r.syncedLyrics);
  if (synced) return synced.r.syncedLyrics;
  const text = same.find((x) => x.r.plainLyrics || x.r.syncedLyrics);
  return text ? text.r.plainLyrics || plainOf(text.r.syncedLyrics) : null;
}

const saveKey = (track) => `lyrics:${track.source}:${track.id}`;

function remember(track, text) {
  try {
    localStorage.setItem(saveKey(track), text);
  } catch {
    // 存满了就清空旧歌词，下次用到再查
    for (const k of Object.keys(localStorage)) if (k.startsWith('lyrics:')) localStorage.removeItem(k);
  }
}

const unknown = (artist) => !artist || artist === '未知歌手' || artist === '群星' || artist === '佚名';

/** 返回 { synced, lines, from }，没有歌词返回 null。online 为 false 时不联网。 */
export async function findLyrics(track, { signal, online }) {
  if (track.live) return null;
  if (track.source === 'local') {
    const text = await lyricsText(track.id, signal);
    if (text) return { ...parseLyrics(text), from: '来自本地文件' };
  }
  const saved = localStorage.getItem(saveKey(track));
  if (saved) return { ...parseLyrics(saved), from: '来自 LRCLIB' };
  if (!online || missed.has(saveKey(track)) || unknown(track.artist)) return null;
  const params = new URLSearchParams({ track_name: cleanTitle(track.title, track.artist), artist_name: track.artist });
  const res = await fetch(`${API}?${params}`, { signal });
  if (res.status === 429) throw new Error('歌词库现在有点忙，过一会儿再试');
  if (!res.ok) throw new Error(`歌词库返回 ${res.status}`);
  const text = choose(await res.json(), track);
  if (!text) {
    missed.add(saveKey(track));
    return null;
  }
  remember(track, text);
  return { ...parseLyrics(text), from: '来自 LRCLIB' };
}
