// 入口：侧栏、顶栏、播放栏。
import { cache } from './cache.js';
import { heartButton, note, syncAll, syncCurrent, syncHearts, syncKeeps } from './components.js';
import { onPlaylistsChanged, pages } from './pages.js';
import { player } from './player.js';
import { TOP, backLabel, go, goBack, hrefOf, start, view } from './router.js';
import { store } from './store.js';
import { cover, h, icon, time, toast } from './ui.js';

const $ = (sel) => document.querySelector(sel);
const main = $('#main');

const ICONS = { home: 'compass', indie: 'disc', radio: 'radio', local: 'folder', playlists: 'list', favorites: 'heart', recent: 'clock', cache: 'download' };

const el = {
  cover: $('#np-cover'),
  title: $('#np-title'),
  artist: $('#np-artist'),
  heart: $('#np-heart'),
  toggle: $('#toggle'),
  seek: $('#seek'),
  now: $('#t-now'),
  all: $('#t-all'),
  badge: $('#np-badge'),
  shuffle: $('#shuffle'),
  repeat: $('#repeat'),
  volume: $('#volume'),
  queue: $('#queue'),
  back: $('#back'),
};
let seeking = false;

// ---------- 导航 ----------

function drawNav() {
  document.title = view.title ? `${view.title} - 江湖音乐` : '江湖音乐';
  const label = backLabel();
  el.back.hidden = !label;
  if (label) {
    $('#back-label').textContent = `返回${label}`;
    el.back.title = `返回${label}`;
  }
  $('#q').value = view.page === 'search' ? view.value : '';
  for (const a of document.querySelectorAll('#nav a')) {
    if (a.dataset.page === view.page) a.setAttribute('aria-current', 'page');
    else if (a.dataset.page === view.state.root) a.setAttribute('aria-current', 'true');
    else a.removeAttribute('aria-current');
  }
  $('#open-playing').setAttribute('aria-expanded', view.page === 'playing');
  $('#lyrics-btn').setAttribute('aria-pressed', view.page === 'playing');
  syncAll();
}

const togglePlaying = () => (view.page === 'playing' ? goBack() : go(hrefOf('playing')));

// ---------- 播放栏 ----------

function drawTrack() {
  const t = player.track;
  el.cover.replaceChildren(cover(t.cover, 'small'));
  el.title.textContent = t.title;
  el.artist.textContent = t.artist;
  el.heart.replaceChildren(heartButton(t));
  syncCurrent();
  if (el.queue.open) drawQueue();
}

function drawState() {
  const { playing, stream } = player;
  el.toggle.replaceChildren(icon(playing ? 'pause' : 'play'));
  el.toggle.setAttribute('aria-label', playing ? '暂停' : '播放');
  el.badge.textContent = stream?.label || '';
  el.badge.classList.toggle('lossless', stream?.tier === 'lossless');
  const buffering = playing && player.audio.readyState < 3;
  document.body.classList.toggle('buffering', buffering);
}

function drawTime() {
  const { audio, track } = player;
  const total = track?.live ? NaN : Number.isFinite(audio.duration) ? audio.duration : track?.duration;
  el.seek.disabled = !total;
  if (!seeking) {
    const ratio = total ? audio.currentTime / total : 0;
    el.seek.value = ratio * 1000;
    el.seek.style.setProperty('--fill', `${ratio * 100}%`);
    el.now.textContent = track ? time(audio.currentTime) : '--:--';
    el.seek.setAttribute('aria-valuetext', `${time(audio.currentTime)}，共 ${time(total)}`);
  }
  el.all.textContent = track?.live ? '直播' : time(total);
}

function drawModes() {
  el.shuffle.setAttribute('aria-pressed', player.shuffle);
  el.repeat.setAttribute('aria-pressed', player.repeat !== 'off');
  el.repeat.classList.toggle('one', player.repeat === 'one');
  const name = { off: '不循环', all: '列表循环', one: '单曲循环' }[player.repeat];
  el.repeat.title = name;
  el.repeat.setAttribute('aria-label', `循环模式：${name}`);
  for (const r of document.querySelectorAll('[name=quality]')) r.checked = r.value === store.settings.quality;
}

