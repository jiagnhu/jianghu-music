import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { parseRange } from '../lib/files.mjs';
import { createApp } from '../server.mjs';

let dir, app, base;
const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'jianghu-srv-'));
  await mkdir(path.join(dir, 'music'));
  await mkdir(path.join(dir, 'more'));
  await writeFile(path.join(dir, 'music', '甲 - 一.mp3'), bytes);
  await writeFile(path.join(dir, 'more', '乙 - 二.mp3'), bytes);
  await writeFile(path.join(dir, 'secret.txt'), 'x');
  app = await createApp({ dataDir: path.join(dir, 'data'), musicDir: path.join(dir, 'music') });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(async () => {
  app.server.closeAllConnections();
  app.server.close();
  await rm(dir, { recursive: true, force: true });
});

const send = (p, method, body, headers = {}) =>
  fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const raw = (p, headers) =>
  new Promise((ok, no) => http.get({ host: '127.0.0.1', port: app.server.address().port, path: p, headers }, (r) => { r.resume(); ok(r.statusCode); }).on('error', no));

test('扫描、添加和移除文件夹', async () => {
  let lib = await (await send('/api/library/scan', 'POST', {})).json();
  assert.deepEqual(lib.tracks.map((t) => [t.artist, t.title]), [['甲', '一']]);
  assert.equal(lib.tracks[0].file, undefined);
  const more = path.join(dir, 'more');
  lib = await (await send('/api/library/folders', 'POST', { path: more })).json();
  assert.equal(lib.tracks.length, 2);
  lib = await (await send('/api/library/folders', 'DELETE', { path: more })).json();
  assert.equal(lib.tracks.length, 1);
  const bad = await send('/api/library/folders', 'POST', { path: '/no/such/dir' });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /找不到/);
});

test('音频支持拖动进度', async () => {
  const lib = await (await send('/api/library/scan', 'POST', {})).json();
  const url = `${base}/api/library/audio/${lib.tracks[0].id}`;
  const part = await fetch(url, { headers: { range: 'bytes=100-199' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 100-199/1000');
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(100, 200));
  assert.equal((await fetch(url, { headers: { range: 'bytes=5000-' } })).status, 416);
  assert.equal((await (await fetch(url)).arrayBuffer()).byteLength, 1000);
  assert.deepEqual(parseRange('bytes=-10', 1000), { start: 990, end: 999 });
  assert.equal(parseRange('bytes=-', 1000), null);
});

test('收藏能保存，重启后还在', async () => {
  const state = {
    favorites: [{ source: 'local', id: 'x', title: '歌' }],
    recent: [],
    playlists: [{ id: 'p', name: '夜里听', tracks: [] }],
    settings: { quality: 'lossless' },
  };
  assert.equal((await send('/api/state', 'PUT', state)).status, 200);
  const again = await createApp({ dataDir: path.join(dir, 'data'), musicDir: path.join(dir, 'music') });
  await new Promise((r) => again.server.listen(0, '127.0.0.1', r));
  const got = await (await fetch(`http://127.0.0.1:${again.server.address().port}/api/state`)).json();
  again.server.closeAllConnections();
  again.server.close();
  assert.deepEqual(got, state);
  const { playlists, ...old } = state;
  await send('/api/state', 'PUT', old);
  assert.deepEqual((await (await fetch(`${base}/api/state`)).json()).playlists, playlists, '旧版页面保存时不能丢歌单');
});

test('读取同名 .lrc 歌词，兼容 GBK', async () => {
  const gbk = Buffer.concat([Buffer.from('[00:01.00]'), Buffer.from([0xb2, 0xe2, 0xca, 0xd4])]); // GBK「测试」
  await writeFile(path.join(dir, 'music', '甲 - 一.lrc'), gbk);
  const lib = await (await send('/api/library/scan', 'POST', {})).json();
  const got = await (await fetch(`${base}/api/library/lyrics/${lib.tracks[0].id}`)).json();
  assert.equal(got.text, '[00:01.00]测试');
});

test('拒绝其他网站和越界访问', async () => {
  assert.equal(await raw('/api/library', { host: 'evil.example' }), 403);
  assert.equal((await send('/api/library/scan', 'POST', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(`${base}/api/library/scan`, { method: 'POST', body: 'x' })).status, 415);
  assert.equal(await raw('/api/library', { host: `127.0.0.1:${app.server.address().port}`, 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await raw('/api/cache/audio?url=http://127.0.0.1/x.mp3', {}), 400);
  assert.equal(await raw('/..%2f..%2fpackage.json', {}), 404);
  assert.equal(await raw('/%2e%2e/server.mjs', {}), 404);
  assert.equal(await raw('/', {}), 200);
});
