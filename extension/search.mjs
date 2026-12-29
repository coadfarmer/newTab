import { address, webURL } from './sites.mjs';

const $ = selector => document.querySelector(selector);
const query = $('#query');
const list = $('#suggestions');
const attachMenu = $('#attach-menu');
const images = $('#images');

function go(value, ai = false) {
  const text = value.trim();
  if (!ai && !text) return query.focus();
  const direct = !ai && address(text);
  const target = new URL('https://www.google.com/search');
  if (ai) target.searchParams.set('udm', '50');
  if (text) target.searchParams.set('q', text);
  location.assign(direct || target);
}

function hideAttachments() {
  attachMenu.hidden = true;
  $('#attach').setAttribute('aria-expanded', 'false');
}

export function setupSearch(search) {
  let timer;
  let version = 0;
  let index = -1;
  let original = '';
  let rows = [];
  function dismiss() {
    version++;
    clearTimeout(timer);
    index = -1;
    rows = [];
    list.hidden = true;
    query.setAttribute('aria-expanded', 'false');
    query.removeAttribute('aria-activedescendant');
  }
  function highlight(i) {
    index = i;
    for (const [j, li] of [...list.children].entries()) {
      li.classList.toggle('active', i === j);
      li.setAttribute('aria-selected', i === j);
    }
    if (i === -1) return query.removeAttribute('aria-activedescendant');
    query.setAttribute('aria-activedescendant', 'suggestion-' + i);
  }
  function suggest() {
    dismiss();
    hideAttachments();
    original = query.value;
    const current = version;
    timer = setTimeout(async () => {
      let results;
      try {
        results = await search({ text: original.trim(), startTime: 0, maxResults: 15 });
      } catch { return; }
      if (current !== version || document.activeElement !== query) return;
      rows = results.filter(row => webURL(row.url)).slice(0, 7);
      if (!rows.length) return;
      list.replaceChildren(...rows.map((row, i) => {
        const li = document.createElement('li');
        li.id = 'suggestion-' + i;
        li.setAttribute('role', 'option');
        const title = document.createElement('span');
        title.textContent = row.title || new URL(row.url).hostname;
        const url = document.createElement('small');
        url.textContent = row.url;
        li.append(title, url);
        li.onmousedown = event => event.preventDefault();
        li.onclick = () => location.assign(row.url);
        li.onmousemove = () => highlight(i);
        return li;
      }));
      list.hidden = false;
      query.setAttribute('aria-expanded', 'true');
    }, 90);
  }
  $('#search').onsubmit = event => {
    event.preventDefault();
    go(rows[index]?.url ?? query.value);
  };
  query.onfocus = suggest;
  query.onclick = () => { if (list.hidden) suggest(); };
  query.oninput = e => { if (!e.isComposing) suggest(); };
  query.oncompositionstart = dismiss;
  query.oncompositionend = suggest;
  query.onblur = dismiss;
  query.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      if (index !== -1) query.value = original;
      dismiss();
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!rows.length) return suggest();
      const n = rows.length + 1;
      highlight((index + 1 + (e.key === 'ArrowDown' ? 1 : -1) + n) % n - 1);
      query.value = rows[index]?.url ?? original;
      list.children[index]?.scrollIntoView({block: 'nearest'});
    }
  };
  $('#ai').onclick = () => go(query.value, true);
  $('#attach').onclick = () => {
    attachMenu.hidden = !attachMenu.hidden;
    $('#attach').setAttribute('aria-expanded', !attachMenu.hidden);
  };
  document.addEventListener('pointerdown', e => {
    if (!e.target.closest('#attach, #attach-menu')) hideAttachments();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !attachMenu.hidden) {
      hideAttachments();
      $('#attach').focus();
    }
  });
  $('#lens').onclick = () => images.showModal();
  $('#by-url').onclick = () => {
    hideAttachments();
    images.showModal();
    $('#image-link').focus();
  };
  $('#upload').onclick = () => {
    hideAttachments();
    images.showModal();
    $('#file').click();
  };
  $('#drop').ondragover = e => e.preventDefault();
  $('#drop').ondrop = e => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (!file?.type.startsWith('image/')) return;
    const data = new DataTransfer();
    data.items.add(file);
    $('#file').files = data.files;
  };
  images.onclose = () => {
    $('#image-upload').reset();
    $('#image-url').reset();
  };
  $('#voice').onclick = listen;
}

function listen() {
  const dialog = $('#speaking');
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const message = $('#transcript');
  const fail = () => {
    $('#voice-title').textContent = '暂时无法识别语音';
    message.textContent = '请检查麦克风权限和网络连接。';
    $('#voice-help').hidden = false;
  };
  $('#voice-title').textContent = '请说话…';
  $('#voice-help').hidden = true;
  message.textContent = '';
  dialog.showModal();
  if (!Recognition) return fail();
  const recognition = new Recognition();
  recognition.lang = 'zh-CN';
  recognition.interimResults = true;
  recognition.onresult = e => {
    if (!dialog.open) return;
    const result = e.results[0];
    message.textContent = result[0].transcript;
    if (result.isFinal) {
      dialog.close();
      go(result[0].transcript);
    }
  };
  recognition.onerror = recognition.onend = () => { if (dialog.open) fail(); };
  dialog.onclose = () => {
    recognition.onerror = recognition.onend = null;
    recognition.abort();
  };
  try { recognition.start(); } catch { fail(); }
}
