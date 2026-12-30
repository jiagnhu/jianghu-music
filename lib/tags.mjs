// 读取音频文件的标签（歌名、歌手、专辑、封面）和音质信息，不依赖第三方库。
import { open } from 'node:fs/promises';
import path from 'node:path';

const MAX_TAG_BYTES = 32 * 1024 * 1024;

export const AUDIO_TYPES = {
  '.flac': 'audio/flac',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
};

/** 老的中文 MP3 常把 GBK 塞进声明为 Latin-1 的字段里，这里尽量还原。 */
export function decodeLegacy(buf) {
  if (buf.every((b) => b < 0x80)) return buf.toString('latin1');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {}
  let paired = true;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] < 0x80) continue;
    if (buf[i] >= 0xa1 && buf[i + 1] >= 0xa1) i++;
    else {
      paired = false;
      break;
    }
  }
  return paired ? new TextDecoder('gb18030').decode(buf) : buf.toString('latin1');
}

/** 没有标签时，从「01. 歌手 - 歌名.flac」这类文件名里猜。 */
export function guessFromName(file) {
  const stem = path.basename(file, path.extname(file)).trim();
  const clean = stem.replace(/^\d{1,3}[\s._-]+(?=\S)/, '');
  const parts = clean.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) return { artist: parts[0], title: parts.slice(1).join(' - ') };
  return { title: clean };
}

function makeReader(fh, size) {
  return async (pos, len) => {
    const want = Math.max(0, Math.min(len, size - pos));
    const buf = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const { bytesRead } = await fh.read(buf, got, want - got, pos + got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    return buf.subarray(0, got);
  };
}

const synchsafe = (b, i) => (b[i] << 21) | (b[i + 1] << 14) | (b[i + 2] << 7) | b[i + 3];

// ---------- FLAC ----------

function parseVorbisComment(b) {
  const out = {};
  let p = 4 + b.readUInt32LE(0);
  const count = b.readUInt32LE(p);
  p += 4;
  for (let i = 0; i < count && p + 4 <= b.length; i++) {
    const len = b.readUInt32LE(p);
    const line = b.toString('utf8', p + 4, p + 4 + len);
    p += 4 + len;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).toLowerCase();
    if (!(key in out)) out[key] = line.slice(eq + 1);
  }
  return out;
}

function parseFlacPicture(b) {
  let p = 4;
  const mimeLen = b.readUInt32BE(p);
  const mime = b.toString('latin1', p + 4, p + 4 + mimeLen);
  p += 4 + mimeLen;
  p += 4 + b.readUInt32BE(p) + 16;
  const len = b.readUInt32BE(p);
  return { mime, data: b.subarray(p + 4, p + 4 + len) };
}

async function readFlac(read, start, { withCover, withLyrics }) {
  const info = { codec: 'FLAC', lossless: true };
  let p = start + 4;
  for (;;) {
    const head = await read(p, 4);
    if (head.length < 4) break;
    const type = head[0] & 0x7f;
    const len = head.readUIntBE(1, 3);
    p += 4;
    if (type === 0) {
      const b = await read(p, 34);
      info.sampleRate = (b[10] << 12) | (b[11] << 4) | (b[12] >> 4);
      info.bits = (((b[12] & 1) << 4) | (b[13] >> 4)) + 1;
      const samples = (b[13] & 0x0f) * 2 ** 32 + b.readUInt32BE(14);
      if (info.sampleRate && samples) info.duration = samples / info.sampleRate;
    } else if (type === 4) {
      const c = parseVorbisComment(await read(p, len));
      info.title = c.title;
      info.artist = c.artist || c.albumartist;
      info.album = c.album;
      info.track = parseInt(c.tracknumber, 10) || undefined;
      if (withLyrics) info.lyrics = c.syncedlyrics || c.lyrics || c.unsyncedlyrics;
    } else if (type === 6) {
      info.hasCover = true;
      if (withCover && !info.cover) info.cover = parseFlacPicture(await read(p, len));
    }
    p += len;
    if (head[0] & 0x80) break;
  }
  return info;
}

