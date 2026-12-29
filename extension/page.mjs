import { defaults, arrange, readHistory, remove, restore, saveSite, address, LIMIT } from './sites.mjs';
import { setupSearch } from './search.mjs';

const $ = selector => document.querySelector(selector);
const extension = Boolean(globalThis.chrome?.runtime?.id && chrome.history);
const load = async () => (extension ? (await chrome.storage.local.get('prefs')).prefs :
  JSON.parse(localStorage.getItem('prefs'))) ?? defaults();
const historySearch = params => extension ? chrome.history.search(params) : Promise.resolve([]);
let prefs = defaults();
let historySites = new Map();
let ready = false;
let shown = [];
let selected;
let editing;
let timeout;
const menu = $('#menu');
const editor = $('#editor');
const settings = $('#settings');
const toast = $('#toast');

function notify(message, undo) {
  clearTimeout(timeout);
  toast.hidden = false;
  $('#toast span').textContent = message;
  $('#toast button').hidden = !undo;
  $('#toast button').onclick = () => {
    toast.hidden = true;
    undo?.();
  };
  timeout = setTimeout(() => toast.hidden = true, 5500);
}

// Always merge a change against the latest settings, even in two open tabs.
function change(mutate) {
  return navigator.locks.request('shortcut-settings', async () => {
    const next = await load();
    mutate(next);
    if (extension) await chrome.storage.local.set({ prefs: next });
    else localStorage.setItem('prefs', JSON.stringify(next));
    apply(next);
  });
}

function apply(next) {
  const removed = next.hidden.length > prefs.hidden.length;
  prefs = next;
  const holiday = prefs.holiday;
  $('#brand').classList.toggle('classic', !holiday);
  const asset = holiday ? 'assets/holiday.gif' : 'assets/google.png';
  if ($('#art').getAttribute('src') !== asset) $('#art').src = asset;
  $('#logo').href = holiday ? 'https://doodles.google/doodle/christmas-2026-dec-25/' : 'https://www.google.com/';
  $('#logo').title = holiday ? 'Google 节日涂鸦' : 'Google';
  $('#share').hidden = !holiday;
  $('#festive').setAttribute('aria-pressed', holiday);
  $('#classic').setAttribute('aria-pressed', !holiday);
  $('#visible').checked = prefs.visible;
  renderBlacklist();
  $('#new-site').disabled = !ready;
  $('#shortcuts').hidden = !prefs.visible;
  if (ready) render(removed);
}

function renderBlacklist() {
  const list = $('#blocked');
  $('#empty-list').hidden = prefs.hidden.length > 0;
  $('#restore').hidden = prefs.hidden.length < 2;
  list.replaceChildren(...prefs.hidden.slice().reverse().map(key => {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = key;
    const button = document.createElement('button');
    button.textContent = '恢复';
    button.setAttribute('aria-label', '恢复 ' + key);
    button.onclick = async () => {
      const index = [...list.children].indexOf(row);
      await change(next => restore(next, key));
      const focus = list.children[index] ?? list.lastElementChild;
      (focus?.querySelector('button') ?? $('#new-site')).focus();
    };
    row.append(label, button);
    return row;
  }));
}

// Chrome can return its placeholder globe with a successful image response.
function getIcon(url) {
  const image = new Image(24, 24);
  image.alt = '';
  image.src = chrome.runtime.getURL('/_favicon/') + '?size=48&pageUrl=' + encodeURIComponent(url);
  return image;
}

async function iconPixels(image) {
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 24;
  canvas.getContext('2d').drawImage(image, 0, 0, 24, 24);
  return canvas.toDataURL();
}

const globe = extension && iconPixels(getIcon('https://no-icon.invalid/')).catch(() => null);

function siteTile(site) {
  const tile = $('#tile').content.firstElementChild.cloneNode(true);
  const anchor = tile.querySelector('a');
  anchor.href = site.url;
  anchor.title = site.name + '\n' + site.url;
  tile.querySelector('.label').textContent = site.name;
  const letter = tile.querySelector('.letter');
  letter.textContent = Array.from(site.name)[0].toUpperCase();
  const hue = [...site.key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0);
  letter.style.background = 'hsl(' + hue + ' 36% 44%)';
  if (extension) {
    const img = getIcon(site.url);
    Promise.all([iconPixels(img), globe]).then(([icon, fallback]) => {
      if (icon !== fallback) letter.replaceWith(img);
    }).catch(() => { /* Leave the monogram in place. */ });
  }
  const pinned = site.slot != null;
  tile.querySelector('.pin').hidden = !pinned;
  anchor.setAttribute('aria-label', site.name + (pinned ? '，已固定' : ''));
  const more = tile.querySelector('.more');
  more.setAttribute('aria-label', '更多操作，' + site.name);
  more.onclick = () => {
    if (!menu.hidden && selected === site) return closeMenu();
    closeMenu();
    selected = site;
    more.setAttribute('aria-expanded', 'true');
    $('#toggle-pin').textContent = pinned ? '取消固定' : '固定';
    menu.hidden = false;
    const rect = more.getBoundingClientRect();
    menu.style.left = Math.max(6, Math.min(innerWidth - menu.offsetWidth - 6, rect.right - menu.offsetWidth)) + 'px';
    menu.style.top = Math.max(6, Math.min(innerHeight - menu.offsetHeight - 6, rect.bottom - 5)) + 'px';
    $('#edit').focus({preventScroll: true});
  };
  return tile;
}

