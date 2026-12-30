// 播放控制：队列、音质选择、失败时自动换源。
import { cache } from './cache.js';
import { store, keyOf } from './store.js';
import { toast } from './ui.js';

const audio = new Audio();
audio.preload = 'auto';
const warmer = new Audio();
warmer.preload = 'auto';
const MAX_FAILS = 3;
const WARM_SECONDS = 25;

class Player extends EventTarget {
  audio = audio;
  queue = [];
  index = -1;
  stream = null;
  shuffle = false;
  repeat = 'off';
  fails = 0;
  history = [];

  get track() {
    return this.queue[this.index] || null;
  }
  get playing() {
    return !audio.paused;
  }

  playList(tracks, index = 0) {
    this.queue = tracks.slice();
    this.history = [];
    this.fails = 0;
    this.start(index);
  }

  jump(index) {
    this.fails = 0;
    this.history.push(this.index);
    this.start(index);
  }

  start(index) {
    this.index = index;
    const { track } = this;
    if (!track) return;
    this.pending = this.candidates(track);
    this.logged = false;
    this.picked = null;
    this.load(this.pending.shift());
    this.emit('track');
  }

  /** 按偏好排好的可用音源，前一个播不了就用下一个。经过缓存的排在直连前面。 */
  candidates(track) {
    const tiers = store.settings.quality === 'lossless' ? ['lossless', 'standard'] : ['standard', 'lossless'];
    const list = tiers.flatMap((tier) => {
      const stream = track.streams[tier];
      if (!stream) return [];
      const direct = { ...stream, tier, src: stream.url };
      return cache.usable(track, stream.url) ? [{ ...direct, src: cache.src(stream.url) }, direct] : [direct];
    });
    // 断网时先用已经存下来的版本
    return navigator.onLine ? list : list.sort((a, b) => cache.has(b.url) - cache.has(a.url));
  }

  load(stream, at = 0, autoplay = true) {
    this.stream = stream;
    audio.src = stream.src;
    if (at) audio.addEventListener('loadedmetadata', () => (audio.currentTime = at), { once: true });
    if (autoplay) this.resume();
    this.emit('state');
  }

  resume() {
    audio.play().catch((err) => {
      if (err.name === 'NotAllowedError') toast('浏览器拦下了自动播放，请再点一次播放');
      this.emit('state');
    });
  }

  toggle() {
    if (!this.track) return;
    if (!audio.paused) return audio.pause();
    // 电台暂停后重新连线，避免接着放很久以前的缓冲。
    if (this.track.live || audio.error) return this.start(this.index);
    this.resume();
  }

  /** 接下来该放第几首，没有了返回 -1。随机模式提前选定，这样才能预先缓冲。 */
  following() {
    if (this.shuffle && this.queue.length > 1) {
      while (this.picked == null || this.picked === this.index) this.picked = Math.floor(Math.random() * this.queue.length);
      return this.picked;
    }
    if (this.index + 1 < this.queue.length) return this.index + 1;
    return this.repeat === 'all' ? 0 : -1;
  }

  /** 快放完时先缓冲下一首，缩短歌与歌之间的空白。 */
  warmUp() {
    const left = audio.duration - audio.currentTime;
    if (!(left < WARM_SECONDS) || this.repeat === 'one') return;
    const track = this.queue[this.following()];
    if (!track || track.live) return;
    const { src } = this.candidates(track)[0];
    if (warmer.src !== new URL(src, location.href).href) warmer.src = src;
  }

  next(auto = false) {
    if (!this.queue.length) return;
    if (auto && this.repeat === 'one' && !this.fails) return this.start(this.index);
    let i = this.following();
    if (i < 0) {
      if (auto) return this.emit('state');
      i = 0;
    }
    if (!auto) this.fails = 0;
    this.history.push(this.index);
    this.start(i);
  }

  prev() {
    if (!this.queue.length) return;
    if (audio.currentTime > 4 && !this.track.live) return void (audio.currentTime = 0);
    this.fails = 0;
    const back = this.shuffle ? this.history.pop() : undefined;
    this.start(back ?? (this.index - 1 + this.queue.length) % this.queue.length);
  }

  setQuality(q) {
    store.set('quality', q);
    const { track } = this;
    if (!track) return;
    const [best, ...rest] = this.candidates(track);
    if (best.url === this.stream?.url) return;
    this.pending = rest;
    this.load(best, audio.currentTime, !audio.paused);
  }

  setVolume(v) {
    audio.volume = v;
    store.set('volume', v);
  }

  failed() {
    const backup = this.pending?.shift();
    if (backup) {
      this.detour = backup.url === this.stream.url; // 同一个文件，只是改为直连，不用打扰用户
      if (!this.detour) toast(`${this.stream.label} 播不了，已换成 ${backup.label}`);
      return this.load(backup, audio.currentTime);
    }
    audio.pause(); // 出错后浏览器仍算「播放中」，先停下来
    this.fails += 1;
    const name = this.track.title;
    if (this.queue.length > 1 && this.fails < MAX_FAILS && !this.track.live) {
      toast(`「${name}」暂时播不了，跳到下一首`);
      return this.next(true);
    }
    toast(`「${name}」暂时播不了，请检查网络或换一首`);
    this.emit('state');
  }

  emit(type) {
    this.dispatchEvent(new Event(type));
  }
}

export const player = new Player();

audio.addEventListener('error', () => {
  if (player.track && audio.error?.code !== MediaError.MEDIA_ERR_ABORTED) player.failed();
});
audio.addEventListener('ended', () => player.next(true));
audio.addEventListener('timeupdate', () => player.warmUp());
for (const e of ['play', 'pause', 'playing', 'waiting']) audio.addEventListener(e, () => player.emit('state'));
for (const e of ['timeupdate', 'durationchange', 'seeked', 'progress']) audio.addEventListener(e, () => player.emit('time'));
audio.addEventListener('playing', () => {
  player.fails = 0;
  if (player.detour) cache.unreachable = true;
  player.detour = false;
  if (player.logged) return;
  player.logged = true;
  warmer.removeAttribute('src'); // 不再占着上一次的连接
  warmer.load();
  store.addRecent(player.track);
  const { stream, track } = player;
  if (stream.src !== stream.url) cache.note(stream.url, track);
});

// 键盘媒体键、锁屏和控制中心
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  player.addEventListener('track', () => {
    const { title, artist, album, cover } = player.track;
    const artwork = cover ? [{ src: new URL(cover, location.href).href }] : [];
    ms.metadata = new MediaMetadata({ title, artist, album: album || '江湖音乐', artwork });
  });
  player.addEventListener('state', () => (ms.playbackState = player.playing ? 'playing' : 'paused'));
  ms.setActionHandler('play', () => player.toggle());
  ms.setActionHandler('pause', () => audio.pause());
  ms.setActionHandler('previoustrack', () => player.prev());
  ms.setActionHandler('nexttrack', () => player.next());
  ms.setActionHandler('seekto', (d) => {
    if (!player.track?.live) audio.currentTime = d.seekTime;
  });
}

export const isCurrent = (t) => !!player.track && keyOf(player.track) === keyOf(t);
