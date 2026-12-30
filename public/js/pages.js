// 所有页面。每个函数返回要放进页面的元素列表。
import { cache } from './cache.js';
import { albumGrid, heading, keepAllButton, listOrNull, newPlaylist, note, pickPlaylist, section, trackList } from './components.js';
import { player } from './player.js';
import { playingPage } from './playing.js';
import { goBack, hrefOf, redraw, setTitle, switchTo, view } from './router.js';
import * as archive from './sources/archive.js';
import * as audius from './sources/audius.js';
import * as local from './sources/local.js';
import * as radio from './sources/radio.js';
import { keyOf, store } from './store.js';
import { askText, askYes, cover, h, icon, size, toast } from './ui.js';

const PAGE_SIZE = 24;

/** 专辑列表：滚动到接近底部就自动加载下一页，不用点「更多」。 */
function pagedAlbums(load) {
  return async (signal) => {
    const first = await load({ page: 1, signal });
    if (!first.albums.length) return null;
    const grid = albumGrid(first.albums);
    const wrap = h('div', {}, grid);
    if (first.total <= PAGE_SIZE) return wrap;

    let page = 1;
    let loading = false;
    let done = false;
    const foot = h('div', { class: 'more' });
    const probe = h('div', { class: 'scroll-probe', 'aria-hidden': 'true' });

    const stop = () => {
      done = true;
      io.disconnect();
      foot.replaceChildren();
    };
    const loadNext = async () => {
      if (loading || done || signal.aborted) return;
      loading = true;
      foot.replaceChildren(h('div', { class: 'loading', role: 'status' }, '正在加载'));
      try {
        const res = await load({ page: page + 1, signal });
        page += 1;
        grid.append(...albumGrid(res.albums).children);
        if (!res.albums.length || page * PAGE_SIZE >= res.total) return stop();
        foot.replaceChildren();
        // 新内容若仍没填满屏幕，重新观察以便接着加载
        io.unobserve(probe);
        io.observe(probe);
      } catch {
        if (signal.aborted) return;
        foot.replaceChildren(h('button', { class: 'btn', type: 'button', onclick: loadNext }, '没加载出来，点此重试'));
      } finally {
        loading = false;
      }
    };

    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && loadNext(), { rootMargin: '600px 0px' });
    signal.addEventListener('abort', () => io.disconnect());
    io.observe(probe);
    wrap.append(foot, probe);
    return wrap;
  };
}

const playAll = (tracks) =>
  tracks.length > 0 && h('button', { class: 'btn primary', type: 'button', onclick: () => player.playList(tracks) }, icon('play'), '播放全部');

/** 曲风标签。在曲风页里互相切换属于同级，不会增加返回的层数。 */
function indieTabs(current) {
  return h(
    'nav',
    { class: 'genres', 'aria-label': '流派' },
    audius.BROWSE.map((g) => {
      const href = hrefOf('indie', g.id === 'hot' ? null : g.id);
      return h(
        'a',
        {
          href,
          'aria-current': g.id === current && 'page',
          onclick: (e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey) return;
            e.preventDefault();
            if (g.id !== current) switchTo(href);
          },
        },
        g.name,
      );
    }),
  );
}

function genreTabs(current) {
  return h(
    'nav',
    { class: 'genres', 'aria-label': '曲风' },
    archive.GENRES.map((g) => {
      const href = hrefOf('genre', g.id);
      return h(
        'a',
        {
          href,
          'aria-current': g.id === current && 'page',
          onclick: (e) => {
            if (!current || e.metaKey || e.ctrlKey || e.shiftKey) return;
            e.preventDefault();
            if (g.id !== current) switchTo(href);
          },
        },
        g.name,
      );
    }),
  );
}

function playlistCover(tracks) {
  const src = [...new Set(tracks.map((t) => t.cover).filter(Boolean))].slice(0, 4);
  return src.length < 4 ? cover(src[0]) : h('div', { class: 'cover mosaic' }, src.map((s) => cover(s)));
}

const LIMITS = [0, 1, 2, 5, 10, 20].map((gb) => ({ bytes: gb * 1024 ** 3, name: gb ? `${gb} GB` : '关闭' }));