// ---------- MP3 ----------

function decodeText(enc, body) {
  let text;
  if (enc === 1) {
    const be = body[0] === 0xfe && body[1] === 0xff;
    text = new TextDecoder(be ? 'utf-16be' : 'utf-16le').decode(body);
  } else if (enc === 2) text = new TextDecoder('utf-16be').decode(body);
  else if (enc === 3) text = body.toString('utf8');
  else text = decodeLegacy(body);
  return text.replace(/^\ufeff/, '').split('\0')[0].trim();
}
const decodeId3Text = (b) => decodeText(b[0], b.subarray(1));

/** 跳过以 0 结尾的说明文字，返回其后的位置。 */
function skipText(b, p, enc) {
  if (enc === 1 || enc === 2) {
    while (p + 1 < b.length && (b[p] || b[p + 1])) p += 2;
    return p + 2;
  }
  while (p < b.length && b[p]) p++;
  return p + 1;
}

// 编码 1 字节 + 语言 3 字节 + 说明 + 歌词
const parseUslt = (b) => decodeText(b[0], b.subarray(skipText(b, 4, b[0])));

function parseApic(b, v22) {
  const enc = b[0];
  let p = 1;
  let mime;
  if (v22) {
    mime = b.toString('latin1', 1, 4).toUpperCase() === 'PNG' ? 'image/png' : 'image/jpeg';
    p = 4;
  } else {
    const end = b.indexOf(0, 1);
    mime = b.toString('latin1', 1, end) || 'image/jpeg';
    p = end + 1;
  }
  return { mime, data: b.subarray(skipText(b, p + 1, enc)) };
}

const unsync = (b) => {
  const out = Buffer.alloc(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    out[n++] = b[i];
    if (b[i] === 0xff && b[i + 1] === 0) i++;
  }
  return out.subarray(0, n);
};

function parseId3(head, raw, { withCover, withLyrics }) {
  const major = head[3];
  const flags = head[5];
  let b = flags & 0x80 && major < 4 ? unsync(raw) : raw;
  if (flags & 0x40 && major === 3) b = b.subarray(4 + b.readUInt32BE(0));
  else if (flags & 0x40 && major === 4) b = b.subarray(synchsafe(b, 0));

  const v22 = major === 2;
  const names = v22
    ? { TT2: 'title', TP1: 'artist', TAL: 'album', TRK: 'track' }
    : { TIT2: 'title', TPE1: 'artist', TALB: 'album', TRCK: 'track' };
  const headLen = v22 ? 6 : 10;
  const info = {};
  let p = 0;
  while (p + headLen <= b.length && b[p] !== 0) {
    const id = b.toString('latin1', p, p + (v22 ? 3 : 4));
    const len = v22 ? b.readUIntBE(p + 3, 3) : major === 4 ? synchsafe(b, p + 4) : b.readUInt32BE(p + 4);
    const frameFlags = v22 ? 0 : b[p + 9];
    p += headLen;
    if (len <= 0 || p + len > b.length) break;
    let body = b.subarray(p, p + len);
    p += len;
    if (major === 4) {
      if (frameFlags & 0x01) body = body.subarray(4);
      if (frameFlags & 0x02) body = unsync(body);
    }
    if (names[id]) info[names[id]] ||= decodeId3Text(body);
    else if (withLyrics && (id === 'USLT' || id === 'ULT')) info.lyrics ||= parseUslt(body);
    else if (id === 'APIC' || id === 'PIC') {
      info.hasCover = true;
      if (withCover && !info.cover) info.cover = parseApic(body, v22);
    }
  }
  info.track = parseInt(info.track, 10) || undefined;
  return info;
}

const RATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const RATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SAMPLE_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

