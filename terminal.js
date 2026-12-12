(() => {
  'use strict';
  const panel = document.createElement('section');
  panel.className = 'panel terminal-panel';
  panel.innerHTML = `<div class="panel-heading"><div class="panel-title"><h2>终端语音 · 天曈智行</h2></div><span id="terminal-state" role="status">等待终端</span></div>
    <div class="dialogue-controls"><label>大屏服务地址 <input id="terminal-url" type="url" placeholder="https://你的大屏服务地址" autocomplete="off"></label><button class="button primary" id="terminal-connect">订阅终端</button><button class="button" id="terminal-disconnect">断开订阅</button><button class="button" id="terminal-login">打开服务登录</button></div>
    <p class="dialogue-notice">只读展示终端麦克风已有的转写与回复，不占用麦克风、不执行硬件指令。状态接口未提供原始音频，三张波形图不会伪装成终端音频。</p>
    <div class="terminal-meta" id="terminal-meta">尚未连接</div><div id="terminal-history" class="dialogue-results" aria-live="polite"></div>`;
  document.querySelector('.main-grid').before(panel);
  const $ = id => document.getElementById(id);
  let socket, timer, enabled = false, lastHistory = '';
  const staticSite = document.documentElement.dataset.hosting === 'static';
  if (!staticSite && location.protocol !== 'file:') $('terminal-url').value = location.origin;
  function endpoint() {
    const url = new URL($('terminal-url').value.trim());
    const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash) throw new Error('服务地址不能包含密钥、用户名或参数');
    if (url.protocol !== 'https:' && !(local && location.protocol !== 'https:' && url.protocol === 'http:')) throw new Error('公网服务必须使用 https://');
    return url.origin;
  }
  function disconnect() {
    enabled = false; clearTimeout(timer);
    const old = socket; socket = null; old?.close();
    $('terminal-state').textContent = '已断开订阅';
  }
  function connect() {
    let base;
    try { base = endpoint(); } catch (e) { $('terminal-state').textContent = e.message; return; }
    enabled = true; clearTimeout(timer);
    const old = socket; socket = null; old?.close();
    const ws = socket = new WebSocket(base.replace(/^http/, 'ws') + '/ws/terminal');
    $('terminal-state').textContent = '正在订阅终端…';
    ws.onmessage = event => {
      if (socket !== ws) return;
      try {
        const data = JSON.parse(event.data);
        $('terminal-state').textContent = data.online ? '终端在线' : '终端离线';
        $('terminal-meta').textContent = `${data.message || ''} · 模式 ${data.mode || '—'} · 语音 ${data.state || '—'} · 采集 ${data.worker || '—'}`;
        const records = Array.isArray(data.history) ? data.history.slice(-100) : [];
        const serialized = JSON.stringify(records);
        if (serialized === lastHistory) return;
        lastHistory = serialized;
        $('terminal-history').replaceChildren();
        if (!records.length) $('terminal-history').textContent = '等待终端语音转写和回复';
        for (const record of records) {
          const p = document.createElement('p'), label = document.createElement('b');
          label.textContent = record.role === 'reply' ? '终端助手：' : '终端用户：';
          p.append(label, document.createTextNode(record.text || ''));
          $('terminal-history').append(p);
        }
      } catch { $('terminal-state').textContent = '终端数据格式异常'; }
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      $('terminal-state').textContent = '连接断开 · 请确认服务登录和终端状态';
      if (enabled) timer = setTimeout(connect, 5000);
    };
    ws.onerror = () => { if (socket === ws) $('terminal-state').textContent = '连接失败，请先打开服务登录'; };
  }
  $('terminal-connect').addEventListener('click', connect);
  $('terminal-disconnect').addEventListener('click', disconnect);
  $('terminal-login').addEventListener('click', () => {
    try { window.open(endpoint(), '_blank', 'noopener,noreferrer'); } catch (e) { $('terminal-state').textContent = e.message; }
  });
  addEventListener('pagehide', disconnect);
  if (!staticSite && location.protocol !== 'file:') connect();
})();