function render(removed) {
  closeMenu();
  const grid = $('#shortcuts');
  const sites = arrange(historySites, prefs);
  // Local writes and storage.onChanged can both report the same update.
  if (grid.childElementCount && JSON.stringify(sites) === JSON.stringify(shown)) return;
  const positions = new Map();
  if (removed && prefs.visible && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    shown.forEach((site, i) => positions.set(site.key, grid.children[i].getBoundingClientRect()));
  }
  shown = sites;
  grid.replaceChildren(...shown.map(siteTile));
  if (shown.length < LIMIT) {
    const add = document.createElement('button');
    add.className = 'tile';
    add.id = 'add';
    add.innerHTML = '<span class="disc"><svg><use href="#plus"/></svg></span><span class="label">添加快捷方式</span>';
    add.onclick = () => openEditor();
    grid.append(add);
  }
  if (positions.size) shown.forEach((site, i) => {
    const tile = grid.children[i];
    const from = positions.get(site.key);
    const to = tile.getBoundingClientRect();
    if (from?.x === to.x && from.y === to.y) return;
    const start = from?.y === to.y
      ? { transform: 'translateX(' + (from.x - to.x) + 'px)' }
      : { transform: 'translateX(16px)', opacity: 0 };
    tile.animate([start, { transform: 'translateX(0)', opacity: 1 }], {duration: 180, easing: 'ease-out'});
  });
}

function closeMenu(refocus = false) {
  if (menu.hidden) return;
  const button = $('.more[aria-expanded=true]');
  menu.hidden = true;
  button?.setAttribute('aria-expanded', 'false');
  if (refocus) button?.focus();
}
window.addEventListener('resize', () => closeMenu());
window.addEventListener('scroll', () => closeMenu());
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('#menu, .more')) closeMenu();
});
menu.onkeydown = e => {
  if (['Escape', 'Tab'].includes(e.key)) closeMenu(true);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const buttons = [...menu.children];
    const i = buttons.indexOf(document.activeElement);
    buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus();
  }
};
$('#edit').onclick = () => openEditor(selected);
$('#toggle-pin').onclick = async () => {
  const site = selected;
  closeMenu();
  const pinned = site.slot == null;
  try {
    await change(next => saveSite(next, historySites, { ...site, pinned }, site.key));
    notify(pinned ? '已固定快捷方式' : '已取消固定');
  } catch (error) { notify(error.message); }
};
$('#remove').onclick = async () => {
  const key = selected.key;
  closeMenu();
  let before, after;
  await change(next => {
    before = structuredClone(next.saved);
    remove(next, key, historySites);
    after = JSON.stringify(next.saved);
  });
  notify('已将 ' + key + ' 加入黑名单', () => change(next => {
    if (!next.hidden.includes(key)) return;
    restore(next, key);
    // Do not overwrite edits made in another tab since this removal.
    if (JSON.stringify(next.saved) === after) next.saved = before;
  }));
};

function openEditor(site) {
  closeMenu();
  settings.close();
  editing = site?.key;
  $('#editor-title').textContent = site ? '修改快捷方式' : '添加快捷方式';
  $('#name').value = site?.name ?? '';
  $('#url').value = site?.url ?? '';
  $('#pinned').checked = !site || site.slot != null;
  $('#error').textContent = '';
  editor.showModal();
}
$('#site-form').onsubmit = async event => {
  event.preventDefault();
  const entry = { name: $('#name').value, url: $('#url').value, pinned: $('#pinned').checked };
  try {
    await change(next => {
      saveSite(next, historySites, entry, editing);
      next.visible = true;
    });
    editor.close();
    notify(shown.some(site => site.url === address(entry.url).href) || entry.pinned
      ? '已保存快捷方式' : '已保存，未固定的网站按访问次数显示');
  } catch (error) { $('#error').textContent = error.message; }
};

for (const button of document.querySelectorAll('.close')) {
  button.onclick = () => button.closest('dialog').close();
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('click', e => {
    const r = dialog.getBoundingClientRect();
    if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dialog.close();
  });
}
$('#customize').onclick = () => {
  toast.hidden = true;
  settings.showModal();
};
$('#festive').onclick = () => change(next => next.holiday = true);
$('#classic').onclick = () => change(next => next.holiday = false);
$('#visible').onchange = e => {
  const visible = e.target.checked;
  change(next => next.visible = visible);
};
$('#new-site').onclick = () => openEditor();
$('#restore').onclick = async () => {
  await change(next => next.hidden = []);
  $('#new-site').focus();
};
$('#share').onclick = async () => {
  try {
    const url = $('#logo').href;
    if (navigator.share) await navigator.share({ url });
    else {
      await navigator.clipboard.writeText(url);
      notify('已复制涂鸦链接');
    }
  } catch (error) { if (error.name !== 'AbortError') notify('无法分享，请打开涂鸦后复制链接'); }
};

setupSearch(historySearch);
if (extension) chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.prefs) apply(changes.prefs.newValue ?? defaults());
});
else window.addEventListener('storage', async () => apply(await load()));
apply(await load());
try {
  historySites = await readHistory(historySearch);
} catch {
  notify('暂时无法读取浏览记录，仍可使用已保存的快捷方式');
}
ready = true;
apply(prefs);
