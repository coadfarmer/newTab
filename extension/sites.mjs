export const LIMIT = 12;
export const defaults = () => ({ saved: [], hidden: [], holiday: true, visible: true });

export function webURL(value) {
  try {
    const url = new URL(value);
    if (/^https?:$/.test(url.protocol) && url.hostname && !url.username && !url.password) return url;
  } catch { /* Non-web input */ }
  return null;
}

export function address(value) {
  const text = value.trim();
  if (!text || /[\n\r\t\\]/.test(text)) return null;
  if (/^https?:\/\//i.test(text)) return webURL(text);
  if (/^[a-z][\w+.-]*:(?!\d+(?:[/?#]|$))/i.test(text) || /^[/?#]/.test(text)) return null;
  const local = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])([:/?#]|$)/i.test(text);
  const url = webURL((local ? 'http://' : 'https://') + text);
  if (!url || (!local && !url.hostname.includes('.') && !url.hostname.startsWith('['))) return null;
  return url;
}

export const domain = url => url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');

const compare = (a, b) => b.count - a.count || b.last - a.last || a.key.localeCompare(b.key);

// Keep only one representative URL per host while accumulating all page counts.
export function summarize(items, sites = new Map()) {
  for (const item of items) {
    const url = webURL(item.url);
    if (!url) continue;
    const key = domain(url);
    const count = item.visitCount ?? 1;
    const last = item.lastVisitTime ?? 0;
    const previous = sites.get(key);
    const site = previous ?? { key, count: 0, last: 0 };
    if (!previous || count > site.bestCount ||
        (count === site.bestCount && (last > site.bestLast ||
          (last === site.bestLast && url.href < site.url)))) {
      site.bestCount = count;
      site.bestLast = last;
      site.url = url.href;
      site.name = item.title?.trim() || key;
    }
    site.count += count;
    site.last = Math.max(site.last, last);
    sites.set(key, site);
  }
  return sites;
}

export async function readHistory(search, initialLimit = 50000) {
  // A URL may span many time windows, but visitCount covers all of them.
  // Expand a single window instead of summing overlapping search results.
  const endTime = Date.now() + 1;
  let maxResults = initialLimit;
  for (;;) {
    const rows = await search({ text: '', startTime: 0, endTime, maxResults });
    if (rows.length < maxResults) return summarize(rows);
    maxResults *= 2;
  }
}

export function arrange(history, prefs) {
  const pool = new Map(history);
  for (const entry of prefs.saved) {
    const { key } = entry;
    pool.set(key, { count: 0, last: 0, ...pool.get(key), ...entry });
  }
  for (const key of prefs.hidden) pool.delete(key);
  const slots = Array(Math.min(LIMIT, pool.size)).fill(null);
  const pinned = prefs.saved.filter(s => s.slot != null && pool.has(s.key))
    .sort((a, b) => b.slot - a.slot);
  // Compact from the right only when the requested slot no longer fits.
  let right = slots.length - 1;
  for (const entry of pinned) {
    const i = Math.min(right, entry.slot);
    slots[i] = pool.get(entry.key);
    pool.delete(entry.key);
    right = i - 1;
  }
  const ranked = [...pool.values()].sort(compare);
  let next = 0;
  return slots.map(site => site ?? ranked[next++]);
}

export function remove(prefs, key, history) {
  if (prefs.hidden.includes(key)) return;
  const order = arrange(history, prefs).map(site => site.key);
  const index = order.indexOf(key);
  // Use the visible order, including pins compacted after history was cleared.
  // Removing a tile shifts later pins too. Subsequent ranking changes do not.
  if (index !== -1) {
    for (const entry of prefs.saved) {
      if (entry.slot == null) continue;
      const position = order.indexOf(entry.key);
      if (position >= 0) entry.slot = position > index ? position - 1 : position;
    }
  }
  const previous = prefs.saved.find(entry => entry.key === key);
  if (previous?.custom) previous.slot = null;
  else prefs.saved = prefs.saved.filter(entry => entry.key !== key);
  prefs.hidden.push(key);
}

export function restore(prefs, key) {
  prefs.hidden = prefs.hidden.filter(k => k !== key);
}

export function saveSite(prefs, history, { name, url, pinned }, oldKey = null) {
  const parsed = address(url);
  if (!parsed) throw new Error('请输入有效的 HTTP 或 HTTPS 网址');
  const key = domain(parsed);
  const shown = arrange(history, prefs);
  if (oldKey && !shown.some(site => site.key === oldKey)) throw new Error('快捷方式已改变，请重新选择');
  if (key !== oldKey && (shown.some(site => site.key === key) ||
      (!prefs.hidden.includes(key) && prefs.saved.some(site => site.key === key)))) {
    throw new Error('该域名已有快捷方式，请修改原有快捷方式');
  }
  const previous = shown.find(site => site.key === oldKey);
  let slot = null;
  if (pinned) {
    slot = previous?.slot ?? (previous ? shown.indexOf(previous) : shown.length);
    if (slot >= LIMIT) slot = shown.findLastIndex(site => site.slot == null);
    if (slot < 0) throw new Error('已固定 12 个网站，请先取消固定或移除一个网站');
    // A temporarily compacted pin may own this slot after history was cleared.
    if (prefs.saved.some(entry => entry.slot === slot && entry.key !== oldKey)) {
      for (const entry of prefs.saved) {
        if (entry.slot != null) entry.slot = shown.findIndex(site => site.key === entry.key);
      }
    }
  }
  // A replacement already fills the old slot. Suppress its former domain
  // without shifting the other pins as a standalone removal would.
  if (oldKey && oldKey !== key && !prefs.hidden.includes(oldKey)) prefs.hidden.push(oldKey);
  restore(prefs, key);
  prefs.saved = prefs.saved.filter(entry => entry.key !== key && entry.key !== oldKey);
  const label = name.trim() || key;
  const automatic = previous && !previous.custom && previous.url === parsed.href && previous.name === label;
  // Unpinning a history suggestion returns control of its title and URL to Chrome.
  if (!pinned && automatic) return;
  prefs.saved.push({ key, name: label, url: parsed.href, slot, custom: !automatic });
}