function drawQueue() {
  const rows = player.queue.map((t, i) =>
    h(
      'li',
      {},
      h('button', { type: 'button', class: i === player.index ? 'current' : '', onclick: () => player.jump(i) }, h('span', {}, t.title), h('span', { class: 'meta' }, t.artist)),
    ),
  );
  $('#queue-list').replaceChildren(...(rows.length ? rows : [note('播放列表是空的。')]));
  $('#queue-list .current')?.scrollIntoView({ block: 'nearest' });
}

function wire() {
  $('#nav').append(...Object.entries(TOP).map(([page, name]) => h('a', { href: hrefOf(page), dataset: { page } }, icon(ICONS[page]), h('span', {}, name))));
  // 已经在这个页面时再点一次，回到顶部
  for (const a of document.querySelectorAll('#nav a, .brand')) {
    a.addEventListener('click', () => a.hash === location.hash && main.scrollTo({ top: 0, behavior: 'smooth' }));
  }
  el.back.prepend(icon('back'));
  el.back.addEventListener('click', goBack);

  $('#search').prepend(icon('search'));
  $('#search').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#q').value.trim();
    if (q) go(hrefOf('search', q));
  });

  for (const [id, name] of Object.entries({ prev: 'prev', next: 'next', shuffle: 'shuffle', repeat: 'repeat', 'queue-btn': 'queue', 'queue-close': 'close', 'lyrics-btn': 'lyrics', 'vol-icon': 'volume' })) {
    $(`#${id}`).append(icon(name));
  }
  el.toggle.addEventListener('click', () => player.toggle());
  $('#prev').addEventListener('click', () => player.prev());
  $('#next').addEventListener('click', () => player.next());
  $('#open-playing').addEventListener('click', togglePlaying);
  $('#lyrics-btn').addEventListener('click', togglePlaying);
  el.shuffle.addEventListener('click', () => {
    player.shuffle = !player.shuffle;
    drawModes();
  });
  el.repeat.addEventListener('click', () => {
    player.repeat = { off: 'all', all: 'one', one: 'off' }[player.repeat];
    drawModes();
  });

  el.seek.addEventListener('input', () => {
    seeking = true;
    const total = Number.isFinite(player.audio.duration) ? player.audio.duration : player.track?.duration || 0;
    el.now.textContent = time((el.seek.value / 1000) * total);
    el.seek.style.setProperty('--fill', `${el.seek.value / 10}%`);
  });
  el.seek.addEventListener('change', () => {
    seeking = false;
    const { duration } = player.audio;
    if (Number.isFinite(duration)) player.audio.currentTime = (el.seek.value / 1000) * duration;
  });

  el.volume.addEventListener('input', () => {
    player.setVolume(el.volume.value / 100);
    el.volume.style.setProperty('--fill', `${el.volume.value}%`);
  });
  for (const r of document.querySelectorAll('[name=quality]')) r.addEventListener('change', () => player.setQuality(r.value));

  $('#queue-btn').addEventListener('click', () => {
    if (el.queue.open) return el.queue.close();
    el.queue.show();
    drawQueue();
  });
  $('#queue-close').addEventListener('click', () => el.queue.close());

  addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.target.closest('input, textarea, select, button, a, dialog')) return;
    e.preventDefault();
    player.toggle();
  });

  player.addEventListener('track', () => {
    drawTrack();
    cache.refresh(); // 顺便看看上一首有没有存完
  });
  player.addEventListener('state', drawState);
  player.addEventListener('time', drawTime);
  cache.addEventListener('change', syncKeeps);
  store.addEventListener('change', ({ detail }) => {
    if (detail === 'favorites') syncHearts();
    if (detail === 'playlists') onPlaylistsChanged();
  });
}

wire();
try {
  await Promise.all([store.load(), cache.refresh()]);
} catch {
  toast('没读到收藏和歌单，这次的改动不会保存。请重启江湖音乐');
}
player.audio.volume = store.settings.volume;
el.volume.value = store.settings.volume * 100;
el.volume.style.setProperty('--fill', `${el.volume.value}%`);
drawModes();
drawState();
drawTime();
start({ main, pages, onChange: drawNav });
