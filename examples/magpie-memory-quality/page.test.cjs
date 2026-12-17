const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const asset = name => fs.readFileSync(`${__dirname}/page/${name}`, 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.value = ''; this.disabled = false; }
  set textContent(s) { this.children = [String(s)]; }
  get textContent() { return this.children.map(c => c.textContent ?? c).join(''); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this[key] = String(value); }
  focus() {}
  click() { if (!this.disabled) return this.onclick(); }
  all() { return [this, ...this.children.flatMap(x => x.all?.() ?? [])]; }
}
async function mount(data = {}, options = {}, ready = Promise.resolve()) {
  const root = new Element('main'), calls = [], saves = [];
  const magpie = { ready, options: {get: async () => structuredClone(options), set: async o => saves.push(structuredClone(o))},
    ovQuality: async req => {
      calls.push(structuredClone(req));
      return req.action === 'snapshot' ? {items: [], history: [], counts: {}, page: req.page, pageSize: 20, total: 0, ...data} : {state: 'approved'};
    }};
  const document = {getElementById: () => root, createElement: tag => new Element(tag)};
  vm.runInNewContext(asset('app.js'), {document, magpie});
  await tick();
  const find = label => root.all().find(x => x.tag === 'button' && x.textContent.startsWith(label));
  return {root, calls, saves, find, magpie, field: () => root.all().find(x => x.tag === 'textarea')};
}
test('waits for the host then requests the active queue, pages and resets filters', async () => {
  let start;
  const ui = await mount({total: 21}, {}, new Promise(resolve => {start = resolve}));
  assert.deepEqual(ui.calls, []);
  start(); await tick();
  assert.deepEqual(ui.calls, [{action:'snapshot', page:0, filter:'all'}]);
  await ui.find('下一页').click();
  assert.equal(ui.calls.at(-1).page, 1);
  await ui.find('已发布').click();
  assert.deepEqual(ui.calls.at(-1), {action:'snapshot', page:0, filter:'published'});
});
const item = {agent:'codex', ticket:'t', text:'<img src=x>', user:'原始请求', at:1};
test('approval requires explicit UTF16 bounded input, no automatic publishing', async () => {
  const ui = await mount({items:[{...item,state:'pending'}], publishEnabled:true});
  const field = ui.field();
  assert.equal(field.value, '');
  for (const value of [' ', '🪶'.repeat(201), '🪶'.repeat(200)]) {
    field.value = value; field.oninput();
    assert.equal(ui.find('批准').disabled, value.length !== 400);
  }
  await ui.find('批准').click();
  assert.deepEqual(ui.calls.slice(1), [{action:'approve',ticket:'t',text:field.value},ui.calls[0]]);
});
for (const [state, label, action] of [['pending','拒绝','reject'],['approved','发布','publish'],['sending','核对','reconcile']]) {
  test(state + ' requires confirmation and refresh', async () => {
    const ui = await mount({items:[{...item,state}], publishEnabled:true});
    if (state === 'sending') assert.ok(!ui.find('拒绝') && !ui.find('发布'));
    ui.find(label).click(); ui.find('取消').click();
    ui.find(label).click(); assert.equal(ui.calls.length,1);
    await ui.find('确认'+label).click();
    assert.equal(ui.calls[1].action,action);
    assert.deepEqual(ui.calls[2],ui.calls[0]);
  });
}
test('publishing defaults off and published rows expose URI only', async () => {
  const ui = await mount({items:[{...item,state:'approved'}]});
  assert.ok(ui.find('发布').disabled);
  const published = await mount({items:[{...item,state:'published',uri:'viking://test'}]});
  assert.match(published.root.textContent,/viking:\/\/test/);
  assert.doesNotMatch(published.root.textContent,/原始请求|<img/);
});
test('activity shows metadata and confirms expiry cleanup', async () => {
  const ui = await mount({history:[{agent:'hermes', action:'dismissed',at:10}]});
  await ui.find('近期活动').click();
  assert.match(ui.root.textContent,/hermes/);
  ui.find('清理').click();
  assert.equal(ui.calls.length,1);
  await ui.find('确认清理').click();
  assert.equal(ui.calls[1].action,'purge');
});
test('save merges the latest unrelated settings, keeps unknown clients and native routing', async () => {
  const options = {agents:['future','codex'],nativeAgents:['codex'],excludePhrases:['old'],publish:false};
  const ui = await mount({},options);
  await ui.find('策略与客户端').click();
  const inputs = ui.root.all().filter(x => x.tag === 'input');
  assert.equal(inputs.length,4);
  inputs.find(x => x.value === 'dsh').checked = true;
  options.publish = true;
  ui.field().value = ' new \nnew';
  await ui.find('保存').click();
  assert.deepEqual(ui.saves,[{...options,agents:['future','codex','dsh'],excludePhrases:['new']}]);
});
test('static assets stay sandbox compatible', () => {
  const html = asset('index.html');
  assert.deepEqual([...html.matchAll(/<script src="([^"]+)"[^>]*><\/script>/g)].map(m=>m[1]),['_magpie/bridge.js','app.js']);
  assert.doesNotMatch(html+asset('app.js')+asset('style.css'), /innerHTML|https?:|fetch\(|document\.cookie|\b(?:alert|prompt|confirm)\(/i);
  assert.doesNotMatch(html, /\son\w+\s*=/i);
  assert.match(asset('style.css'), /--magpie-pane/);
  assert.match(asset('icon.svg'), /<svg/);
});
