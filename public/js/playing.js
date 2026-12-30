// 正在播放：大封面与歌词。
import { cache } from './cache.js';
import { addButton, heartButton, keepButton, note } from './components.js';
import { findLyrics, lineAt } from './lyrics.js';
import { player } from './player.js';
import { hrefOf, setTitle, view } from './router.js';
import { store } from './store.js';
import { cover, h } from './ui.js';

const LEAD = 0.25; // 略微提前亮起，看着更跟手
const HANDS_OFF_MS = 4000; // 用户自己滚动后，过一会儿再恢复自动跟随

function lyricsPanel(lyrics, signal) {
  const box = h('div', { class: `lyrics${lyrics.synced ? ' synced' : ''}`, tabIndex: 0, role: 'region', 'aria-label': '歌词' });
  const rows = lyrics.lines.map((l) => {
    const words = [h('span', {}, l.text || '·'), l.sub && h('span', { class: 'sub' }, l.sub)];
    return lyrics.synced
      ? h('button', { type: 'button', class: 'lyric', tabIndex: -1, onclick: () => (player.audio.currentTime = l.time) }, words)
      : h('p', { class: 'lyric' }, words);
  });
  box.append(...rows);
  if (!lyrics.synced) return box;

  let active = -1;
  let touched = 0;
  for (const e of ['wheel', 'touchmove', 'keydown']) box.addEventListener(e, () => (touched = Date.now()), { passive: true });
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const follow = (smooth) => {
    const i = lineAt(lyrics.lines, player.audio.currentTime + LEAD);
    if (i === active) return;
    rows[active]?.classList.remove('active');
    rows[active]?.removeAttribute('aria-current');
    rows[i]?.classList.add('active');
    rows[i]?.setAttribute('aria-current', 'true');
    active = i;
    if (Date.now() - touched < HANDS_OFF_MS) return;
    const row = rows[Math.max(i, 0)];
    box.scrollTo({ top: row.offsetTop - box.clientHeight / 2 + row.offsetHeight / 2, behavior: smooth && !still ? 'smooth' : 'instant' });
  };
  player.addEventListener('time', () => follow(true), { signal });
  requestAnimationFrame(() => follow(false));
  return box;
}

export function playingPage() {
  const me = view;
  const { signal } = me.ctrl;
  const info = h('div', { class: 'playing-info' });
  const words = h('div', { class: 'playing-words' });
  let job;

  const loadLyrics = async () => {
    job?.abort();
    job = new AbortController();
    signal.addEventListener('abort', () => job.abort(), { once: true });
    const mine = job.signal;
    const { track } = player;
    const online = store.settings.onlineLyrics;
    const toggle = h(
      'label',
      { class: 'switch' },
      h('input', {
        type: 'checkbox',
        checked: online,
        onchange: (e) => {
          store.set('onlineLyrics', e.target.checked);
          loadLyrics();
        },
      }),
      '联网找歌词',
    );
    const show = (body, from = '') => words.replaceChildren(body, h('div', { class: 'lyrics-foot' }, h('span', { class: 'meta' }, from), !track.live && toggle));

    if (track.live) return show(note('电台没有歌词。'));
    show(h('div', { class: 'loading', role: 'status' }, '正在找歌词'));
    try {
      const lyrics = await findLyrics(track, { signal: mine, online });
      if (mine.aborted) return;
      if (lyrics?.lines.length) show(lyricsPanel(lyrics, mine), `${lyrics.from}${lyrics.synced ? '' : '，没有时间轴'}`);
      else {
        const tip = track.source === 'local' ? '没有找到歌词。把同名的 .lrc 文件放在歌曲旁边，就会显示在这里。' : online ? '没有找到歌词。纯音乐和小众作品常常没有收录。' : '已关闭联网找歌词。';
        show(note(tip));
      }
    } catch (err) {
      if (mine.aborted) return;
      const why = err instanceof TypeError ? '连不上歌词库，请检查网络。' : err.message;
      show(note(why, h('button', { class: 'btn', type: 'button', onclick: loadLyrics }, '重试')));
    }
  };

  const draw = () => {
    const { track } = player;
    if (!track) {
      info.replaceChildren();
      words.replaceChildren(note('还没有播放，选一首歌开始听吧。'));
      return;
    }
    setTitle(me, track.title);
    info.replaceChildren(
      cover(track.cover, 'large'),
      h('h1', {}, track.title),
      h('p', {}, track.artist),
      track.album && h('p', { class: 'meta' }, track.albumId ? h('a', { href: hrefOf('album', track.albumId) }, track.album) : track.album),
      h('div', { class: 'playing-actions' }, heartButton(track), addButton(track), cache.supports(track) && keepButton(track)),
    );
    loadLyrics();
  };

  player.addEventListener('track', draw, { signal });
  queueMicrotask(draw); // 等页面挂上去再画，歌词才能量出位置
  return [h('div', { class: 'playing' }, info, words)];
}