function parseMpeg(b, audioBytes) {
  for (let i = 0; i + 4 < b.length; i++) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) continue;
    const version = (b[i + 1] >> 3) & 3;
    const layer = (b[i + 1] >> 1) & 3;
    const rateIdx = b[i + 2] >> 4;
    const srIdx = (b[i + 2] >> 2) & 3;
    if (version === 1 || layer !== 1 || rateIdx === 0 || rateIdx === 15 || srIdx === 3) continue;
    const v1 = version === 3;
    const sampleRate = SAMPLE_RATES[version][srIdx];
    const kbps = (v1 ? RATES_V1 : RATES_V2)[rateIdx];
    const mono = b[i + 3] >> 6 === 3;
    const xing = i + 4 + (v1 ? (mono ? 17 : 32) : mono ? 9 : 17);
    const mark = b.toString('latin1', xing, xing + 4);
    if ((mark === 'Xing' || mark === 'Info') && b.length >= xing + 12 && b.readUInt32BE(xing + 4) & 1) {
      const duration = (b.readUInt32BE(xing + 8) * (v1 ? 1152 : 576)) / sampleRate;
      return { sampleRate, duration, bitrate: Math.round((audioBytes * 8) / duration / 1000) };
    }
    return { sampleRate, bitrate: kbps, duration: (audioBytes * 8) / (kbps * 1000) };
  }
  return {};
}

async function readMp3(read, size, id3, start) {
  const audio = parseMpeg(await read(start, 64 * 1024), size - start);
  const info = { codec: 'MP3', lossless: false, ...audio, ...id3 };
  if (!info.title) {
    const v1 = await read(size - 128, 128);
    if (v1.toString('latin1', 0, 3) === 'TAG') {
      const field = (a, z) => {
        const raw = v1.subarray(a, z);
        const end = raw.indexOf(0);
        return decodeLegacy(end < 0 ? raw : raw.subarray(0, end)).trim() || undefined;
      };
      info.title = field(3, 33);
      info.artist ||= field(33, 63);
      info.album ||= field(63, 93);
    }
  }
  return info;
}

// ---------- M4A ----------

function* atoms(b, start = 0, end = b.length) {
  let p = start;
  while (p + 8 <= end) {
    let size = b.readUInt32BE(p);
    let head = 8;
    if (size === 1 && p + 16 <= end) {
      size = Number(b.readBigUInt64BE(p + 8));
      head = 16;
    } else if (size === 0) size = end - p;
    if (size < head || p + size > end) return;
    yield { type: b.toString('latin1', p + 4, p + 8), start: p + head, end: p + size };
    p += size;
  }
}

function findAtom(b, names, start, end) {
  let range = { start, end };
  for (const name of names) {
    let next = null;
    for (const a of atoms(b, range.start, range.end)) {
      if (a.type === name) {
        next = a;
        break;
      }
    }
    if (!next) return null;
    range = { start: next.start + (name === 'meta' ? 4 : 0), end: next.end };
  }
  return range;
}

