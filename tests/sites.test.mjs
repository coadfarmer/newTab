import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, defaults, arrange, saveSite, remove, restore, readHistory, address } from '../extension/sites.mjs';

const visits = n => Array.from({length: n}, (_,i) => ({
  id: String(i), url: 'https://s' + i + '.test/', visitCount: n-i, lastVisitTime: 100-i,
}));
const pin = (prefs, history, site) => saveSite(prefs, history, {...site, pinned: true}, site.key);
const extra = {name: '新增', url: 'example.org', pinned: true};

test('同域跨路径、协议、端口合并，保留最高频页面，不合并独立子域', () => {
  const data = summarize([
    {url:'https://www.EXAMPLE.com/a', visitCount: 4},
    {url:'http://example.com:80/b?x=1', visitCount: 6, title:'B'},
    {url:'https://docs.example.com', visitCount: 9},
    {url:'chrome://settings'}, {url:'file:///a'}, {url:'not a url'}
  ]);
  const [a,b] = arrange(data, defaults());
  assert.equal(data.size, 2);
  assert.equal(a.count, 10);
  assert.equal(a.name, 'B');
  assert.equal(b.key, 'docs.example.com');
});
test('并列优先最近访问，再按域名排序', () => {
  const data = summarize(visits(3).map((r,i) => ({...r, visitCount: 1, lastVisitTime: i ? 4 : 1})));
  assert.deepEqual(arrange(data, defaults()).map(s=>s.key), ['s1.test','s2.test','s0.test']);
});
test('固定第 3 和第 9 位，重排、清空、恢复、取消固定', () => {
  const h = summarize(visits(16)), p = defaults();
  const before = arrange(h,p);
  assert.equal(before.length,12);
  for (const i of [2,8]) pin(p,h,before[i]);
  h.get('s15.test').count = 500;
  const after = arrange(h,p);
  assert.equal(after[0].key, 's15.test');
  for (const i of [2,8]) assert.equal(after[i].key,before[i].key);
  assert.deepEqual(arrange(new Map(),p).map(s=>s.key), ['s2.test','s8.test']);
  saveSite(p,h,{...after[2],pinned:false},after[2].key);
  assert.equal(arrange(h,p)[3].key,'s2.test');
  assert.equal(arrange(h,p)[8].key,'s8.test');
});
test('满额替换排名最低的未固定项，全部固定时拦截', () => {
  const h = summarize(visits(13)), p = defaults();
  pin(p,h,arrange(h,p)[11]);
  saveSite(p,h,extra);
  const items = arrange(h,p);
  assert.equal(items[10].key,'example.org');
  assert.equal(items[11].key,'s11.test');
  for (const site of items.slice(0,10)) pin(p,h,site);
  assert.throws(()=>saveSite(p,h,{...extra,url:'example.net'}), /12/);
});
test('移除并重新添加、编辑同域、阻止重复、跨域修改', () => {
  const h = summarize(visits(4)), p = defaults();
  remove(p,'s1.test',h);
  assert.equal(arrange(h,p).length,3);
  saveSite(p,h,{...extra,url:'www.s1.test/new'});
  assert.equal(arrange(h,p)[3].name,'新增');
  assert.throws(()=>saveSite(p,h,{...extra,url:'s1.test/another'}),/已有/);
  saveSite(p,h,extra,'s1.test');
  assert.equal(arrange(h,p).length,4);
  assert.equal(arrange(h,p)[3].key,'example.org');
});
test('安全地址识别和本地开发网址', () => {
  for(const invalid of ['javascript:alert(1)','data:text/html,x','chrome://settings','file:///abc','https://user:pw@a.org','问问 Google']) assert.equal(address(invalid),null);
  assert.equal(address('localhost:8000/test').href, 'http://localhost:8000/test');
  assert.equal(address('example.com/a').href,'https://example.com/a');
});
test('分批统计相同毫秒的记录时既不遗漏也不重复', async () => {
  const rows = visits(25).map((r,i)=>({...r,lastVisitTime: 100-Math.floor(i/7)}));
  const data = await readHistory(async ({endTime,maxResults}) => rows.filter(row=>row.lastVisitTime<endTime).slice(0,maxResults), 4);
  assert.deepEqual(data,summarize(rows));
});
test('大批量记录', () => {
  const items = visits(50000).map((r,i)=>({...r,url:'https://h'+i%1800+'.test/'+i}));
  const data = summarize(items);
  assert.equal(data.size,1800);
  assert.equal(arrange(data,defaults()).length,12);
});
test('未修改的历史网站取消固定后，随历史清除或更新', () => {
  const p = defaults(), h = summarize(visits(3));
  pin(p,h,arrange(h,p)[1]);
  const item = arrange(h,p)[1];
  saveSite(p,h,{...item,pinned:false},item.key);
  assert.deepEqual(p.saved,[]);
  assert.deepEqual(arrange(new Map(),p),[]);
});
test('清空历史后再添加，不重复占用临时收拢的位置', () => {
  const p = defaults(), h = summarize(visits(12));
  for (const i of [2,3,10]) pin(p,h,arrange(h,p)[i]);
  saveSite(p,new Map(),extra);
  assert.equal(new Set(p.saved.map(s=>s.slot)).size,4);
  assert.equal(arrange(new Map(),p)[3].key,'example.org');
});

test('首行移除后所有网站依次前移，固定标记跨行保留，末尾补入下一名', () => {
  const h = summarize(visits(15)), p = defaults();
  for (const i of [0, 3, 7, 11]) pin(p, h, arrange(h, p)[i]);
  remove(p, 's2.test', h);
  const order = arrange(h, p);
  assert.deepEqual(order.map(s => s.key), visits(13).filter(r => r.id !== '2').map(r => 's'+r.id+'.test'));
  assert.deepEqual(order.filter(s => s.slot != null).map(s => s.slot), [0, 2, 6, 10]);
  h.get('s13.test').count = 99;
  assert.equal(arrange(h,p)[6].key, 's7.test');
});

test('黑名单跨刷新生效，同域新路径不再出现，逐一恢复不影响其他域名', () => {
  const h = summarize(visits(7)), p = defaults();
  remove(p, 's0.test', h);
  remove(p, 's1.test', h);
  remove(p, 's1.test', h);
  const saved = JSON.parse(JSON.stringify(p));
  summarize([{url:'https://www.s0.test/other', visitCount: 1000}],h);
  assert.equal(arrange(h,saved)[0].key,'s2.test');
  restore(saved, 's0.test');
  assert.deepEqual(saved.hidden,['s1.test']);
  assert.equal(arrange(h,saved)[0].key,'s0.test');
});

test('恢复手动快捷方式时保留原名称和网址，解除原固定状态', () => {
  const p = defaults(), h = new Map();
  saveSite(p,h,extra);
  remove(p,'example.org',h);
  assert.deepEqual(arrange(h,p),[]);
  restore(p,'example.org');
  const [item] = arrange(h,p);
  assert.equal(item.name,'新增');
  assert.equal(item.url,'https://example.org/');
  assert.equal(item.slot,null);
});
