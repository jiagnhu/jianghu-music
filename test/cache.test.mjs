import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { AudioCache, allowed } from '../lib/cache.mjs';

// 假音源：可以限速、中途断线，并记录每次请求。
const SIZE = 6 * 1024 * 1024;
const song = Buffer.alloc(SIZE);
for (let i = 0; i < SIZE; i += 4) song.writeUInt32LE(i, i);
let upstream, up, hits, mode, root;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000) => {
  for (const t = Date.now(); !(await fn()); await sleep(10)) assert.ok(Date.now() - t < ms, `等待超时：${fn}`);
};

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'jianghu-cache-'));
  upstream = http.createServer(async (req, res) => {
    hits.push(req.headers.range || 'full');
    if (mode.refuse) return mode.refuse--, res.destroy();
    if (req.url.includes('missing')) return res.writeHead(404).end();
    if (req.url.includes('page')) return res.writeHead(200, { 'content-type': 'text/html', 'content-length': 3 }).end('hi!');
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const start = m ? Number(m[1]) : 0;
    const end = m?.[2] ? Number(m[2]) : SIZE - 1;
    res.writeHead(m ? 206 : 200, {
      'content-type': 'audio/flac',
      'content-length': end - start + 1,
      ...(m && { 'content-range': `bytes ${start}-${end}/${SIZE}` }),
    });
    const step = 256 * 1024;
    for (let p = start; p <= end && !res.destroyed; p += step) {
      if (mode.dropAt && p >= mode.dropAt) {
        mode.dropAt = 0;
        await sleep(50); // 等前面的数据真正发出去再断线
        return res.destroy();
      }
      res.write(song.subarray(p, Math.min(p + step, end + 1)));
      if (mode.slow) await sleep(mode.slow);
    }
    res.end();
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  up = `http://127.0.0.1:${upstream.address().port}`;
});
beforeEach(() => {
  hits = [];
  mode = {};
});
after(async () => {
  upstream.closeAllConnections();
  upstream.close();
  await rm(root, { recursive: true, force: true });
});

async function setup(t, opts = {}, dataDir) {
  dataDir ||= await mkdtemp(path.join(root, 'd-'));
  const cache = new AudioCache({ dataDir, allow: (u) => u.startsWith(up), idleMs: 60, retryMs: 10, ...opts });
  await cache.load();
  const server = http.createServer((req, res) =>
    cache.serve(req, res, new URL(req.url, 'http://x').searchParams.get('url')).catch((e) => {
      if (res.headersSent) return res.destroy();
      res.writeHead(e.status || 500).end(e.message);
    }),
  );
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await cache.close();
  });
  const get = (name, range, init) =>
    fetch(`http://127.0.0.1:${server.address().port}/?url=${encodeURIComponent(`${up}/${name}`)}`, { headers: range ? { range } : {}, redirect: 'manual', ...init });
  return { cache, get, dataDir, url: (n) => `${up}/${n}` };
}
const body = async (res) => Buffer.from(await res.arrayBuffer());

test('第一次边下边播，第二次不再联网，重启后还在', async (t) => {
  const a = await setup(t);
  assert.ok((await body(await a.get('a.flac', 'bytes=0-'))).equals(song));
  await until(() => a.cache.toJSON().items.length === 1);
  assert.equal(hits.length, 1);
  const part = await a.get('a.flac', 'bytes=1000-1999');
  assert.equal(part.status, 206);
  assert.ok((await body(part)).equals(song.subarray(1000, 2000)));
  assert.equal(hits.length, 1);
  await a.cache.close();
  const b = await setup(t, {}, a.dataDir);
  assert.ok((await body(await b.get('a.flac'))).equals(song));
  assert.equal(hits.length, 1);
});

test('下载途中拖到后面，直接取那一段', async (t) => {
  mode.slow = 40;
  const a = await setup(t);
  const playing = a.get('a.flac', 'bytes=0-').then(body);
  await until(() => a.cache.toJSON().jobs[0]?.got > 0);
  const from = SIZE - 5000;
  const tail = await a.get('a.flac', `bytes=${from}-`);
  assert.equal(tail.headers.get('content-range'), `bytes ${from}-${SIZE - 1}/${SIZE}`);
  assert.ok((await body(tail)).equals(song.subarray(from)));
  assert.equal(a.cache.toJSON().jobs.length, 1, '后台下载仍在继续');
  assert.ok((await playing).equals(song));
});

