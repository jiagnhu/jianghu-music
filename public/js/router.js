// 页面导航。
//   一级页面：侧栏里的那些，没有返回按钮。
//   二级页面：其余全部，顶部始终有返回按钮，写明会回到哪里。
// 每条浏览记录在 history.state 里带着 { key, root, back }：
//   key 用来找回保留的页面，root 是所属的一级页面，back 是上一页的名字（没有就回到默认上级）。

export const TOP = {
  home: '发现',
  indie: '独立音乐',
  radio: '电台',
  local: '本地音乐',
  playlists: '歌单',
  favorites: '收藏',
  recent: '最近播放',
  cache: '缓存',
};
const PARENT = { playlist: 'playlists' };
const LABELS = { search: '搜索结果', album: '专辑', playlist: '歌单', playing: '正在播放' };
// 这些页面离开后整页留着，返回时内容和滚动位置都不变。其余页面内容会随时变化，返回时重画。
const KEEP = new Set(['home', 'genre', 'indie', 'search', 'album', 'radio']);
const KEEP_MAX = 12;

export let view = null;
const kept = new Map();
let main, pages, onChange;

export const hrefOf = (page, value) =>
  value == null ? (page === 'home' ? '#/' : `#/${page}`) : `#/${page}/${encodeURIComponent(value)}`;

function parse() {
  const [, page = '', arg = ''] = /^#\/([^/]*)\/?(.*)$/.exec(location.hash) || [];
  let value = arg;
  try {
    value = decodeURIComponent(arg);
  } catch {}
  return { page: Object.hasOwn(pages, page || 'home') ? page || 'home' : 'missing', value };
}

const newKey = () => crypto.randomUUID();
const parentOf = (page) => PARENT[page] || 'home';

function leave() {
  if (!view) return;
  view.scroll = main.scrollTop;
  if (!KEEP.has(view.page) || view.replaced) return view.ctrl.abort();
  kept.set(view.state.key, view);
  if (kept.size > KEEP_MAX) {
    const [key, old] = kept.entries().next().value;
    kept.delete(key);
    old.ctrl.abort();
  }
}

function render() {
  const prev = view;
  leave();
  const { page, value } = parse();
  let { state } = history;
  if (!state?.key) {
    const top = page in TOP;
    state = {
      key: newKey(),
      root: top ? page : prev?.state.root || parentOf(page),
      back: !top && prev ? prev.label : null,
    };
    history.replaceState(state, '');
  }
  const old = kept.get(state.key);
  kept.delete(state.key);
  if (old?.hash === location.hash) {
    view = old;
    main.replaceChildren(view.el);
  } else {
    old?.ctrl.abort();
    const el = document.createElement('div');
    el.className = 'page';
    view = { page, value, state, el, hash: location.hash, label: TOP[page] || LABELS[page] || '上一页', title: '', scroll: 0, ctrl: new AbortController() };
    main.replaceChildren(el);
    el.append(...pages[page](value));
  }
  main.scrollTop = view.scroll;
  if (prev) main.focus({ preventScroll: true });
  onChange(view);
}

/** 打开新页面。立即切换，不等浏览器的 hashchange，连点时记录才不会乱。 */
export function go(hash) {
  if (hash === location.hash) return;
  history.pushState(null, '', hash);
  render();
}

/** 用新页面顶替当前这条记录，返回时不会再经过它。 */
function replace(hash, state) {
  if (view) view.replaced = true;
  history.replaceState({ ...state, key: newKey() }, '', hash);
  render();
}

/** 同级切换（例如爵士 → 摇滚）：返回时仍直接回到上级。 */
export const switchTo = (hash) => replace(hash, view.state);

/** 二级页面的返回按钮要写什么；一级页面返回 null。 */
export function backLabel() {
  if (view.page in TOP) return null;
  return view.state.back || TOP[parentOf(view.page)];
}

export function goBack() {
  if (view.state.back) return history.back();
  // 直接用网址打开的页面没有上一页，回到它的上级。
  const page = parentOf(view.page);
  replace(hrefOf(page), { root: page, back: null });
}

/** 数据变了，原地重画当前页面，滚动位置不动。 */
export function redraw() {
  const { scrollTop } = main;
  view.ctrl.abort();
  view.ctrl = new AbortController();
  view.el.replaceChildren(...pages[view.page](view.value));
  main.scrollTop = scrollTop;
  onChange(view);
}

export function setTitle(v, title) {
  v.title = title;
  if (v === view) onChange(view);
}

export function start(opts) {
  ({ main, pages, onChange } = opts);
  history.scrollRestoration = 'manual';
  if (!location.hash) history.replaceState(history.state, '', '#/');
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = e.target.closest('a[href^="#/"]');
    if (!link) return;
    e.preventDefault();
    go(link.getAttribute('href'));
  });
  addEventListener('hashchange', render); // 浏览器的前进、后退和手动改网址
  render();
}
