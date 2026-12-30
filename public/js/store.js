// 收藏、最近播放、歌单和设置，保存在本机 data/state.json。
import { toast } from './ui.js';

const RECENT_MAX = 200;
export const keyOf = (t) => `${t.source}:${t.id}`;

class Store extends EventTarget {
  favorites = [];
  recent = [];
  playlists = [];
  settings = { quality: 'lossless', volume: 0.8, onlineLyrics: true };
  loaded = false;

  #edit(id, patch) {
    this.playlists = this.playlists.map((p) => (p.id === id ? { ...p, ...patch } : p));
    this.changed('playlists');
  }

  async load() {
    const res = await fetch('/api/state');
    if (!res.ok) throw new Error('读取收藏失败');
    const s = await res.json();
    this.favorites = s.favorites || [];
    this.recent = s.recent || [];
    this.playlists = s.playlists || [];
    Object.assign(this.settings, s.settings);
    this.loaded = true;
  }

  isFavorite(track) {
    const key = keyOf(track);
    return this.favorites.some((t) => keyOf(t) === key);
  }

  toggleFavorite(track) {
    const key = keyOf(track);
    if (this.isFavorite(track)) this.favorites = this.favorites.filter((t) => keyOf(t) !== key);
    else this.favorites = [track, ...this.favorites];
    this.changed('favorites');
  }

  addRecent(track) {
    const key = keyOf(track);
    this.recent = [track, ...this.recent.filter((t) => keyOf(t) !== key)].slice(0, RECENT_MAX);
    this.changed('recent');
  }

  playlist(id) {
    return this.playlists.find((p) => p.id === id);
  }

  createPlaylist(name, tracks = []) {
    const list = { id: crypto.randomUUID(), name, tracks: [] };
    this.playlists = [...this.playlists, list];
    this.addToPlaylist(list.id, tracks);
    return list;
  }

  /** 返回 { added, skipped }，已经在歌单里的不重复加。 */
  addToPlaylist(id, tracks) {
    const list = this.playlist(id);
    const have = new Set(list.tracks.map(keyOf));
    const fresh = tracks.filter((t) => !have.has(keyOf(t)) && have.add(keyOf(t)));
    this.#edit(id, { tracks: [...list.tracks, ...fresh] });
    return { added: fresh.length, skipped: tracks.length - fresh.length };
  }

  removeFromPlaylist(id, track) {
    this.#edit(id, { tracks: this.playlist(id).tracks.filter((t) => keyOf(t) !== keyOf(track)) });
  }

  moveInPlaylist(id, from, to) {
    const tracks = this.playlist(id).tracks.slice();
    if (!tracks[to]) return;
    tracks.splice(to, 0, ...tracks.splice(from, 1));
    this.#edit(id, { tracks });
  }

  renamePlaylist(id, name) {
    this.#edit(id, { name });
  }

  deletePlaylist(id) {
    this.playlists = this.playlists.filter((p) => p.id !== id);
    this.changed('playlists');
  }

  set(name, value) {
    this.settings[name] = value;
    this.changed('settings');
  }

  changed(what) {
    this.dispatchEvent(new CustomEvent('change', { detail: what }));
    // 没读到旧数据就不写，免得用空列表盖掉已有收藏。
    if (!this.loaded) return;
    if (what !== 'settings') {
      const { favorites, recent, playlists } = this;
      channel.postMessage({ favorites, recent, playlists });
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), 300);
  }

  async save() {
    clearTimeout(this.timer);
    this.timer = null;
    const { favorites, recent, playlists, settings } = this;
    const body = JSON.stringify({ favorites, recent, playlists, settings });
    try {
      const res = await fetch('/api/state', { method: 'PUT', headers: { 'content-type': 'application/json' }, body });
      if (!res.ok) throw new Error();
    } catch {
      toast('收藏没能保存，请确认江湖音乐还在运行');
    }
  }
}

export const store = new Store();

addEventListener('pagehide', () => {
  if (store.timer) store.save();
});

// 同时开着几个标签页时互相同步，避免后保存的把先保存的收藏盖掉。
const channel = new BroadcastChannel('jianghu-state');
channel.onmessage = ({ data }) => {
  store.favorites = data.favorites;
  store.recent = data.recent;
  if (data.playlists) store.playlists = data.playlists;
  for (const detail of ['favorites', 'playlists']) store.dispatchEvent(new CustomEvent('change', { detail }));
};
