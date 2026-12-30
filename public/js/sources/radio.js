// Radio Browser：全球公开网络电台目录。
import { getJson } from '../net.js';

const HOSTS = ['https://de1.api.radio-browser.info', 'https://de2.api.radio-browser.info', 'https://all.api.radio-browser.info'];

export const STATION_GROUPS = [
  { id: 'lossless', name: '无损电台', params: ['codec=FLAC'] },
  { id: 'hq', name: '320k 高音质', params: ['bitrateMin=320&bitrateMax=320'] },
  { id: 'chinese', name: '华语电台', params: ['language=chinese', 'countrycode=CN'] },
];

export function toStation(s) {
  const codec = (s.codec || '').toUpperCase();
  const label = codec === 'FLAC' ? 'FLAC' : [codec === 'UNKNOWN' ? '' : codec, s.bitrate ? `${s.bitrate}k` : ''].filter(Boolean).join(' ') || '电台';
  return {
    source: 'radio',
    id: s.stationuuid,
    title: s.name.trim(),
    artist: [s.country, (s.tags || '').split(',').filter(Boolean).slice(0, 3).join('、')].filter(Boolean).join(' · ') || '网络电台',
    album: '',
    cover: /^https:/.test(s.favicon || '') ? s.favicon : '',
    duration: null,
    live: true,
    streams: { [codec === 'FLAC' ? 'lossless' : 'standard']: { url: s.url_resolved || s.url, label } },
  };
}

async function get(params, signal, limit) {
  let last;
  for (const host of HOSTS) {
    try {
      const url = `${host}/json/stations/search?hidebroken=true&order=votes&reverse=true&limit=${limit}&${params}`;
      return (await getJson(url, { signal, from: '电台目录' })).filter((s) => !s.hls && /^https?:/.test(s.url_resolved || s.url || ''));
    } catch (err) {
      if (signal?.aborted) throw err;
      last = err;
    }
  }
  throw last;
}

// 蜻蜓 FM 的流在不少网络下连不上，排到最后，不删除。
const flaky = (s) => /\.(qtfm\.cn|qingting\.fm)(:\d+)?\//.test(s.url_resolved);

async function collect(list, signal, limit) {
  const seen = new Set();
  const lists = await Promise.all(list.map((p) => get(p, signal, limit)));
  return lists
    .flat()
    .filter((s) => !seen.has(s.url_resolved) && seen.add(s.url_resolved))
    .sort((a, b) => flaky(a) - flaky(b))
    .map(toStation);
}

export const stations = (groupId, { signal } = {}) =>
  collect(STATION_GROUPS.find((g) => g.id === groupId).params, signal, 100);
export const searchStations = (q, { signal } = {}) => collect([`name=${encodeURIComponent(q)}`], signal, 12);
