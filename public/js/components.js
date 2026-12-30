// 各页面共用的部件：曲目列表、专辑网格、收藏/歌单/缓存按钮。
import { cache } from './cache.js';
import { isCurrent, player } from './player.js';
import { go, hrefOf, view } from './router.js';
import { keyOf, store } from './store.js';
import { askText, askYes, cover, dialog, h, icon, size, time, toast } from './ui.js';

export const note = (...kids) => h('p', { class: 'note' }, kids);
export const heading = (title, sub, ...actions) =>
  h('header', { class: 'page-head' }, h('div', {}, h('h1', {}, title), sub && h('p', {}, sub)), actions.length > 0 && h('div', { class: 'actions' }, actions));

// ---------- 收藏、歌单、缓存按钮 ----------

export function heartButton(track) {
  const btn = h('button', { class: 'icon-btn heart', type: 'button', onclick: () => store.toggleFavorite(track) }, icon('heart'));
  btn.dataset.fav = keyOf(track);
  syncHeart(btn, store.isFavorite(track));
  return btn;
}
function syncHeart(btn, on) {
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', on);
  btn.title = on ? '取消收藏' : '收藏';
  btn.setAttribute('aria-label', btn.title);
}

export const addButton = (track) =>
  h('button', { class: 'icon-btn', type: 'button', title: '加入歌单', 'aria-label': '加入歌单', onclick: () => pickPlaylist([track]) }, icon('add'));

export function keepButton(track) {
  const btn = h('button', { class: 'icon-btn keep', type: 'button' });
  btn.track = track;
  btn.dataset.keep = '';
  btn.addEventListener('click', () => {
    const was = cache.status(track);
    if (was === 'none') return cache.keep([track]);
    if (was === 'pinned') toast(`已删除「${track.title}」的缓存`);
    return cache.drop([track]);
  });
  syncKeep(btn);
  return btn;
}
function syncKeep(btn) {
  const { track } = btn;
  btn.hidden = !cache.supports(track);
  const status = cache.status(track);
  if (btn.dataset.status === status) return;
  btn.dataset.status = status;
  btn.replaceChildren(icon(status === 'pinned' ? 'kept' : 'download'));
  btn.title = { none: '缓存到本机，没网也能听', busy: '正在缓存，点击取消', pinned: '已缓存，点击删除' }[status];
  btn.setAttribute('aria-label', btn.title);
}

const CONFIRM_BYTES = 1024 ** 3;

/** 整张专辑或整个歌单的缓存按钮，显示大小和进度。 */
export function keepAllButton(tracks, what) {
  const songs = tracks.filter((t) => cache.supports(t));
  if (!songs.length) return null;
  const btn = h('button', { class: 'btn', type: 'button' });
  const bytes = (list) => list.reduce((n, t) => n + (cache.pick(t).size || 0), 0);
  const count = (s) => songs.filter((t) => cache.status(t) === s).length;
  const sync = () => {
    const done = count('pinned');
    const total = bytes(songs);
    const text = done === songs.length ? `${what}已缓存` : count('busy') ? `正在缓存 ${done}/${songs.length}` : `缓存${what}${total ? `（${size(total)}）` : ''}`;
    btn.replaceChildren(icon(done === songs.length ? 'kept' : 'download'), text);
  };
  btn.addEventListener('click', async () => {
    if (count('pinned') === songs.length || count('busy')) {
      const busy = count('busy');
      const ok = await askYes({
        title: busy ? '停止缓存？' : `删除${what}的缓存？`,
        text: busy ? '还没下完的会停下，已经缓存好的歌会保留。' : '删除后仍然可以在线听。',
        action: busy ? '停止' : '删除',
      });
      if (ok) cache.drop(busy ? songs.filter((t) => cache.status(t) === 'busy') : songs);
      return;
    }
    const rest = songs.filter((t) => cache.status(t) === 'none');
    const need = bytes(rest);
    if (need > CONFIRM_BYTES && !(await askYes({ title: `缓存 ${rest.length} 首歌？`, text: `大约占用 ${size(need)}。想小一点，可以先把音质切到「省流量」。`, action: '开始缓存' }))) return;
    cache.keep(rest);
  });
  cache.addEventListener('change', sync, { signal: view.ctrl.signal });
  store.addEventListener('change', (e) => e.detail === 'settings' && sync(), { signal: view.ctrl.signal });
  sync();
  return btn;
}

/** 选择歌单的弹窗，也可以当场新建。 */
export async function pickPlaylist(tracks) {
  if (!tracks.length) return;
  const picked = await dialog('加入歌单', (close) => {
    const input = h('input', { type: 'text', placeholder: '新歌单的名字', 'aria-label': '新歌单的名字', maxlength: '60' });
    return [
      store.playlists.length > 0 &&
        h(
          'ul',
          { class: 'pick-list' },
          store.playlists.map((p) =>
            h('li', {}, h('button', { type: 'button', onclick: () => close({ id: p.id }) }, h('span', {}, p.name), h('span', { class: 'meta' }, `${p.tracks.length} 首`))),
          ),
        ),
      h(
        'form',
        {
          class: 'inline-form',
          onsubmit: (e) => {
            e.preventDefault();
            if (input.value.trim()) close({ name: input.value.trim() });
          },
        },
        input,
        h('button', { class: 'btn primary', type: 'submit' }, '新建并加入'),
      ),
    ];
  });
  if (!picked) return;
  const list = picked.id ? store.playlist(picked.id) : store.createPlaylist(picked.name);
  if (!list) return toast('这个歌单已经被删除了');
  const { added, skipped } = store.addToPlaylist(list.id, tracks);
  toast(added ? `已把 ${added} 首歌加入「${list.name}」${skipped ? `，${skipped} 首原来就有` : ''}` : `「${list.name}」里已经有了`);
}

