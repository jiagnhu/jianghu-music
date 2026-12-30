// 歌曲缓存的前端状态，实际文件由本机服务保存在 data/cache。
import { store } from './store.js';
import { toast } from './ui.js';

const POLL_MS = 1000;

class SongCache extends EventTarget {
  info = { limit: 0, autoBytes: 0, pinnedBytes: 0, items: [], jobs: [], failed: [] };
  watching = false; // 缓存页开着时持续刷新
  unreachable = false; // 本机服务连不上音源（浏览器却能连），这次就不再绕路
  #items = new Map();
  #jobs = new Map();
  #timer = null;

  supports(track) {
    return (track.source === 'archive' || track.source === 'audius') && !track.streamOnly;
  }

  src(url) {
    return `/api/cache/audio?url=${encodeURIComponent(url)}`;
  }

  has(url) {
    return this.#items.has(url);
  }

  /** 播放这个音源时要不要经过缓存。 */
  usable(track, url) {
    if (!this.supports(track)) return false;
    return this.has(url) || (this.info.limit > 0 && !this.unreachable);
  }

  /** 按当前音质设置，缓存时该存哪个版本。 */
  pick(track) {
    const { lossless, standard } = track.streams;
    return store.settings.quality === 'lossless' ? lossless || standard : standard || lossless;
  }

  #urls(track) {
    return Object.values(track.streams).map((s) => s.url);
  }

  /** pinned 离线可听，busy 正在缓存，none 没有主动缓存。 */
  status(track) {
    const urls = this.#urls(track);
    if (urls.some((u) => this.#items.get(u)?.pinned)) return 'pinned';
    return urls.some((u) => this.#jobs.get(u)?.pinned) ? 'busy' : 'none';
  }

  async #call(path = '', body) {
    const res = await fetch(`/api/cache${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    this.info = data;
    this.#items = new Map(data.items.map((i) => [i.url, i]));
    this.#jobs = new Map(data.jobs.map((i) => [i.url, i]));
    this.dispatchEvent(new Event('change'));
    clearTimeout(this.#timer);
    if (this.watching || data.jobs.some((j) => j.pinned)) this.#timer = setTimeout(() => this.refresh(), POLL_MS);
  }

  refresh() {
    return this.#call().catch(() => {});
  }

  async #act(path, body) {
    try {
      await this.#call(path, body);
      return true;
    } catch (err) {
      toast(err.message || '缓存没有成功，请确认江湖音乐还在运行');
      return false;
    }
  }

  keep(tracks) {
    const items = tracks.filter((t) => this.supports(t) && this.status(t) === 'none').map((track) => ({ url: this.pick(track).url, track }));
    return items.length ? this.#act('/keep', { items }) : true;
  }
  drop(tracks) {
    return this.#act('/remove', { urls: tracks.flatMap((t) => this.#urls(t)).filter((u) => this.#items.has(u) || this.#jobs.has(u)) });
  }
  dismiss(url) {
    return this.#act('/remove', { urls: [url] });
  }
  retry({ url, track }) {
    return this.#act('/keep', { items: [{ url, track }] });
  }
  clearAuto() {
    return this.#act('/clear', {});
  }
  setLimit(limit) {
    return this.#act('/limit', { limit });
  }
  /** 告诉服务正在边听边存的是哪首歌。 */
  note(url, track) {
    return this.#call('/note', { url, track }).catch(() => {});
  }
}

export const cache = new SongCache();
