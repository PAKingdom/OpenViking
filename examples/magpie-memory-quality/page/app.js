(() => {
  'use strict';
  const root = document.getElementById('workspace');
  const states = {all:'全部在办', pending:'待审核', approved:'已批准', sending:'发送中', published:'已发布'};
  let data, filter = 'all', busy = false, tab = '审核队列';
  function el(tag, cls = '', ...children) {
    const node = document.createElement(tag);
    node.className = cls;
    node.append(...children);
    return node;
  }
  function button(label, act, cls = '', disabled = false) {
    const b = el('button', cls, label);
    b.disabled = disabled;
    b.onclick = () => { if (!busy) return act(); };
    return b;
  }
  function status(text) {
    const line = el('p', 'notice', text);
    line.setAttribute('role', 'status');
    return line;
  }
  async function refresh(page = 0, next = filter, message = '') {
    busy = true;
    root.replaceChildren(status('正在读取审核队列…'));
    try {
      await magpie.ready;
      const snapshot = await magpie.ovQuality({action:'snapshot', page, filter:next});
      data = snapshot;
      filter = next;
      render(message);
    } catch {
      root.replaceChildren(status('审核服务离线或未启用。请在 Magpie 内检查插件与管理权限。'),
        button('重新连接', () => refresh(page, next)));
    } finally { busy = false; }
  }
  function render(message = '') {
    const bar = el('nav','tabs');
    for (const name of ['审核队列','近期活动','策略与客户端']) {
      const b = button(name, () => {
        if (name === tab) return;
        tab = name;
        return render();
      });
      b.setAttribute('aria-pressed',name === tab);
      bar.append(b);
    }
    bar.append(button('刷新', () => refresh(data.page), 'end'));
    root.replaceChildren(bar);
    if (message) root.append(status(message));
    if (tab === '近期活动') return activity();
    if (tab === '策略与客户端') return policy();
    queue();
  }
  function activity() {
    const summary = el('div','stats');
    for (const [key,title] of Object.entries({rejected:'已拒绝',refusal:'拒答拦截',secret:'敏感信息',duplicate:'重复候选'})) {
      summary.append(el('div','', title, el('strong','',String(data.counts[key] ?? 0))));
    }
    const log = el('section','sheet',el('h2','','操作记录'));
    const names = {purged:'清理过期记录',approved:'批准',dismissed:'拒绝',published:'发布'};
    for (const event of data.history) {
      log.append(el('div','event',el('strong','',Object.hasOwn(names,event.action) ? names[event.action] : event.action),
        event.agent === 'operator' ? '管理员' : event.agent,el('small','',date(event.at))));
    }
    if (!data.history.length) log.append(el('p','empty','暂无操作记录'));
    const area = el('div','row actions');
    guarded(area,'清理过期记录','清理已满 30 天的本地记录，跳过发送中的条目。不会删除远端记忆。',() => act('purge'),'danger');
    root.append(summary,log,area);
  }
  const clients = {codex:'Codex', 'claude-code':'Claude Code', hermes:'Hermes', dsh:'DSH'};
  async function policy() {
    const pane = el('section','sheet',status('读取策略…'));
    root.append(pane);
    let options;
    try {
      options = await magpie.options.get();
      if (!options || !Array.isArray(options.agents ?? []) || !Array.isArray(options.excludePhrases ?? [])) throw Error();
    } catch {
      pane.replaceChildren(status('无法读取插件选项，已禁止保存。请刷新重试。'));
      return;
    }
    const group = el('fieldset','clients',el('legend','','客户端白名单'));
    const inputs = Object.entries(clients).map(([id,name]) => {
      const box = el('input');
      box.type = 'checkbox';
      box.value = id;
      box.checked = options.agents?.includes(id) === true;
      const native = Array.isArray(options.nativeAgents) && options.nativeAgents.includes(id);
      group.append(el('label','',box,el('span','',name,el('small','',native ? '原生 Hook 接管' : '未指定接管'))));
      return box;
    });
    const field = el('textarea');
    field.value = (options.excludePhrases ?? []).join('\n');
    const feedback = status('');
    const save = button('保存策略', async () => {
      const phrases = [...new Set(field.value.split('\n').map(s => s.trim()).filter(Boolean))];
      if (phrases.length > 100 || phrases.some(s => s.length > 256)) {
        feedback.textContent = '最多 100 条，每条不超过 256 个 UTF-16 代码单元。';
        field.focus();
        return;
      }
      busy = true;
      save.disabled = field.disabled = group.disabled = true;
      try {
        const latest = await magpie.options.get();
        if (!latest || Array.isArray(latest) || typeof latest !== 'object' || !Array.isArray(latest.agents ?? [])) throw Error();
        const agents = (latest.agents ?? []).filter(id => !Object.hasOwn(clients,id));
        agents.push(...inputs.filter(box => box.checked).map(box => box.value));
        await magpie.options.set({...latest, agents, excludePhrases:phrases});
        field.value = phrases.join('\n');
        feedback.textContent = '已保存客户端白名单和排除短语。';
      } catch {
        feedback.textContent = '保存失败，请检查权限和插件配置。';
      } finally {
        busy = save.disabled = field.disabled = group.disabled = false;
      }
    },'primary');
    const enabled = options.enabled === true;
    pane.replaceChildren(el('h2','',enabled ? '插件已启用' : '插件未启用'),
      el('p','hint',`网关自动采集${enabled && options.gateway === true && options.autoCapture === true ? '已配置' : '未开启'} · ${options.persist === true ? '已配置持久化' : '未开启持久化，内存候选不会显示在队列中'}`),
      group,el('p','hint','勾选仅允许客户端参与，不会安装 Hook 或启用采集。网关还需匹配密钥白名单和稳定会话。原生接管的客户端跳过网关采集与召回，通过签名 Hook 经 Magpie Hub 提交。两路同时开启时，只有接管名单中的客户端能走 Hook。'),
      el('label','editor','排除短语',field),el('p','hint','每行一个字面短语，最多 100 条。匹配后不保留候选。此策略仅作用于本插件，无法清除客户端历史、网关日志或其他记忆库。'),
      el('div','row',save,feedback));
  }
  function queue() {
    const {counts, page, total, pageSize, items} = data;
    const filters = el('div', 'filters');
    for (const [key, label] of Object.entries(states)) {
      const b = button(label, () => refresh(0, key));
      if (key !== 'all') b.append(el('span', 'count', String(counts[key] ?? 0)));
      b.setAttribute('aria-pressed', key === filter);
      filters.append(b);
    }
    root.append(filters);
    if(counts.evidence) root.append(el('p','hint',`等待整理的原始记录：${counts.evidence} 条，不需要逐条审批。`));
    root.append(el('p','hint',data.publishEnabled === true ? '允许手动发布 · 批准不会自动写入 OpenViking。' : '发布未启用 · 可以审核，不能发布或核对。'));
    if (items.length) {
      const list = el('div','list');
      const detail = el('article','detail');
      const rows = items.map((r, index) => {
        const row = button('', () => select(index), 'entry');
        const summary = r.state === 'published' ? r.uri : r.state === 'sending' ? '等待核对发布结果' : r.draft || r.user || r.text;
        row.append(el('span','row', el('strong','',r.agent || '其他来源'), el('span',`badge ${r.state}`,states[r.state])),
          el('span','excerpt',summary || '无摘要'), el('small','',date(r.at)));
        return row;
      });
      function select(index) {
        rows.forEach((b,i) => b.setAttribute('aria-pressed', i === index));
        inspect(detail, items[index]);
      }
      list.append(...rows);
      select(0);
      root.append(el('div','split',list,detail));
    }
    if (!items.length) root.append(el('p','empty',`暂无${states[filter]}记录`));
    const pages = Math.max(1, Math.ceil(total / pageSize));
    root.append(el('footer','row',`共 ${total} 条`,
      button('上一页', () => refresh(page - 1), 'end', page === 0),
      `${page + 1} / ${pages}`, button('下一页', () => refresh(page + 1), '', page + 1 >= pages)));
  }
  function date(at) {
    return at ? new Date(at).toLocaleString('zh-CN', {hour12:false}) : '时间未知';
  }
  async function act(action, ticket, text) {
    if (busy) return;
    busy = true;
    root.replaceChildren(status('正在处理，请稍候…'));
    let message;
    try {
      await magpie.ovQuality({action, ticket, text});
      message = {approve:'已批准，尚未发布。', reject:'已拒绝同一提案。', publish:'已发布。', reconcile:'已核对。', purge:'已清理过期记录。'}[action];
    } catch {
      message = '未能确认操作结果。请检查最新状态、权限和策略；发送中只能核对，请勿重复发布。';
    }
    return refresh(data.page, filter, message);
  }
  function guarded(area, label, explanation, submit, cls, disabled) {
    const trigger = button(label, () => {
      const cancel = button('取消', () => { area.replaceChildren(...original); trigger.focus(); });
      const original = Array.from(area.children);
      area.replaceChildren(el('p','question',explanation), cancel, button('确认'+label,submit,cls));
      cancel.focus();
    }, cls, disabled);
    area.append(trigger);
  }
  function inspect(panel, r) {
    panel.replaceChildren(el('div','row',el('h2','',states[r.state]),el('small','',r.agent || '', ' · ',date(r.at))));
    if (r.state === 'published') {
      panel.append(el('h3','','记忆 URI'),el('code','',r.uri || '未返回 URI'));
      return;
    }
    const actions = el('div','row actions');
    const locked = data.publishEnabled !== true || !r.ticket;
    if (r.state === 'sending') {
      panel.append(el('p','hint','写入结果待核对。核对只读取远端内容，不会重新发送。'));
      guarded(actions,'核对','读取 OpenViking 并校验内容？', () => act('reconcile',r.ticket),'primary',locked);
    } else if (r.state === 'pending' || r.state === 'approved') {
      panel.append(el('small','meta',`修订 ${r.revision ?? '—'}  ·  有效来源 ${r.sources ?? '—'}  ·  ${r.source || '来源未知'}`));
      if (r.state === 'pending') {
        if (r.draft) panel.append(el('h3','','AI 整理建议 · 请核对'),el('p','copy',r.draft));
        if (r.user) panel.append(el('h3','',r.draft?'用户原文摘录':'用户原文'),el('p','copy',r.user));
        if (r.text) panel.append(el('h3','','候选内容'),el('p','copy',r.text));
        const field = el('textarea');
        if (r.draft) field.value=r.draft;
        field.placeholder = '仅填写有依据、值得长期保留的事实或偏好';
        const counter = el('small');
        const valid = () => r.ticket && field.value.trim() && field.value.length <= 400;
        const approve = button('批准', () => valid() && act('approve',r.ticket,field.value.trim()), 'primary', true);
        field.oninput = () => {
          counter.textContent = `${field.value.length} / 400 UTF-16`;
          approve.disabled = !valid();
        };
        field.oninput();
        panel.append(el('label','editor',el('span','row','审批正文',counter),field));
        actions.append(approve);
      } else {
        panel.append(el('h3','','已批准正文'),el('p','copy',r.text || '正文不可用'));
        guarded(actions,'发布','将上方正文写入 OpenViking，发布后无法在此撤回。继续？', () => act('publish',r.ticket),'primary',locked || !r.text);
      }
      guarded(actions,'拒绝','拒绝将清除同一提案的候选正文，并阻止再次提交。此操作无法撤销。', () => act('reject',r.ticket),'danger',!r.ticket);
    }
    panel.append(actions);
  }
  refresh();
})();
