// 在线歌曲的缓存。
//   边听边存：播放时一边转发一边写盘，总量超过上限就删掉最久没听的。
//   离线歌曲：用户主动缓存（pinned），不占上限，也不会被自动删除。
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, open, readdir, rename, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpError, parseRange, sendFile, startRange } from './files.mjs';
import { readJson, writeJson } from './library.mjs';

const MB = 1024 ** 2;
const GB = 1024 ** 3;
export const DEFAULT_LIMIT = 2 * GB;
const MAX_LIMIT = 100 * GB;
const SPARE_DISK = 2 * GB; // 无论如何给系统留这么多空间
const AHEAD = 2 * MB; // 拖动位置离已下载处不远时，等一等比重新连接更快
const STALL_MS = 30_000;
const CONNECT_MS = 12_000;
const BLIP_MS = 4000; // 这么快就断开的，多半是网络抖了一下
const ATTEMPTS = 4;
const PARALLEL = 2;

/** 只允许缓存这两个音源的音频地址，避免本机服务被当成任意下载代理。 */
export function allowed(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.port || u.username) return false;
  if (u.hostname === 'archive.org') return /^\/download\/[^/]+\/.+/.test(u.pathname);
  return u.hostname === 'api.audius.co' && /^\/v1\/tracks\/\w+\/stream$/.test(u.pathname);
}

const keyOf = (url) => createHash('sha1').update(url).digest('hex').slice(0, 16);
const EXT_TYPES = { flac: 'audio/flac', mp3: 'audio/mpeg', ogg: 'audio/ogg' };

class Refused extends Error {} // 重试也没用的失败
class Skip extends Refused {} // 不适合缓存，直接在线播放即可

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 等 emitter 发出事件，或者响应被关闭。 */
function waitFor(emitter, event, res) {
  return new Promise((resolve) => {
    const done = () => {
      emitter.off(event, done);
      res.off('close', done);
      resolve();
    };
    emitter.on(event, done);
    res.on('close', done);
  });
}

class Download extends EventEmitter {
  got = 0;
  size = null;
  type = '';
  readers = 0;
  state = 'active';
  ctrl = new AbortController();

  constructor(opts) {
    super();
    Object.assign(this, opts);
    this.setMaxListeners(0);
    this.ready = new Promise((resolve, reject) => Object.assign(this, { markReady: resolve, markFailed: reject }));
    this.ready.catch(() => {});
  }

  /** 下载到 fh。中途断线会从断点接着下。 */
  async run(fh) {
    const began = Date.now();
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#pull(fh);
      } catch (err) {
        if (this.ctrl.signal.aborted || err instanceof Refused || attempt >= ATTEMPTS) throw err;
        // 有人等着听、却连开头都没拿到：只马上再试一次，还不行就让浏览器自己去连。
        const waiting = this.size == null && !this.pinned;
        if (waiting && (attempt > 1 || Date.now() - began > BLIP_MS)) throw err;
        await sleep(waiting ? 200 : this.retryMs * attempt);
      }
    }
  }

  async #pull(fh) {
    const stall = new AbortController();
    let timer;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stall.abort(new Error('音源长时间没有响应')), this.size == null ? CONNECT_MS : STALL_MS);
    };
    alive();
    try {
      const headers = { 'accept-encoding': 'identity' };
      if (this.got) headers.range = `bytes=${this.got}-`;
      const res = await this.fetchFn(this.url, { headers, signal: AbortSignal.any([this.ctrl.signal, stall.signal]) });
      try {
        this.#accept(res);
        await this.check(this);
      } catch (err) {
        await res.body?.cancel();
        throw err;
      }
      this.markReady();
      for await (const chunk of res.body) {
        alive();
        for (let off = 0; off < chunk.length; ) {
          const { bytesWritten } = await fh.write(chunk, off, chunk.length - off, this.got + off);
          off += bytesWritten;
        }
        this.got += chunk.length;
        this.emit('progress');
      }
      if (this.got !== this.size) throw new Error('连接中断');
    } finally {
      clearTimeout(timer);
    }
  }

  #accept(res) {
    if (!res.ok) {
      const Kind = res.status === 429 || res.status >= 500 ? Error : Refused;
      throw new Kind(`音源返回 ${res.status}`);
    }
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const guess = EXT_TYPES[/\.(\w+)$/.exec(new URL(this.url).pathname)?.[1]?.toLowerCase()];
    if (/^(audio\/|application\/ogg$)/.test(type)) this.type = type;
    else if (guess && !/^text\//.test(type)) this.type = guess;
    else throw new Refused('音源返回的不是音频');

    const resumed = res.status === 206;
    const total = Number(resumed ? res.headers.get('content-range')?.split('/')[1] : res.headers.get('content-length'));
    if (!total) throw new Skip('音源没有给出文件大小');
    if (this.size != null && this.size !== total) throw new Refused('音源上的文件变了');
    if (this.got && !resumed) this.got = 0;
    this.size = total;
  }
}

