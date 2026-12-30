// 江湖音乐本机服务：提供页面、本地音乐库和收藏存储。只监听 127.0.0.1。
import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AudioCache } from './lib/cache.mjs';
import { HttpError, sendFile } from './lib/files.mjs';
import { Library, UserError, readJson, writeJson } from './lib/library.mjs';
import { AUDIO_TYPES } from './lib/tags.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};
const MAX_BODY = 8 * 1024 * 1024;

function sendJson(res, value, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, '内容过大');
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, '请求格式不正确');
  }
}

/** 只接受本机页面的请求，防止其他网站借浏览器读写本地音乐库。 */
function guard(req) {
  const host = (req.headers.host || '').replace(/:\d+$/, '');
  if (host !== 'localhost' && host !== '127.0.0.1') throw new HttpError(403, '只允许本机访问');
  // 其他网站用 <audio>、<img> 之类的标签也能发 GET，凭浏览器附带的来源标记拦下。
  const site = req.headers['sec-fetch-site'];
  if (req.url.startsWith('/api/') && site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, '来源不被允许');
  if (req.method === 'GET' || req.method === 'HEAD') return;
  const { origin } = req.headers;
  if (origin && origin !== `http://${req.headers.host}`) throw new HttpError(403, '来源不被允许');
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new HttpError(415, '需要 JSON');
}

export async function createApp({ dataDir = path.join(ROOT, 'data'), musicDir = path.join(ROOT, 'music'), cacheOptions } = {}) {
  await mkdir(musicDir, { recursive: true });
  const library = new Library({ dataDir, musicDir });
  await library.load();
  const cache = new AudioCache({ dataDir, ...cacheOptions });
  await cache.load();
  const stateFile = path.join(dataDir, 'state.json');
  let state = await readJson(stateFile, {});
  let saving = Promise.resolve();

  async function handle(req, res) {
    guard(req);
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const route = `${req.method} ${pathname}`;

    if (route === 'GET /api/state') return sendJson(res, state);
    if (route === 'PUT /api/state') {
      // 还开着的旧版页面不会带 playlists，这时保留原有歌单。
      const { favorites, recent, settings, playlists = state.playlists || [] } = await readBody(req);
      if (![favorites, recent, playlists].every(Array.isArray)) throw new HttpError(400, '数据格式不正确');
      state = { favorites, recent, playlists, settings };
      saving = saving.catch(() => {}).then(() => writeJson(stateFile, state));
      await saving;
      return sendJson(res, { ok: true });
    }
    if (route === 'GET /api/library') return sendJson(res, library);
    if (route === 'POST /api/library/scan') {
      await library.scan();
      return sendJson(res, library);
    }
    if (route === 'POST /api/library/folders') {
      await library.addFolder((await readBody(req)).path);
      return sendJson(res, library);
    }
    if (route === 'DELETE /api/library/folders') {
      await library.removeFolder((await readBody(req)).path);
      return sendJson(res, library);
    }
    if (pathname === '/api/cache/audio' && (req.method === 'GET' || req.method === 'HEAD')) {
      return cache.serve(req, res, searchParams.get('url'));
    }
    if (route === 'GET /api/cache') return sendJson(res, cache);
    const change = {
      'POST /api/cache/keep': (b) => cache.keep(b.items),
      'POST /api/cache/note': (b) => cache.note(b.url, b.track),
      'POST /api/cache/remove': (b) => cache.remove(b.urls),
      'POST /api/cache/clear': () => cache.clearAuto(),
      'POST /api/cache/limit': (b) => cache.setLimit(b.limit),
    }[route];
    if (change) {
      await change(await readBody(req));
      return sendJson(res, cache);
    }
    const lyrics = /^\/api\/library\/lyrics\/([0-9a-f]{16})$/.exec(pathname);
    if (lyrics && req.method === 'GET') return sendJson(res, { text: await library.lyrics(lyrics[1]) });
    const media = /^\/api\/library\/(audio|cover)\/([0-9a-f]{16})$/.exec(pathname);
    if (media && (req.method === 'GET' || req.method === 'HEAD')) {
      const track = library.get(media[2]);
      if (!track) throw new HttpError(404, '没有这首歌');
      if (media[1] === 'audio') return sendFile(req, res, track.file, AUDIO_TYPES[path.extname(track.file).toLowerCase()]);
      const cover = await library.cover(media[2]);
      if (!cover) throw new HttpError(404, '没有封面');
      res.writeHead(200, { 'content-type': cover.mime, 'cache-control': 'max-age=3600', 'x-content-type-options': 'nosniff' });
      return res.end(cover.data);
    }
    if (pathname.startsWith('/api/')) throw new HttpError(404, '没有这个接口');

    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '不支持的请求');
    const publicDir = path.join(ROOT, 'public');
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      throw new HttpError(400, '地址不正确');
    }
    const file = path.join(publicDir, rel === '/' ? 'index.html' : rel);
    const type = STATIC_TYPES[path.extname(file)];
    if (!file.startsWith(publicDir + path.sep) || !type) throw new HttpError(404, '页面不存在');
    const body = await readFile(file).catch(() => {
      throw new HttpError(404, '页面不存在');
    });
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err.status || (err instanceof UserError ? 400 : 500);
      if (status === 500) console.error(err);
      if (res.headersSent) return res.destroy();
      sendJson(res, { error: status === 500 ? '服务出错了，请看终端里的日志' : err.message }, status);
    });
  });
  return { server, library, cache };
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 4680;
  const url = `http://localhost:${port}`;
  const wantOpen = process.argv.includes('--open');
  const { server, library } = await createApp();
  server.on('error', (err) => {
    if (err.code !== 'EADDRINUSE') throw err;
    console.error(`端口 ${port} 已被占用。如果江湖音乐已经在运行，直接打开 ${url} 即可；否则用 PORT=4681 npm start 换个端口。`);
    if (wantOpen) openBrowser(url);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`江湖音乐已启动：${url}\n把音乐文件放进 ${path.join(ROOT, 'music')} 即可在「本地音乐」里播放。按 Ctrl+C 退出。`);
    if (wantOpen) openBrowser(url);
    library.scan().catch((err) => console.error('扫描本地音乐失败：', err));
  });
}