function parseMoov(b, { withCover, withLyrics }) {
  const info = { codec: 'AAC', lossless: false };
  const mvhd = findAtom(b, ['mvhd'], 0, b.length);
  if (mvhd) {
    const v1 = b[mvhd.start] === 1;
    const scale = b.readUInt32BE(mvhd.start + (v1 ? 20 : 12));
    const dur = v1 ? Number(b.readBigUInt64BE(mvhd.start + 24)) : b.readUInt32BE(mvhd.start + 16);
    if (scale) info.duration = dur / scale;
  }
  for (const trak of atoms(b)) {
    if (trak.type !== 'trak') continue;
    const stsd = findAtom(b, ['mdia', 'minf', 'stbl', 'stsd'], trak.start, trak.end);
    if (stsd && b.toString('latin1', stsd.start + 12, stsd.start + 16) === 'alac') {
      info.codec = 'ALAC';
      info.lossless = true;
    }
  }
  const ilst = findAtom(b, ['udta', 'meta', 'ilst'], 0, b.length);
  if (!ilst) return info;
  const names = { '\xa9nam': 'title', '\xa9ART': 'artist', '\xa9alb': 'album' };
  for (const item of atoms(b, ilst.start, ilst.end)) {
    const data = findAtom(b, ['data'], item.start, item.end);
    if (!data) continue;
    const body = b.subarray(data.start + 8, data.end);
    if (names[item.type]) info[names[item.type]] = body.toString('utf8').trim();
    else if (item.type === '\xa9lyr') {
      if (withLyrics) info.lyrics = body.toString('utf8').trim();
    } else if (item.type === 'trkn' && body.length >= 4) info.track = body.readUInt16BE(2) || undefined;
    else if (item.type === 'covr') {
      info.hasCover = true;
      if (withCover) info.cover = { mime: body[0] === 0x89 ? 'image/png' : 'image/jpeg', data: body };
    }
  }
  return info;
}

async function readM4a(read, size, want) {
  let p = 0;
  while (p + 8 <= size) {
    const head = await read(p, 16);
    let len = head.readUInt32BE(0);
    let headLen = 8;
    if (len === 1 && head.length === 16) {
      len = Number(head.readBigUInt64BE(8));
      headLen = 16;
    } else if (len === 0) len = size - p;
    if (len < headLen) break;
    if (head.toString('latin1', 4, 8) === 'moov' && len <= MAX_TAG_BYTES) {
      return parseMoov(await read(p + headLen, len - headLen), want);
    }
    p += len;
  }
  return { codec: 'AAC', lossless: false };
}

// ---------- WAV ----------

async function readWav(read, size) {
  const info = { codec: 'WAV', lossless: true };
  let p = 12;
  let byteRate = 0;
  while (p + 8 <= size) {
    const head = await read(p, 8);
    const id = head.toString('latin1', 0, 4);
    const len = head.readUInt32LE(4);
    if (id === 'fmt ') {
      const b = await read(p + 8, 16);
      info.sampleRate = b.readUInt32LE(4);
      byteRate = b.readUInt32LE(8);
      info.bits = b.readUInt16LE(14);
    } else if (id === 'data') {
      if (byteRate) info.duration = Math.min(len, size - p - 8) / byteRate;
      break;
    }
    p += 8 + len + (len & 1);
  }
  return info;
}

/** want 可带 withCover、withLyrics。返回标签与音质；解析失败时退回到文件名，绝不让一首坏文件中断整个扫描。 */
export async function readTags(file, want = {}) {
  const ext = path.extname(file).toLowerCase();
  let info = {};
  const fh = await open(file, 'r');
  try {
    const { size } = await fh.stat();
    const read = makeReader(fh, size);
    const head = await read(0, 12);
    let start = 0;
    let id3 = {};
    if (head.length === 12 && head.toString('latin1', 0, 3) === 'ID3') {
      const len = synchsafe(head, 6);
      if (len <= MAX_TAG_BYTES) id3 = parseId3(head, await read(10, len), want);
      start = 10 + len;
    }
    const magic = (await read(start, 4)).toString('latin1');
    if (magic === 'fLaC') info = await readFlac(read, start, want);
    else if (head.toString('latin1', 4, 8) === 'ftyp') info = await readM4a(read, size, want);
    else if (magic === 'RIFF') info = await readWav(read, size);
    else if (ext === '.mp3') info = await readMp3(read, size, id3, start);
  } catch (err) {
    info = { damaged: String(err.message || err) };
  } finally {
    await fh.close();
  }
  const guess = guessFromName(file);
  if (!info.title) {
    info.title = guess.title;
    info.artist ||= guess.artist;
  }
  info.codec ||= ext.slice(1).toUpperCase();
  info.lossless ??= false;
  return info;
}