export class AudioCache {
  #dir;
  #file;
  #opts;
  #entries = new Map();
  #active = new Map();
  #queue = [];
  #failed = new Map();
  #saving = Promise.resolve();
  limit = DEFAULT_LIMIT;

  constructor({ dataDir, fetchFn = fetch, allow = allowed, idleMs = 20_000, retryMs = 1500 }) {
    this.#dir = path.join(dataDir, 'cache');
    this.#file = path.join(dataDir, 'cache.json');
    this.#opts = { fetchFn, allow, idleMs, retryMs };
  }

  async load() {
    await mkdir(this.#dir, { recursive: true });
    const saved = await readJson(this.#file, {});
    if (Number.isFinite(saved.limit)) this.limit = saved.limit;
    for (const e of saved.entries || []) {
      const info = await stat(this.#path(e.key)).catch(() => null);
      if (info?.size === e.size) this.#entries.set(e.key, e);
    }
    // 清掉上次没下完的和对不上号的，只动自己命名的文件。
    for (const name of await readdir(this.#dir)) {
      const m = /^([0-9a-f]{16})(\.part)?$/.exec(name);
      if (m && (m[2] || !this.#entries.has(m[1]))) await rm(path.join(this.#dir, name), { force: true });
    }
  }

  #path(key) {
    return path.join(this.#dir, key);
  }

  #save() {
    const value = () => ({ limit: this.limit, entries: [...this.#entries.values()] });
    this.#saving = this.#saving.catch(() => {}).then(() => writeJson(this.#file, value()));
    return this.#saving;
  }

  toJSON() {
    const items = [...this.#entries.values()].sort((a, b) => b.usedAt - a.usedAt);
    const sum = (pinned) => items.filter((e) => e.pinned === pinned).reduce((n, e) => n + e.size, 0);
    const job = ({ url, track, pinned, got = 0, size = null }) => ({ url, track, pinned, got, size });
    return {
      limit: this.limit,
      autoBytes: sum(false),
      pinnedBytes: sum(true),
      items: items.map(({ url, track, pinned, size }) => ({ url, track, pinned, size })),
      jobs: [...[...this.#active.values()].map(job), ...this.#queue.map((q) => job({ ...q, pinned: true }))],
      failed: [...this.#failed.values()],
    };
  }

  // ---------- 下载 ----------

  #begin(url, { pinned = false, track = null } = {}) {
    const key = keyOf(url);
    const known = this.#active.get(key);
    if (known) {
      known.pinned ||= pinned;
      known.track ||= track;
      return known;
    }
    const { fetchFn, retryMs } = this.#opts;
    const dl = new Download({ key, url, pinned, track, fetchFn, retryMs, check: (d) => this.#checkRoom(d) });
    this.#active.set(key, dl);
    this.#finish(dl).catch((err) => console.error('保存缓存失败：', err));
    return dl;
  }

  async #checkRoom(dl) {
    if (!dl.pinned && dl.size > this.limit / 2) throw new Skip('文件太大，不自动缓存');
    const { bavail, bsize } = await statfs(this.#dir);
    if (bavail * bsize < dl.size + SPARE_DISK) throw new Skip('磁盘空间不足');
  }

  async #finish(dl) {
    const part = `${this.#path(dl.key)}.part`;
    try {
      const fh = await open(part, 'w');
      try {
        await dl.run(fh);
      } finally {
        await fh.close();
      }
      if (dl.ctrl.signal.aborted) throw new Error('已取消');
      await rename(part, this.#path(dl.key));
      const { key, url, size, type, pinned, track } = dl;
      this.#entries.set(key, { key, url, size, type, pinned, track, usedAt: Date.now() });
      dl.state = 'done';
    } catch (err) {
      dl.state = 'failed';
      dl.markFailed(err);
      await rm(part, { force: true });
      if (dl.pinned && !dl.ctrl.signal.aborted) {
        const error = err instanceof Refused ? err.message : '网络中断，没有下完';
        this.#failed.set(dl.key, { url: dl.url, track: dl.track, error });
      }
    } finally {
      this.#active.delete(dl.key);
      dl.emit('progress');
      this.#pump();
    }
    if (dl.state === 'done') await this.#evict();
  }

  #pump() {
    let busy = [...this.#active.values()].filter((d) => d.pinned).length;
    while (busy < PARALLEL && this.#queue.length) {
      const { url, track } = this.#queue.shift();
      this.#begin(url, { pinned: true, track });
      busy += 1;
    }
  }

  async #evict() {
    const auto = [...this.#entries.values()].filter((e) => !e.pinned).sort((a, b) => a.usedAt - b.usedAt);
    let used = auto.reduce((n, e) => n + e.size, 0);
    for (const e of auto) {
      if (used <= this.limit) break;
      this.#entries.delete(e.key);
      await rm(this.#path(e.key), { force: true });
      used -= e.size;
    }
    await this.#save();
  }

  // ---------- 对外操作 ----------

  #require(url) {
    if (typeof url !== 'string' || !this.#opts.allow(url)) throw new HttpError(400, '这个音源不支持缓存');
    return keyOf(url);
  }

  /** 主动缓存，供离线收听。 */
  async keep(items) {
    if (!Array.isArray(items)) throw new HttpError(400, '数据格式不正确');
    const list = items.map(({ url, track }) => ({ key: this.#require(url), url, track }));
    for (const { key, url, track } of list) {
      this.#failed.delete(key);
      const entry = this.#entries.get(key);
      const active = this.#active.get(key);
      if (entry) Object.assign(entry, { pinned: true, track });
      else if (active) Object.assign(active, { pinned: true, track });
      else if (!this.#queue.some((q) => q.key === key)) this.#queue.push({ key, url, track });
    }
    this.#pump();
    await this.#save();
  }

  /** 边听边存的文件一开始不知道是哪首歌，播放后补上，缓存页才能列出来。 */
  async note(url, track) {
    const key = this.#require(url);
    const hit = this.#entries.get(key) || this.#active.get(key);
    if (!hit) return;
    hit.track = track;
    await this.#save();
  }

  async remove(urls) {
    if (!Array.isArray(urls)) throw new HttpError(400, '数据格式不正确');
    for (const url of urls) {
      const key = this.#require(url);
      this.#queue = this.#queue.filter((q) => q.key !== key);
      this.#failed.delete(key);
      this.#active.get(key)?.ctrl.abort();
      if (this.#entries.delete(key)) await rm(this.#path(key), { force: true });
    }
    await this.#save();
  }

  clearAuto() {
    return this.remove([...this.#entries.values()].filter((e) => !e.pinned).map((e) => e.url));
  }

  async setLimit(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0 || bytes > MAX_LIMIT) throw new HttpError(400, '缓存上限不正确');
    this.limit = bytes;
    await this.#evict();
  }

  async close() {
    this.#queue = [];
    for (const dl of this.#active.values()) dl.ctrl.abort();
    await this.#saving.catch(() => {});
  }

  // ---------- 播放 ----------

  async serve(req, res, url) {
    const key = this.#require(url);
    const online = () => {
      res.writeHead(307, { location: url, 'cache-control': 'no-store' });
      res.end();
    };
    const entry = this.#entries.get(key);
    if (entry) {
      if (await stat(this.#path(key)).catch(() => null)) {
        entry.usedAt = Date.now();
        this.#save().catch((err) => console.error('保存缓存记录失败：', err));
        return sendFile(req, res, this.#path(key), entry.type);
      }
      this.#entries.delete(key); // 文件被手动删了，重新下载
    }
    if (req.method === 'HEAD' || (!this.limit && !this.#active.has(key))) return online();

    const dl = this.#begin(url);
    dl.readers += 1;
    res.on('close', () => this.#release(dl));
    try {
      await dl.ready;
    } catch (err) {
      if (err instanceof Skip) return online();
      throw new HttpError(502, '暂时取不到这首歌');
    }
    if (res.destroyed) return;
    const want = parseRange(req.headers.range, dl.size);
    if (want && want.start > dl.got + AHEAD && dl.state === 'active') {
      return this.#passThrough(res, dl, want, online);
    }
    const range = startRange(req, res, dl.size, dl.type);
    if (range) await this.#follow(res, dl, range);
  }

  /** 没人听了就停：只放了个开头的不值得下完，过半的让它下完。 */
  #release(dl) {
    dl.readers -= 1;
    if (dl.readers || dl.state !== 'active') return;
    setTimeout(() => {
      const idle = !dl.readers && !dl.pinned && dl.state === 'active';
      if (idle && dl.got < (dl.size ?? Infinity) / 2) dl.ctrl.abort();
    }, this.#opts.idleMs).unref();
  }

  /** 边下边发：下载写到哪里，就跟着发到哪里。 */
  async #follow(res, dl, { start, end }) {
    const file = this.#path(dl.key);
    const fh = await open(`${file}.part`).catch(() => open(file)).catch(() => null);
    if (!fh) return void res.destroy();
    try {
      let pos = start;
      while (pos <= end && !res.destroyed) {
        const n = Math.min(256 * 1024, dl.got - pos, end - pos + 1);
        if (n > 0) {
          const { bytesRead, buffer } = await fh.read(Buffer.allocUnsafe(n), 0, n, pos);
          if (!bytesRead) return void res.destroy();
          pos += bytesRead;
          if (!res.write(buffer.subarray(0, bytesRead)) && !res.destroyed) await waitFor(res, 'drain', res);
        } else if (dl.state === 'active') await waitFor(dl, 'progress', res);
        else return void res.destroy();
      }
      res.end();
    } finally {
      await fh.close();
    }
  }

  /** 拖到还没下载的位置：这一段直接从音源转发，后台下载照常继续。 */
  async #passThrough(res, dl, { start, end }, online) {
    const ctrl = new AbortController();
    res.on('close', () => ctrl.abort());
    const up = await this.#opts
      .fetchFn(dl.url, { headers: { range: `bytes=${start}-${end}`, 'accept-encoding': 'identity' }, signal: ctrl.signal })
      .catch(() => null);
    if (res.destroyed) return;
    if (up?.status !== 206) {
      await up?.body?.cancel();
      return online();
    }
    res.writeHead(206, {
      'content-type': dl.type,
      'accept-ranges': 'bytes',
      'cache-control': 'no-cache',
      'content-length': end - start + 1,
      'content-range': `bytes ${start}-${end}/${dl.size}`,
    });
    await pipeline(Readable.fromWeb(up.body), res).catch(() => {});
  }
}
