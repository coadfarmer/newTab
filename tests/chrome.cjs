const { chromium } = require('playwright');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const profile = mkdtempSync(path.join(tmpdir(), 'newtab-e2e-'));
const errors = [];
let context;
async function start() {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chrome', headless: true, viewport: {width: 1920, height: 958},
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging']
  });
  context.setDefaultTimeout(5000);
  const session = await context.browser().newBrowserCDPSession();
  await session.send('Extensions.loadUnpacked', {path: path.resolve(__dirname, '../extension')});
  context.on('page', p => p.on('pageerror', error => { console.error(error); errors.push(error.message); }));
}
async function newtab() {
  const p = await context.newPage();
  await p.goto('chrome://newtab/');
  assert.match(p.url(), /^chrome-extension:/);
  await p.waitForSelector('.tile');
  return p;
}
async function checkRows(page, counts) {
  const rows = await page.locator('.tile').evaluateAll(tiles => {
    const lines = {};
    for (const tile of tiles) {
      const {x,y,width} = tile.getBoundingClientRect();
      (lines[y] ??= []).push(x + width/2);
    }
    return Object.values(lines).map(xs=>[xs.length, (xs[0]+xs.at(-1)-window.innerWidth)/2]);
  });
  assert.deepEqual(rows.map(row=>row[0]), counts);
  assert.ok(rows.every(row=>Math.abs(row[1])<1));
}
async function run() {
  await start();
  let p = await newtab();
  await checkRows(p, [1]);
  for (const [n, counts] of [[3,[4]],[7,[7,1]],[8,[7,2]],[12,[7,5]]]) {
    await p.evaluate(async n => {
      for (let i=0; i<n; i++) await chrome.history.addUrl({url:'https://site'+i+'.test/'});
    }, n);
    await p.reload();
    await p.waitForSelector('.tile');
    await checkRows(p,counts);
  }
  await p.evaluate(async () => {
    for(let i=0;i<6;i++) await chrome.history.addUrl({url:'https://www.site5.test/most'});
  });
  await p.reload();
  const links = p.locator('.tile a');
  await links.first().waitFor();
  assert.equal(await links.count(),12);
  assert.equal(await links.first().getAttribute('href'),'https://www.site5.test/most');
  console.log('PASS Chrome history, layout 0/3/7/8/12, domain grouping');
  const pagination = await p.evaluate(async () => {
    const { readHistory } = await import('./sites.mjs');
    let calls = 0;
    const grouped = await readHistory(opts => {
      if (++calls > 30) throw Error('pagination failed');
      return chrome.history.search(opts);
    }, 4);
    return [calls,grouped.size,grouped.get('site5.test').count];
  });
  console.log('History batch check',pagination);
  assert.deepEqual(pagination.slice(1),[12,9]);
  const third = await links.nth(2).getAttribute('href');
  const more = i => p.locator('.more').nth(i).click();
  await more(2);
  await p.click('#toggle-pin');
  await p.waitForSelector('.tile:nth-child(3) .pin:visible');
  await p.evaluate(async () => {
    for(let i=0;i<12;i++) await chrome.history.addUrl({url:'https://new.test/'});
  });
  const other = await newtab();
  assert.equal(await other.locator('.tile a').nth(2).getAttribute('href'), third);
  await more(2);
  await p.click('#edit');
  assert.equal(await p.isChecked('#pinned'),true);
  await p.fill('#name','固定网站');
  await p.click('#site-form .primary');
  await other.waitForSelector('text=固定网站');
  await more(2);
  await p.click('#remove');
  await p.click('#toast button');
  await p.waitForSelector('text=固定网站');
  await p.click('#customize');
  await p.click('#classic');
  await p.waitForSelector('.classic');
  await p.click('#visible');
  await p.waitForSelector('#shortcuts',{state:'hidden'});
  await p.click('#visible');
  await p.click('#festive');
  await p.click('#new-site');
  await p.fill('#url','example.org');
  await p.click('#site-form .primary');
  await p.waitForSelector('a[href="https://example.org/"]');
  await p.setViewportSize({width: 360,height: 750});
  await checkRows(p,[3,3,3,3]);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  console.log('PASS fixed positions, edit, multi-tab, remove/undo, settings, full grid add, narrow screen');
  await context.close();
  await start();
  p = await newtab();
  assert.equal(await p.locator('.tile a').nth(2).getAttribute('href'),third);
  await p.waitForSelector('text=固定网站');
  await p.screenshot({path:path.join(tmpdir(),'newtab-desktop.png')});
  assert.equal(await p.locator('#customize').innerText(), '');
  assert.ok(await p.getByRole('button',{name:'编辑新标签页'}).isVisible());
  const urls = () => p.locator('.tile a').evaluateAll(els => els.map(el => el.href));
  const before = await urls();
  await more(0);
  await p.click('#remove');
  await p.waitForSelector('.tile:nth-child(2) .pin:visible');
  assert.deepEqual((await urls()).slice(0,11),before.slice(1));
  await p.click('#toast button');
  await p.waitForSelector('.tile:nth-child(3) .pin:visible');
  assert.deepEqual(await urls(),before);
  await more(0);
  await p.click('#remove');
  await p.waitForSelector('.tile:nth-child(2) .pin:visible');
  await more(0);
  await p.click('#remove');
  await p.waitForSelector('.tile:nth-child(1) .pin:visible');
  await p.reload();
  await p.waitForSelector('.tile a');
  assert.ok(!(await urls()).includes(before[0]) && !(await urls()).includes(before[1]));
  await p.click('#customize');
  const blocked = p.locator('#blocked li');
  assert.equal(await blocked.count(),2);
  await p.screenshot({path:path.join(tmpdir(),'newtab-blacklist.png'),clip:{x:1524,y:0,width:396,height:620}});
  const host = i => new URL(before[i]).hostname.replace(/^www\./,'');
  await p.getByRole('button',{name:'恢复 '+host(1),exact:true}).click();
  await blocked.filter({hasText:host(1)}).waitFor({state:'hidden'});
  assert.equal(await blocked.count(),1);
  assert.ok((await urls()).includes(before[1]) && !(await urls()).includes(before[0]));
  await p.getByRole('button',{name:'恢复 '+host(0),exact:true}).click();
  await p.waitForSelector('#empty-list');
  await p.keyboard.press('Escape');
  assert.ok((await urls()).includes(before[0]));
  assert.equal((await urls())[0],third);
  console.log('PASS icon-only editor, shifting pins, undo, blacklist persistence and individual restore');
  await more(0);
  await p.screenshot({path:path.join(tmpdir(),'newtab-menu.png'),clip:{x:640,y:410,width:450,height:245}});
  await p.click('#toggle-pin');
  await p.locator('.tile:nth-child(1) .pin:visible').waitFor({state:'hidden'});
  await p.fill('#query','site5');
  await p.waitForSelector('#suggestions li');
  await p.press('#query','ArrowDown');
  assert.match(await p.inputValue('#query'),/https:/);
  await p.press('#query','Escape');
  assert.equal(await p.inputValue('#query'),'site5');
  await p.click('#attach');
  await p.click('#by-url');
  await p.waitForSelector('#images[open]');
  await p.keyboard.press('Escape');
  await p.click('#lens');
  await p.waitForSelector('#images[open]');
  await p.keyboard.press('Escape');
  await p.click('#voice');
  await p.waitForSelector('#speaking[open]');
  await p.keyboard.press('Escape');
  console.log('PASS persistence after relaunch, keyboard, Lens and speech dialogs');
  for (const [text, button, target] of [
    ['测试 关键字',null,'https://www.google.com/search?q=%E6%B5%8B%E8%AF%95+%E5%85%B3%E9%94%AE%E5%AD%97'],
    ['example.org/a',null,'https://example.org/a'],
    ['hello','#ai','https://www.google.com/search?udm=50&q=hello']
  ]) {
    const tab = await newtab();
    await tab.route('https://**/*', route=>route.fulfill({body:'OK'}));
    await tab.fill('#query',text);
    const nav = tab.waitForRequest(r=>r.isNavigationRequest());
    if(button) await tab.click(button);
    else await tab.press('#query','Enter');
    assert.equal((await nav).url(),target);
    await tab.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS search, address and AI navigation (network intercepted)');
}
run().catch(error=>{console.error(error);process.exitCode=1}).finally(async()=>{
  await context?.close();
  rmSync(profile,{recursive:true,force:true});
});
