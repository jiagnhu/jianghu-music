// Internet Archive：无损唱片与现场录音。
// 全站搜索会混进盗传的商业唱片和播客，所以只取授权可靠的馆藏：
//   netlabels = 网络厂牌以 CC 授权发布的专辑；etree = 乐队允许录音传播的现场；CLASSICS = 逐一挑选的公版/CC 录音。
import { getJson } from '../net.js';

const HOST = 'https://archive.org';
const LOSSLESS = '(format:Flac OR format:"24bit Flac")';
const LABELS = '(collection:netlabels AND mediatype:audio AND licenseurl:*creativecommons*)';
const LIVE = '(collection:etree AND mediatype:etree)';
// 中文老唱片：只取 78rpm 保存馆藏里标为中文的历史录音，都已进入公有领域。
// 不按语言直接搜全站——那样会混进别人盗传的商业专辑。老唱片多为 78 转的转录，不强求无损。
const CHINESE = 'collection:78rpm AND language:(chi OR zho OR Chinese OR Mandarin OR Cantonese)';
// 日本音乐：78 转公版老唱片 + CC 授权的网络厂牌（动漫改编、电子等）。
// 只认 78rpm 和 netlabels 两个干净来源，把盗传的商业专辑、游戏与动画原声挡在外面。
const JAPANESE = '(collection:78rpm OR (collection:netlabels AND licenseurl:*creativecommons*)) AND language:(jpn OR Japanese)';
const CLASSICS = [
  'OpenGoldbergVariations',
  'bach-well-tempered-clavier-book-1',
  'MusopenCollectionAsFlac',
  'musopen-chopin-complete-works-flac',
  'nineinchnails_ghosts_I_IV',
];
const PICKS = `identifier:(${CLASSICS.join(' OR ')})`;
// 疗愈：逐一挑选的平静钢琴，公有领域或 CC。心情很低的时候，放上就好。
const CALM = [
  'satie-gnossienne-gymnopedie',
  'satie_gymnopedieI_20251213',
  'musopen-chopin-complete-works-flac',
  'OpenGoldbergVariations',
  'ClairDeLunedebussy',
  'ThreeGnossiennesErikSatie',
  '78_air-on-the-g-string_bach_gbia0012890a',
];

export const GENRES = [
  { id: 'classical', name: '古典与钢琴', query: `(${LABELS} AND subject:(classical OR piano)) OR ${PICKS}` },
  { id: 'calm', name: '疗愈', query: `identifier:(${CALM.join(' OR ')})`, anyFormat: true },
  { id: 'jazz', name: '爵士', query: `${LABELS} AND subject:jazz` },
  { id: 'folk', name: '民谣与原声', query: `${LABELS} AND subject:(folk OR acoustic)` },
  { id: 'rock', name: '摇滚', query: `${LABELS} AND subject:rock` },
  { id: 'electronic', name: '电子', query: `${LABELS} AND subject:electronic` },
  { id: 'ambient', name: '氛围', query: `${LABELS} AND subject:ambient` },
  { id: 'live', name: '24bit 现场', query: `${LIVE} AND format:"24bit Flac" AND NOT collection:stream_only` },
  { id: 'chinese', name: '华语老唱片', query: CHINESE, anyFormat: true },
  { id: 'japanese', name: '日本音乐', query: JAPANESE, anyFormat: true },
];

const first = (v) => (Array.isArray(v) ? v[0] : v);
const coverOf = (id) => `${HOST}/services/img/${encodeURIComponent(id)}`;

/**
 * 老唱片的 ID3 标签常是 GBK 编码，被错当成单字节编码读出后变成乱码（如「ÎºçåÇä¡¶…」）。
 * 把每个字符还原成原始字节，再按 GB18030 解码，能把它恢复成中文；正常标题不受影响。
 */
export function fixText(value) {
  const s = first(value);
  if (typeof s !== 'string' || !s) return s;
  const latin = (s.match(/[\u0080-\u00ff]/g) || []).length;
  const garbled = !/[\u3400-\u9fff]/.test(s) && [...s].every((c) => c.charCodeAt(0) < 256) && latin / s.length > 0.3;
  if (!garbled) return s;
  try {
    const bytes = Uint8Array.from([...s], (c) => c.charCodeAt(0) & 0xff);
    const out = new TextDecoder('gb18030').decode(bytes);
    return /[\u3400-\u9fff]/.test(out) ? out : s; // 只有确实还原出中文才采用
  } catch {
    return s;
  }
}

