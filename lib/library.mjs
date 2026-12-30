// 本地音乐库：扫描文件夹、缓存标签、按 id 找文件。
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AUDIO_TYPES, decodeLegacy, readTags } from './tags.mjs';

const SKIP_DIRS = new Set(['node_modules', 'Library', '$RECYCLE.BIN', 'System Volume Information']);
const WORKERS = 16;

export async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value));
  await rename(tmp, file);
}

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    if (!(err instanceof SyntaxError)) throw err;
    // 文件损坏时留一份备份，不直接覆盖掉。
    await rename(file, `${file}.broken-${Date.now()}`);
    return fallback;
  }
}

const trackId = (file) => createHash('sha1').update(file).digest('hex').slice(0, 16);

async function* walk(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // 没有权限或已被移走的子目录，跳过即可
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) yield* walk(full);
    } else if (e.isFile() && AUDIO_TYPES[path.extname(e.name).toLowerCase()]) yield full;
  }
}

export class Library {
  #file;
  #defaultFolder;
  #folders = [];
  #tracks = new Map();
  #scanning = null;

  constructor({ dataDir, musicDir }) {
    this.#file = path.join(dataDir, 'library.json');
    this.#defaultFolder = musicDir;
  }

  async load() {
    const saved = await readJson(this.#file, { folders: [], tracks: [] });
    this.#folders = saved.folders;
    this.#tracks = new Map(saved.tracks.map((t) => [t.id, t]));
  }

  get folders() {
    return [this.#defaultFolder, ...this.#folders];
  }

  get(id) {
    return this.#tracks.get(id);
  }

  toJSON() {
    const byText = (a, b) => (a || '').localeCompare(b || '', 'zh-CN', { numeric: true });
    const tracks = [...this.#tracks.values()]
      .sort((a, b) => byText(a.artist, b.artist) || byText(a.album, b.album) || (a.track || 0) - (b.track || 0) || byText(a.file, b.file))
      .map(({ file, mtime, ...rest }) => ({ ...rest, folder: path.basename(path.dirname(file)) }));
    return { folders: this.folders, defaultFolder: this.#defaultFolder, tracks };
  }

  async addFolder(input) {
    const expanded = String(input || '').trim().replace(/^~(?=\/|$)/, os.homedir());
    if (!path.isAbsolute(expanded)) throw new UserError('请填写完整路径，例如 ~/Music');
    const folder = path.resolve(expanded);
    const info = await stat(folder).catch(() => null);
    if (!info?.isDirectory()) throw new UserError('找不到这个文件夹，请检查路径');
    if (!this.folders.includes(folder)) this.#folders.push(folder);
    await this.scan();
  }

  async removeFolder(folder) {
    this.#folders = this.#folders.filter((f) => f !== folder);
    await this.scan();
  }

  async scan() {
    // 正在扫描时再次请求：等当前这轮结束后重新扫，保证拿到最新的文件夹列表。
    while (this.#scanning) await this.#scanning;
    this.#scanning = this.#scan().finally(() => (this.#scanning = null));
    return this.#scanning;
  }

  async #scan() {
    const files = new Set();
    for (const folder of this.folders) for await (const f of walk(folder)) files.add(f);
    const queue = [...files];
    const next = new Map();
    const worker = async () => {
      for (let file = queue.pop(); file; file = queue.pop()) {
        const id = trackId(file);
        const info = await stat(file).catch(() => null);
        if (!info) continue;
        const known = this.#tracks.get(id);
        if (known && known.mtime === info.mtimeMs && known.size === info.size) {
          next.set(id, known);
          continue;
        }
        const tags = await readTags(file).catch(() => null);
        if (tags) next.set(id, { id, file, mtime: info.mtimeMs, size: info.size, ...tags });
      }
    };
    await Promise.all(Array.from({ length: WORKERS }, worker));
    this.#tracks = next;
    await writeJson(this.#file, { folders: this.#folders, tracks: [...next.values()] });
  }

  async cover(id) {
    const track = this.#tracks.get(id);
    if (!track) return null;
    if (track.hasCover) {
      const { cover } = await readTags(track.file, { withCover: true });
      if (cover?.data.length && /^image\/(jpe?g|png|webp|gif)$/i.test(cover.mime)) return cover;
    }
    const dir = path.dirname(track.file);
    const names = await readdir(dir).catch(() => []);
    const hit = names.find((n) => /^(cover|folder|front|album)\.(jpe?g|png|webp)$/i.test(n));
    if (!hit) return null;
    const ext = path.extname(hit).slice(1).toLowerCase();
    return { mime: `image/${ext === 'jpg' ? 'jpeg' : ext}`, data: await readFile(path.join(dir, hit)) };
  }

  /** 优先用歌曲旁边的同名 .lrc，其次用写在文件里的歌词。 */
  async lyrics(id) {
    const track = this.#tracks.get(id);
    if (!track) return null;
    const { dir, name } = path.parse(track.file);
    const names = await readdir(dir).catch(() => []);
    const lrc = names.find((n) => n.normalize('NFC').toLowerCase() === `${name}.lrc`.normalize('NFC').toLowerCase());
    if (lrc) return decodeLrc(await readFile(path.join(dir, lrc)));
    return (await readTags(track.file, { withLyrics: true })).lyrics || null;
  }
}

function decodeLrc(buf) {
  const utf16 = buf[0] === 0xff && buf[1] === 0xfe ? 'utf-16le' : buf[0] === 0xfe && buf[1] === 0xff ? 'utf-16be' : null;
  return (utf16 ? new TextDecoder(utf16).decode(buf) : decodeLegacy(buf)).replace(/^\ufeff/, '');
}

export class UserError extends Error {}