export const pages = {
  home: () => [
    h(
      'div',
      { class: 'hero' },
      h('h1', {}, '好音乐，人人都听得起'),
      h('p', {}, '无损唱片、现场录音和独立音乐人的作品，全部免费，没有广告，也不用登录。'),
    ),
    genreTabs(),
    section('从这里听起', async (signal) => albumGrid(await archive.classics({ signal })), { sub: '几张可以永久免费听的无损录音' }),
    section('疗愈 · 安静钢琴', async (signal) => albumGrid((await archive.genreAlbums('calm', { rows: 12, signal })).albums), {
      sub: '需要静一静的时候，让钢琴陪你：萨蒂、肖邦、德彪西',
    }),
    section('华语老唱片', async (signal) => albumGrid((await archive.genreAlbums('chinese', { rows: 12, signal })).albums), {
      sub: '公有领域的中文历史录音：老上海、戏曲、民乐',
    }),
    section('日本音乐', async (signal) => albumGrid((await archive.genreAlbums('japanese', { rows: 12, signal })).albums), {
      sub: '公版老唱片与 CC 授权的网络厂牌',
    }),
    section('独立音乐人热门', async (signal) => listOrNull(await audius.trending({ signal, limit: 12 })), { sub: '来自 Audius 认证音乐人，320k' }),
    section('24bit 现场', async (signal) => albumGrid((await archive.genreAlbums('live', { rows: 12, signal })).albums), {
      sub: '乐队允许乐迷录制和分享的演出',
    }),
  ],

  genre: (id) => {
    const genre = archive.GENRES.find((g) => g.id === id);
    if (!genre) return pages.missing();
    view.label = genre.name;
    return [heading(genre.name), genreTabs(id), section('', pagedAlbums((o) => archive.genreAlbums(id, o)))];
  },

  indie: (id) => {
    const current = id || 'hot';
    if (!audius.BROWSE.some((g) => g.id === current)) return pages.missing();
    return [
      heading('独立音乐', '来自 Audius 的当代独立音乐人，320k'),
      indieTabs(current),
      section('', async (signal) => listOrNull(await audius.browse(current, { signal, limit: 60 })), {
        empty: '这个流派暂时没拉到，换一个或稍后再试。',
      }),
    ];
  },

  search: (q) => {
    if (!q) return [heading('搜索'), note('在上方输入歌名、歌手或曲风。')];
    return [
      heading(`「${q}」的搜索结果`),
      h('p', { class: 'tip' }, '商业唱片公司的歌通常没有免费授权，这里搜不到。你自己已有的歌可以放进', h('a', { href: hrefOf('local') }, '本地音乐'), '一起听。'),
      section('本地音乐', async () => listOrNull(await local.searchTracks(q)), { hideEmpty: true }),
      section('无损专辑与现场', pagedAlbums((o) => archive.searchAlbums(q, o)), { empty: '没有找到相关专辑，换个英文名或曲风试试。' }),
      section('独立音乐人', async (signal) => listOrNull(await audius.searchTracks(q, { signal })), { empty: '没有找到相关单曲。' }),
      section('电台', async (signal) => listOrNull(await radio.searchStations(q, { signal })), { hideEmpty: true }),
    ];
  },

  album: (id) => {
    const me = view;
    return [
      section('', async (signal) => {
        const a = await archive.album(id, { signal });
        setTitle(me, a.title);
        const meta = [a.year, a.license, `${a.tracks.length} 首`].filter(Boolean).join(' · ');
        return h(
          'div',
          {},
          h(
            'div',
            { class: 'album-head' },
            cover(a.cover, 'large'),
            h(
              'div',
              {},
              h('h1', {}, a.title),
              h('p', {}, a.artist),
              h('p', { class: 'meta' }, meta),
              h(
                'div',
                { class: 'actions' },
                playAll(a.tracks),
                a.tracks.length > 0 && h('button', { class: 'btn', type: 'button', onclick: () => pickPlaylist(a.tracks) }, icon('add'), '加入歌单'),
                keepAllButton(a.tracks, '整张'),
                h('a', { class: 'btn', href: a.page, target: '_blank', rel: 'noopener' }, '查看来源'),
              ),
            ),
          ),
          a.tracks.length ? trackList(a.tracks, { covers: false }) : note('这张专辑没有可以在线播放的文件。'),
        );
      }),
    ];
  },

  playing: playingPage,

  radio: () => [
    heading('电台', '全球公开的网络电台，点开就能听。'),
    ...radio.STATION_GROUPS.map((g) => section(g.name, async (signal) => listOrNull(await radio.stations(g.id, { signal })))),
  ],

  local: () => {
    const body = h('div');
    const draw = (lib) => {
      const input = h('input', { type: 'text', placeholder: '文件夹路径，例如 ~/Music', 'aria-label': '文件夹路径', spellcheck: 'false' });
      const act = async (btn, job, label) => {
        btn.disabled = true;
        const old = btn.textContent;
        btn.textContent = label;
        try {
          draw(await job());
        } catch (err) {
          toast(err.message);
          btn.disabled = false;
          btn.textContent = old;
        }
      };
      const add = h('button', { class: 'btn primary', type: 'submit' }, '添加文件夹');
      // 桌面版用系统的文件夹选择窗口，不用手打路径
      const picker = window.webkit?.messageHandlers?.pickFolder;
      const pick = async () => {
        const path = await picker.postMessage(null);
        if (path) act(choose, () => local.addFolder(path), '正在扫描');
      };
      const choose = h('button', { class: 'btn primary', type: 'button', onclick: pick }, '选择文件夹');
      const rescan = h('button', { class: 'btn', type: 'button', onclick: () => act(rescan, local.scan, '正在扫描') }, '重新扫描');
      body.replaceChildren(
        h(
          'form',
          {
            class: 'inline-form',
            onsubmit: (e) => {
              e.preventDefault();
              act(add, () => local.addFolder(input.value), '正在扫描');
            },
          },
          ...(picker ? [choose] : [input, add]),
          rescan,
        ),
        h(
          'ul',
          { class: 'folders' },
          lib.folders.map((f) =>
            h(
              'li',
              {},
              h('span', {}, f),
              f === lib.defaultFolder
                ? h('span', { class: 'meta' }, '默认')
                : h('button', { class: 'btn', type: 'button', onclick: (e) => act(e.currentTarget, () => local.removeFolder(f), '正在移除') }, '不再扫描'),
            ),
          ),
        ),
        lib.tracks.length
          ? h('div', {}, h('p', { class: 'meta count' }, `共 ${lib.tracks.length} 首`), trackList(lib.tracks))
          : note('还没有歌。把 FLAC、MP3、M4A 或 WAV 文件放进默认文件夹，再点「重新扫描」；或者添加你存歌的文件夹。'),
      );
    };
    return [
      heading('本地音乐', '歌曲只在这台电脑上读取，不会上传。查歌词时会把歌名和歌手发给歌词库，可以在歌词页关掉。'),
      section('', async () => {
        draw(await local.load());
        return body;
      }),
    ];
  },

  playlists: () => [
    heading('歌单', null, h('button', { class: 'btn primary', type: 'button', onclick: newPlaylist }, icon('add'), '新建歌单')),
    store.playlists.length
      ? h(
          'div',
          { class: 'grid spaced' },
          store.playlists.map((p) =>
            h('a', { class: 'album', href: hrefOf('playlist', p.id) }, playlistCover(p.tracks), h('span', { class: 'album-title' }, p.name), h('span', { class: 'album-artist' }, `${p.tracks.length} 首`)),
          ),
        )
      : note('还没有歌单。新建一个，或者在任意歌曲右边点加号，把它加进新歌单。'),
  ],

  playlist: (id) => {
    const p = store.playlist(id);
    if (!p) return [heading('这个歌单已经不在了')];
    const rename = async () => {
      const name = await askText({ title: '重命名歌单', label: '歌单名字', value: p.name, action: '保存' });
      if (name) store.renamePlaylist(id, name);
    };
    const remove = async () => {
      const ok = await askYes({ title: `删除「${p.name}」？`, text: '只删除这个歌单，里面的歌、收藏和缓存都不受影响。歌单删除后无法恢复。', action: '删除歌单' });
      if (!ok) return;
      store.deletePlaylist(id);
      goBack();
    };
    queueMicrotask(() => setTitle(view, p.name));
    return [
      h(
        'div',
        { class: 'album-head' },
        h('div', { class: 'head-cover' }, playlistCover(p.tracks)),
        h(
          'div',
          {},
          h('h1', {}, p.name),
          h('p', { class: 'meta' }, `${p.tracks.length} 首`),
          h(
            'div',
            { class: 'actions' },
            playAll(p.tracks),
            keepAllButton(p.tracks, '歌单'),
            h('button', { class: 'btn', type: 'button', onclick: rename }, '重命名'),
            h('button', { class: 'btn', type: 'button', onclick: remove }, '删除'),
          ),
        ),
      ),
      p.tracks.length ? trackList(p.tracks, { playlistId: id }) : note('歌单还是空的。在任意歌曲右边点加号，就能加进来。'),
    ];
  },

  favorites: () => [
    heading('收藏', null, ...[playAll(store.favorites)].filter(Boolean)),
    store.favorites.length ? trackList(store.favorites) : note('还没有收藏。听到喜欢的歌，点一下右边的心形。'),
  ],

  recent: () => [heading('最近播放'), store.recent.length ? trackList(store.recent) : note('听过的歌会出现在这里。')],

  cache: () => {
    const { signal } = view.ctrl;
    const usage = h('p', { class: 'usage' });
    const jobs = h('div');
    const lists = h('div');
    const limit = h(
      'select',
      { id: 'cache-limit', onchange: (e) => cache.setLimit(Number(e.target.value)) },
      LIMITS.map((l) => h('option', { value: String(l.bytes) }, l.name)),
    );
    const clear = h('button', { class: 'btn', type: 'button', onclick: () => cache.clearAuto() }, '清空边听边存');
    const songs = (items) => [...new Map(items.filter((i) => i.track).map((i) => [keyOf(i.track), i.track])).values()];
    const block = (title, sub, tracks, empty) =>
      h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, title), h('p', {}, sub)), tracks.length ? trackList(tracks) : note(empty));
    let drawn = '';
    const draw = () => {
      const { info } = cache;
      usage.textContent = `离线歌曲占 ${size(info.pinnedBytes)}，边听边存占 ${size(info.autoBytes)}`;
      if (document.activeElement !== limit) limit.value = String(info.limit);
      clear.disabled = !info.autoBytes;
      const busy = info.jobs.filter((j) => j.pinned);
      jobs.replaceChildren(
        ...busy.map((j) =>
          h(
            'div',
            { class: 'job' },
            h('span', {}, j.track?.title || '未命名'),
            h('progress', { max: String(j.size || 1), value: String(j.got), 'aria-label': '缓存进度' }),
            h('span', { class: 'meta' }, j.size ? `${size(j.got)} / ${size(j.size)}` : '等待中'),
          ),
        ),
        ...info.failed.map((f) =>
          h(
            'div',
            { class: 'job failed' },
            h('span', {}, f.track?.title || '未命名'),
            h('span', { class: 'meta' }, `没缓存成功：${f.error}`),
            h('button', { class: 'btn', type: 'button', onclick: () => cache.retry(f) }, '重试'),
            h('button', { class: 'btn', type: 'button', onclick: () => cache.dismiss(f.url) }, '忽略'),
          ),
        ),
      );
      const now = info.items.map((i) => `${i.url}${i.pinned}${!!i.track}`).join();
      if (now === drawn && lists.firstChild) return;
      drawn = now;
      lists.replaceChildren(
        block('离线歌曲', '没网也能听，不会自动删除', songs(info.items.filter((i) => i.pinned)), '还没有离线歌曲。点歌曲右边的下载图标，或在专辑、歌单里整张缓存。'),
        block('边听边存', '听过的在线歌曲会自动存下，再听不用重新加载', songs(info.items.filter((i) => !i.pinned)), '还没有。完整听完一首在线歌曲，就会出现在这里。'),
      );
    };
    cache.addEventListener('change', draw, { signal });
    cache.watching = true;
    signal.addEventListener('abort', () => (cache.watching = false));
    draw();
    cache.refresh();
    return [
      heading('缓存'),
      h('div', { class: 'cache-panel' }, usage, h('div', { class: 'inline-form' }, h('label', { for: 'cache-limit' }, '边听边存上限'), limit, clear)),
      jobs,
      lists,
    ];
  },

  missing: () => [heading('没有这个页面'), note(h('a', { href: hrefOf('home') }, '回到发现'))],
};

/** 歌单有变动时，正在看的歌单页要跟着更新。 */
export function onPlaylistsChanged() {
  if (view?.page === 'playlists' || view?.page === 'playlist') redraw();
}