export function licenseName(url) {
  const u = first(url) || '';
  if (/publicdomain|\/zero\//.test(u)) return '公有领域';
  const m = /licenses\/([a-z-]+)\//.exec(u);
  return m ? `CC ${m[1].toUpperCase()}` : '';
}

function toAlbum(doc) {
  return {
    id: doc.identifier,
    title: fixText(doc.title) || doc.identifier,
    artist: fixText(doc.creator) || '群星',
    cover: coverOf(doc.identifier),
    year: String(first(doc.date) || '').slice(0, 4),
    license: licenseName(doc.licenseurl),
  };
}

async function query(q, { rows = 24, page = 1, signal } = {}) {
  const params = new URLSearchParams({ q, rows, page, output: 'json' });
  for (const f of ['identifier', 'title', 'creator', 'date', 'licenseurl']) params.append('fl[]', f);
  params.append('sort[]', 'downloads desc');
  const { response } = await getJson(`${HOST}/advancedsearch.php?${params}`, { signal, from: 'Internet Archive' });
  if (!response) throw new Error('Internet Archive 没有返回结果');
  return { total: response.numFound, albums: response.docs.map(toAlbum) };
}

/** 用户输入里的检索语法符号全部去掉，避免拼出非法查询。 */
export function cleanTerms(text) {
  return text
    .replace(/[+\-!(){}[\]^"~*?:\\/&|<>=]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => (/^(AND|OR|NOT|TO)$/.test(t) ? t.toLowerCase() : t));
}

export async function searchAlbums(text, opts) {
  const terms = cleanTerms(text);
  if (!terms.length) return { total: 0, albums: [] };
  const words = terms.join(' AND ');
  return query(
    `(${LABELS} OR ${LIVE} OR ${PICKS}) AND ${LOSSLESS} AND (title:(${words}) OR creator:(${words}) OR subject:(${words}))`,
    opts,
  );
}

/** 某个曲风的最终查询串。多数曲风只要无损；老唱片这类标了 anyFormat 的不强求格式。 */
export function genreQuery(id) {
  const genre = GENRES.find((g) => g.id === id);
  if (!genre) throw new Error('没有这个曲风');
  return genre.anyFormat ? genre.query : `(${genre.query}) AND ${LOSSLESS}`;
}

export function genreAlbums(id, opts) {
  return query(genreQuery(id), opts);
}

export async function classics(opts) {
  const { albums } = await query(PICKS, opts);
  return albums.sort((a, b) => CLASSICS.indexOf(a.id) - CLASSICS.indexOf(b.id));
}

function qualityOf(format = '') {
  if (/^24bit flac$/i.test(format)) return { tier: 'lossless', rank: 2, label: '24bit FLAC' };
  if (/^flac$/i.test(format)) return { tier: 'lossless', rank: 1, label: 'FLAC' };
  const kbps = /^(\d+)kbps mp3$/i.exec(format);
  if (kbps) return { tier: 'standard', rank: Number(kbps[1]), label: `MP3 ${kbps[1]}k` };
  if (/^vbr mp3$/i.test(format)) return { tier: 'standard', rank: 250, label: 'MP3 VBR' };
  if (/^mp3$/i.test(format)) return { tier: 'standard', rank: 200, label: 'MP3' };
  if (/^ogg vorbis$/i.test(format)) return { tier: 'standard', rank: 100, label: 'OGG' };
  return null;
}

export function parseLength(v) {
  if (!v) return null;
  const parts = String(v).split(':').map(Number);
  if (parts.some(Number.isNaN)) return null;
  return parts.reduce((sum, n) => sum * 60 + n, 0) || null;
}

const stemOf = (name) => name.replace(/\.[^./]+$/, '').replace(/_(vbr|\d+kb)$/i, '');

/** 有些专辑的无损和有损文件名对不上，按歌名把落单的两半配起来。 */
function pairByTitle(songs) {
  const loose = songs.filter((s) => s.title && !s.streams.lossless);
  const used = new Set();
  for (const song of songs) {
    if (!song.title || song.streams.standard) continue;
    const mate = loose.find((s) => !used.has(s) && s.title.toLowerCase() === song.title.toLowerCase());
    if (!mate) continue;
    used.add(mate);
    song.streams.standard = mate.streams.standard;
    song.duration ||= mate.duration;
  }
  return songs.filter((s) => !used.has(s));
}

/** 同一首歌在馆藏里有多个格式的文件，合并成一首，分别记下最好的无损和有损版本。 */
export function tracksFromMetadata(meta) {
  const id = meta.metadata.identifier;
  const album = fixText(meta.metadata.title) || id;
  const creator = fixText(meta.metadata.creator);
  // 有些乐队只允许在线听，不希望被存下来，这类录音不提供缓存。
  const streamOnly = [meta.metadata.collection].flat().includes('stream_only');
  const songs = new Map();
  for (const f of meta.files || []) {
    const q = qualityOf(f.format);
    if (!q || f.private === 'true') continue;
    const stem = stemOf(f.source === 'original' || !f.original ? f.name : f.original);
    const song = songs.get(stem) || { stem, streams: {}, ranks: {} };
    songs.set(stem, song);
    if (!((song.ranks[q.tier] ?? -1) >= q.rank)) {
      song.ranks[q.tier] = q.rank;
      song.streams[q.tier] = {
        url: `${HOST}/download/${encodeURIComponent(id)}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
        label: q.label,
        size: Number(f.size) || null,
      };
    }
    song.title ||= fixText(f.title);
    song.artist ||= fixText(f.artist) || fixText(f.creator);
    song.duration ||= parseLength(f.length);
  }
  return pairByTitle([...songs.values()])
    .sort((a, b) => a.stem.localeCompare(b.stem, 'en', { numeric: true }))
    .map((s) => ({
      source: 'archive',
      id: `${id}/${s.stem}`,
      title: s.title || s.stem.split('/').pop().replace(/_/g, ' '),
      artist: s.artist || creator || '群星',
      album,
      albumId: id,
      cover: coverOf(id),
      duration: s.duration,
      streams: s.streams,
      ...(streamOnly && { streamOnly }),
    }));
}

export async function album(id, { signal } = {}) {
  const meta = await getJson(`${HOST}/metadata/${encodeURIComponent(id)}`, { signal, from: 'Internet Archive' });
  if (!meta.metadata) throw new Error('这张专辑已经下架');
  return { ...toAlbum(meta.metadata), page: `${HOST}/details/${encodeURIComponent(id)}`, tracks: tracksFromMetadata(meta) };
}