export async function newPlaylist() {
  const name = await askText({ title: '新建歌单', label: '歌单名字', action: '新建' });
  if (name) go(hrefOf('playlist', store.createPlaylist(name).id));
}

// ---------- 列表 ----------

const bestLabel = (t) => (t.streams.lossless || t.streams.standard)?.label || '';

/** 歌单里的曲目多出上移、下移、移除。重画后把焦点放回原来的按钮，方便连续操作。 */
function editButtons(playlistId, track, i, count) {
  const act = (name, label, ic, run, disabled) =>
    h(
      'button',
      {
        class: 'icon-btn',
        type: 'button',
        title: label,
        'aria-label': label,
        disabled,
        dataset: { act: name },
        onclick: () => {
          run();
          const row = [...document.querySelectorAll('.track')].find((r) => r.dataset.key === keyOf(track));
          (row?.querySelector(`[data-act=${name}]:not(:disabled)`) || row?.querySelector('.track-main'))?.focus();
        },
      },
      icon(ic),
    );
  return [
    act('up', '上移', 'up', () => store.moveInPlaylist(playlistId, i, i - 1), i === 0),
    act('down', '下移', 'down', () => store.moveInPlaylist(playlistId, i, i + 1), i === count - 1),
    act('remove', '移出歌单', 'close', () => store.removeFromPlaylist(playlistId, track)),
  ];
}

export function trackList(tracks, { covers = true, playlistId } = {}) {
  const canKeep = tracks.some((t) => cache.supports(t));
  return h(
    'ol',
    { class: 'tracks' },
    tracks.map((t, i) => {
      const lossless = !!t.streams.lossless;
      return h(
        'li',
        { class: `track${isCurrent(t) ? ' current' : ''}`, dataset: { key: keyOf(t) } },
        h(
          'button',
          { class: 'track-main', type: 'button', onclick: () => (isCurrent(t) ? player.toggle() : player.playList(tracks, i)) },
          covers ? cover(t.cover, 'small') : h('span', { class: 'num' }, i + 1),
          h('span', { class: 'track-text' }, h('span', { class: 'track-title' }, t.title), h('span', { class: 'track-artist' }, t.artist)),
          h('span', { class: `badge${lossless ? ' lossless' : ''}` }, bestLabel(t)),
          h('span', { class: 'dur' }, t.live ? '直播' : time(t.duration)),
        ),
        h(
          'div',
          { class: 'track-actions' },
          canKeep && h('span', { class: 'keep-slot' }, keepButton(t)),
          playlistId ? editButtons(playlistId, t, i, tracks.length) : addButton(t),
          heartButton(t),
        ),
      );
    }),
  );
}
export const listOrNull = (tracks, opts) => (tracks.length ? trackList(tracks, opts) : null);

export function albumGrid(albums) {
  return h(
    'div',
    { class: 'grid' },
    albums.map((a) =>
      h('a', { class: 'album', href: hrefOf('album', a.id) }, cover(a.cover), h('span', { class: 'album-title' }, a.title), h('span', { class: 'album-artist' }, a.artist)),
    ),
  );
}

/** 一个独立加载的板块：各自转圈、各自报错、可单独重试，互不拖累。 */
export function section(title, load, { sub, hideEmpty = false, empty = '这里暂时没有内容。' } = {}) {
  const body = h('div', { class: 'section-body' });
  const el = h('section', { class: 'section' }, title && h('div', { class: 'section-head' }, h('h2', {}, title), sub && h('p', {}, sub)), body);
  const { signal } = view.ctrl;
  const run = async () => {
    body.replaceChildren(h('div', { class: 'loading', role: 'status' }, '正在加载'));
    try {
      const content = await load(signal);
      if (signal.aborted) return;
      if (content) body.replaceChildren(content);
      else if (hideEmpty) el.remove();
      else body.replaceChildren(note(empty));
    } catch (err) {
      if (signal.aborted) return;
      console.error(err);
      const why = err instanceof TypeError ? '连不上这个音源，请检查网络。' : `加载失败：${err.message}`;
      body.replaceChildren(note(why, h('button', { class: 'btn', type: 'button', onclick: run }, '重试')));
    }
  };
  run();
  return el;
}

// ---------- 让页面上的状态跟上变化 ----------

export function syncCurrent() {
  const key = player.track && keyOf(player.track);
  for (const row of document.querySelectorAll('.track')) row.classList.toggle('current', row.dataset.key === key);
}
export function syncHearts() {
  const favs = new Set(store.favorites.map(keyOf));
  for (const b of document.querySelectorAll('[data-fav]')) syncHeart(b, favs.has(b.dataset.fav));
}
export function syncKeeps() {
  for (const b of document.querySelectorAll('[data-keep]')) syncKeep(b);
}
export function syncAll() {
  syncCurrent();
  syncHearts();
  syncKeeps();
}
