import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { decodeLegacy, guessFromName, readTags } from '../lib/tags.mjs';

let dir;
before(async () => (dir = await mkdtemp(path.join(os.tmpdir(), 'jianghu-tags-'))));
after(() => rm(dir, { recursive: true, force: true }));

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const safe = (n) => Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
const save = async (name, ...parts) => { const f = path.join(dir, name); await writeFile(f, Buffer.concat(parts)); return f; };

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function flac(comments, picture) {
  const block = (type, last, body) => Buffer.concat([Buffer.from([(last ? 0x80 : 0) | type, body.length >> 16, (body.length >> 8) & 255, body.length & 255]), body]);
  const info = Buffer.alloc(34);
  const sr = 96000, bits = 24, samples = 96000 * 90;
  info[10] = sr >> 12; info[11] = (sr >> 4) & 255; info[12] = ((sr & 15) << 4) | (1 << 1) | ((bits - 1) >> 4);
  info[13] = ((bits - 1) & 15) << 4; info.writeUInt32BE(samples, 14);
  const lines = comments.map((c) => Buffer.from(c, 'utf8'));
  const vc = Buffer.concat([u32le(0), u32le(lines.length), ...lines.flatMap((l) => [u32le(l.length), l])]);
  const mime = Buffer.from('image/jpeg');
  const pic = Buffer.concat([u32(3), u32(mime.length), mime, u32(0), Buffer.alloc(16), u32(picture.length), picture]);
  return Buffer.concat([Buffer.from('fLaC'), block(0, false, info), block(4, false, vc), block(6, true, pic)]);
}

test('FLAC：歌名、音质、时长和封面', async () => {
  const f = await save('a.flac', flac(['TITLE=沧海一声笑', 'ARTIST=测试歌手', 'ALBUM=江湖', 'TRACKNUMBER=3/10'], JPEG));
  const t = await readTags(f, { withCover: true });
  assert.deepEqual([t.title, t.artist, t.album, t.track], ['沧海一声笑', '测试歌手', '江湖', 3]);
  assert.deepEqual([t.codec, t.lossless, t.sampleRate, t.bits, t.duration], ['FLAC', true, 96000, 24, 90]);
  assert.deepEqual(t.cover.data, JPEG);
  assert.equal((await readTags(f)).cover, undefined);
});

function mp3(version, frames) {
  const body = Buffer.concat(frames.map(([id, data]) => Buffer.concat([Buffer.from(id), version === 4 ? safe(data.length) : u32(data.length), Buffer.alloc(2), data])));
  const audio = Buffer.alloc(40000);
  audio.set([0xff, 0xfb, 0xe0, 0x00]); // MPEG1 Layer III 320k 44.1kHz
  return Buffer.concat([Buffer.from('ID3'), Buffer.from([version, 0, 0]), safe(body.length), body, audio]);
}

test('MP3：UTF-16、GBK 乱码和 UTF-8 标签', async () => {
  const utf16 = Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from('月光', 'utf16le')]);
  const gbk = Buffer.from([0, 0xd6, 0xdc, 0xbd, 0xdc]); // GBK「周杰」
  const f3 = await readTags(await save('b.mp3', mp3(3, [['TIT2', utf16], ['TPE1', gbk], ['APIC', Buffer.concat([Buffer.from([0]), Buffer.from('image/jpeg\0'), Buffer.from([3, 0]), JPEG])]])), { withCover: true });
  assert.deepEqual([f3.title, f3.artist, f3.bitrate, f3.duration], ['月光', '周杰', 320, 1]);
  assert.deepEqual(f3.cover.data, JPEG);
  const f4 = await readTags(await save('c.mp3', mp3(4, [['TIT2', Buffer.concat([Buffer.from([3]), Buffer.from('夜曲')])]])));
  assert.equal(f4.title, '夜曲');
});

test('M4A：moov 在文件末尾也能读到，能认出 ALAC', async () => {
  const atom = (type, ...kids) => { const b = Buffer.concat(kids); return Buffer.concat([u32(b.length + 8), Buffer.from(type, 'latin1'), b]); };
  const mvhd = Buffer.alloc(100); mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(65500, 16);
  const text = (type, s) => atom(type, atom('data', u32(1), u32(0), Buffer.from(s)));
  const stsd = atom('stsd', u32(0), u32(1), atom('alac', Buffer.alloc(28)));
  const moov = atom('moov', atom('mvhd', mvhd), atom('trak', atom('mdia', atom('minf', atom('stbl', stsd)))), atom('udta', atom('meta', u32(0), atom('ilst', text('\xa9nam', '山水'), text('\xa9ART', '某人')))));
  const t = await readTags(await save('d.m4a', atom('ftyp', Buffer.from('M4A ')), atom('mdat', Buffer.alloc(5000)), moov));
  assert.deepEqual([t.title, t.artist, t.duration, t.codec, t.lossless], ['山水', '某人', 65.5, 'ALAC', true]);
});

test('读出写在文件里的歌词，平时不带出来', async () => {
  const uslt = Buffer.concat([Buffer.from([1]), Buffer.from('chi'), Buffer.from([0xff, 0xfe, 0, 0, 0xff, 0xfe]), Buffer.from('第一句\n第二句', 'utf16le')]);
  const m = await save('l.mp3', mp3(3, [['USLT', uslt]]));
  assert.equal((await readTags(m, { withLyrics: true })).lyrics, '第一句\n第二句');
  assert.equal((await readTags(m)).lyrics, undefined);
  const f = await save('l.flac', flac(['TITLE=x', 'LYRICS=[00:01.00]一'], JPEG));
  assert.equal((await readTags(f, { withLyrics: true })).lyrics, '[00:01.00]一');
});

test('没有标签或文件损坏时退回文件名', async () => {
  const t = await readTags(await save('01. 歌手甲 - 某首歌.flac', Buffer.from('fLaC\x04\xff\xff\xffgarbage', 'latin1')));
  assert.deepEqual([t.title, t.artist], ['某首歌', '歌手甲']);
  assert.equal((await readTags(await save('empty.mp3'))).title, 'empty');
  assert.deepEqual(guessFromName('/x/1979.mp3'), { title: '1979' });
});

test('西欧字符不会被误当成 GBK', () => {
  assert.equal(decodeLegacy(Buffer.from('Björk Café', 'latin1')), 'Björk Café');
});