test('中途断线会从断点接着下，听的人不受影响', async (t) => {
  mode.dropAt = 2 * 1024 * 1024;
  const a = await setup(t);
  assert.ok((await body(await a.get('a.flac', 'bytes=0-'))).equals(song));
  assert.equal(hits.length, 2);
  assert.match(hits[1], /^bytes=[1-9]\d*-$/);
});

test('刚连上就断会马上重试一次，还不行就放手', async (t) => {
  const a = await setup(t);
  mode.refuse = 1;
  assert.equal((await a.get('blip.flac', 'bytes=0-')).status, 206);
  assert.equal(hits.length, 2);
  hits = [];
  mode.refuse = 9;
  assert.equal((await a.get('down.flac', 'bytes=0-')).status, 502);
  assert.equal(hits.length, 2);
});

test('只听了个开头就切歌，不会继续下载', async (t) => {
  mode.slow = 60;
  const a = await setup(t);
  const ctrl = new AbortController();
  const res = await a.get('a.flac', 'bytes=0-', { signal: ctrl.signal });
  await res.body.getReader().read();
  ctrl.abort();
  await until(() => a.cache.toJSON().jobs.length === 0);
  assert.deepEqual(a.cache.toJSON().items, []);
  await until(async () => (await readdir(path.join(a.dataDir, 'cache'))).length === 0);
});

test('超过上限删最久没听的，离线歌曲不受影响', async (t) => {
  const a = await setup(t);
  await a.cache.setLimit(SIZE * 2.5);
  await a.cache.keep([{ url: a.url('keep.flac'), track: { title: '离线' } }]);
  await until(() => a.cache.toJSON().items.length === 1);
  for (const n of ['1.flac', '2.flac']) {
    await body(await a.get(n));
    await until(() => a.cache.toJSON().items.some((i) => i.url === a.url(n)));
    await sleep(5);
  }
  await body(await a.get('1.flac')); // 又听了一遍，所以该删的是 2
  await sleep(5);
  await body(await a.get('3.flac'));
  await until(() => a.cache.toJSON().items.some((i) => i.url === a.url('3.flac')) && a.cache.toJSON().items.length === 3);
  assert.deepEqual(a.cache.toJSON().items.map((i) => i.url.split('/').pop()).sort(), ['1.flac', '3.flac', 'keep.flac']);
  await a.cache.clearAuto();
  assert.deepEqual(a.cache.toJSON().items.map((i) => [i.track.title, i.pinned]), [['离线', true]]);
  await a.cache.remove([a.url('keep.flac')]);
  assert.deepEqual(await readdir(path.join(a.dataDir, 'cache')), []);
});

test('关闭缓存、文件过大时改为在线播放', async (t) => {
  const a = await setup(t);
  await a.cache.setLimit(SIZE);
  const big = await a.get('a.flac', 'bytes=0-');
  assert.deepEqual([big.status, big.headers.get('location')], [307, a.url('a.flac')]);
  await a.cache.setLimit(0);
  assert.equal((await a.get('a.flac')).status, 307);
  assert.deepEqual(a.cache.toJSON().items, []);
});

test('取不到或不是音频时明确报错，离线任务记下原因', async (t) => {
  const a = await setup(t);
  assert.equal((await a.get('missing.flac')).status, 502);
  assert.equal((await a.get('page.flac')).status, 502);
  await a.cache.keep([{ url: a.url('missing.flac'), track: { title: 'x' } }]);
  await until(() => a.cache.toJSON().failed.length === 1);
  assert.match(a.cache.toJSON().failed[0].error, /404/);
});

test('只接受指定音源的地址', () => {
  assert.ok(allowed('https://archive.org/download/x/y%20z.flac'));
  assert.ok(allowed('https://api.audius.co/v1/tracks/abc1/stream?app_name=music-player'));
  for (const bad of [
    'http://archive.org/download/x/y.flac',
    'https://archive.org.evil.com/download/x/y.flac',
    'https://archive.org/download/../../etc',
    'https://u:p@archive.org/download/x/y.flac',
    'http://127.0.0.1/a.flac',
    'file:///etc/passwd',
    '',
  ])
    assert.equal(allowed(bad), false, bad);
});
