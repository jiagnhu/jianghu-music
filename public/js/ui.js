// 小型界面工具。远程数据一律走 textContent，不拼 HTML。
const SVG_NS = 'http://www.w3.org/2000/svg';

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

const PATHS = {
  play: 'M8 5.2v13.6a.6.6 0 0 0 .92.5l10.5-6.8a.6.6 0 0 0 0-1L8.92 4.7A.6.6 0 0 0 8 5.2z',
  pause: 'M7 5h3.4v14H7zM13.6 5H17v14h-3.4z',
  next: 'M5 5.6v12.8a.6.6 0 0 0 .93.5L15 13v5.5h2.6v-13H15V11L5.93 5.1a.6.6 0 0 0-.93.5z',
  prev: 'M19 5.6v12.8a.6.6 0 0 1-.93.5L9 13v5.5H6.4v-13H9V11l9.07-5.9a.6.6 0 0 1 .93.5z',
};
const STROKES = {
  compass: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM15.5 8.5l-2 5-5 2 2-5z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  radio: 'M12 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM8.5 15.5a5 5 0 0 1 0-7M15.5 8.5a5 5 0 0 1 0 7M5.6 18.4a9 9 0 0 1 0-12.8M18.4 5.6a9 9 0 0 1 0 12.8',
  folder: 'M3.5 7a1.5 1.5 0 0 1 1.5-1.5h4l2 2.5h8a1.5 1.5 0 0 1 1.5 1.5V17a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 17z',
  heart: 'M12 19.5S4 15 4 9.3A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.3c0 5.7-8 10.2-8 10.2z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5V12l3 2',
  shuffle: 'M4 7h3.5l8 10H20M4 17h3.5l2.2-2.8M13.2 9.8 15.5 7H20M17.5 4.5 20 7l-2.5 2.5M17.5 14.5 20 17l-2.5 2.5',
  repeat: 'M17 3.5 20 6.5l-3 3M4 11.5v-1a4 4 0 0 1 4-4h12M7 20.5l-3-3 3-3M20 12.5v1a4 4 0 0 1-4 4H4',
  volume: 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11',
  queue: 'M4 6.5h16M4 12h10M4 17.5h10M18 11.5v7M18 11.5l2.5 1.2',
  close: 'M6 6l12 12M18 6 6 18',
  back: 'M14.5 5.5 8 12l6.5 6.5',
  list: 'M4 6.5h11M4 12h7M4 17.5h7M17.5 17.5a2 2 0 1 1-2-2 2 2 0 0 1 2 2zM17.5 17.5V8l3 1.2',
  add: 'M12 5.5v13M5.5 12h13',
  up: 'M6.5 14.5 12 9l5.5 5.5',
  down: 'M6.5 9.5 12 15l5.5-5.5',
  download: 'M12 4v10.5M7.5 10.5 12 15l4.5-4.5M5 19.5h14',
  kept: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.3 12.2l2.6 2.6 4.9-5.2',
  lyrics: 'M4 6.5h16M7 11h10M4 15.5h16M9 20h6',
  disc: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
};

export function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon', PATHS[name] ? 'solid' : 'line');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', PATHS[name] || STROKES[name]);
  svg.append(path);
  return svg;
}

export function time(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '--:--';
  const s = Math.floor(sec);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(s >= 3600 ? 2 : 1, '0');
  return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
}

export function size(bytes) {
  if (!bytes) return '0 MB';
  const mb = bytes / 1024 ** 2;
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

/** 封面加载失败时露出底下的山形占位图。 */
export function cover(src, cls = '') {
  const box = h('div', { class: `cover ${cls}` });
  if (src) {
    const img = h('img', { src, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => img.remove());
    box.append(img);
  }
  return box;
}

let toastTimer;
export function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4000);
}

/** 弹窗。build(close) 返回内容，close(值) 关闭并给出结果；按 Esc 或点外面得到 undefined。 */
export function dialog(title, build) {
  return new Promise((resolve) => {
    const el = h('dialog', { class: 'modal', 'aria-label': title });
    // 主动关闭时立即收尾。浏览器的 close 事件会晚一帧，页面在后台时更久，只用来处理 Esc。
    const close = (value) => {
      if (!el.isConnected) return;
      el.close();
      el.remove();
      resolve(value);
    };
    el.append(h('h2', {}, title), ...[build(close)].flat().filter(Boolean));
    el.addEventListener('click', (e) => e.target === el && close());
    el.addEventListener('close', () => close());
    document.body.append(el);
    el.showModal();
  });
}

/** 问一段文字，取消返回 undefined。 */
export function askText({ title, label, value = '', action }) {
  return dialog(title, (close) => {
    const input = h('input', { type: 'text', 'aria-label': label, placeholder: label, maxlength: '60', autofocus: true });
    input.value = value;
    return h(
      'form',
      {
        onsubmit: (e) => {
          e.preventDefault();
          if (input.value.trim()) close(input.value.trim());
        },
      },
      input,
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, '取消'), h('button', { class: 'btn primary', type: 'submit' }, action)),
    );
  });
}

export function askYes({ title, text, action }) {
  return dialog(title, (close) => [
    h('p', {}, text),
    h(
      'div',
      { class: 'modal-actions' },
      h('button', { class: 'btn', type: 'button', autofocus: true, onclick: () => close(false) }, '取消'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => close(true) }, action),
    ),
  ]);
}
