(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const pad = value => String(value).padStart(2, '0');
  const timeOf = date => `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  let paused = false, elapsed = 0, tick = 0, records = [], toastTimer;
  const staticSite = document.documentElement.dataset.hosting === 'static';
  const served = location.protocol !== 'file:';
  let remote = served, packet = null, socket, reconnectTimer, revision = -1, serverState = null;
  const phrases = [
    '欢迎使用语音识别系统，当前正在为您实时采集并分析语音数据。',
    '系统可以有效过滤环境噪音，提取清晰的人声，让每一次表达都被准确记录。',
    '您可以在右侧查看当前识别的语种、响应时延，以及语音识别准确率。',
    '声纹图谱展示了声音的频率特征，帮助我们更好地理解每一段语音。',
    '即使在有背景噪音的环境中，系统也能持续保持稳定的识别效果。',
    '本次会议的讨论内容将自动整理为文字，方便后续查阅与归档。',
    '接下来，我们将继续关注语音信号的变化，并实时更新分析结果。',
    '感谢您的使用，清晰的声音让沟通更加高效，也让信息传递更加准确。'
  ];
  const chartState = new Map();
  let previousPacket = null, packetReceivedAt = 0;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  function noise(n, seed) {
    const x = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453;
    return (x - Math.floor(x)) * 2 - 1;
  }
  function signal(x, seed, type) {
    if (type === 'noise') {
      const envelope = .14 + .2 * Math.pow(Math.sin(x * 11 + .7), 4) + .15 * Math.exp(-Math.pow((x - .46) * 12, 2));
      return envelope * (Math.sin(x * 410 + seed * .22) * .45 + Math.sin(x * 761 + seed * .17) * .25 + noise(Math.floor(x * 950), seed) * .7);
    }
    const envelope = .04 + .52 * Math.exp(-Math.pow((x - .19) * 12, 2)) + .68 * Math.exp(-Math.pow((x - .48) * 9, 2)) + .53 * Math.exp(-Math.pow((x - .76) * 11, 2));
    return envelope * (Math.sin(x * 600 + seed * .12) * .73 + Math.sin(x * 1011 + seed * .19) * .2 + noise(Math.floor(x * 1200), seed) * .12);
  }
  function draw(canvas, phase = tick) {
    const box = canvas.getBoundingClientRect();
    const w = box.width, h = box.height;
    if (w < 1 || h < 1) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const left = 37, right = w - 9, top = 12, bottom = h - 23;
    const pw = right - left, ph = bottom - top;
    if (pw <= 0 || ph <= 0) return;
    ctx.font = '12px "Microsoft YaHei", sans-serif';
    ctx.lineWidth = 1; ctx.fillStyle = '#a6b3bc';
    const spectrum = canvas.id === 'spectrum';
    for (let i = 0; i < 5; i++) {
      const y = top + ph * i / 4;
      ctx.beginPath(); ctx.strokeStyle = '#23486b77'; ctx.setLineDash([3, 4]); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
      ctx.textAlign = 'right'; ctx.fillStyle = '#a6b3bc';
      ctx.fillText(spectrum ? ['8k', '6k', '4k', '2k', '0'][i] : ['1.0', '0.5', '0', '−0.5', '−1.0'][i], left - 9, y + 3);
    }
    for (let i = 0; i < 5; i++) {
      const x = left + pw * i / 4;
      ctx.beginPath(); ctx.strokeStyle = '#23486b44'; ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
      ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
      ctx.fillText(['−4s', '−3s', '−2s', '−1s', '0s'][i], x, h - 5);
    }
    ctx.setLineDash([]);
    ctx.save(); ctx.beginPath(); ctx.rect(left, top, pw, ph); ctx.clip();
    if (spectrum) {
      const cols = 92, rows = 42, cw = pw / cols, ch = ph / rows;
      const palette = ['#101a2d', '#43202b', '#7e2e24', '#bf451b', '#f47a20', '#ffb347', '#fff0af'];
      for (let col = 0; col < cols; col++) {
        const x = col / cols;
        const activity = .42 + .36 * Math.sin(x * 13) ** 2;
        for (let row = 0; row < rows; row++) {
          const f = row / rows;
          const harmonic = Math.pow(Math.sin(f * 33 + Math.sin(x * 8) * .85), 6);
          const energy = remote ? (packet?.spectrum?.[row]?.[col] ?? 0) : (1 - f) * .38 + harmonic * activity * .65 + noise(col * 43 + row, 5) * .12 + Math.sin(phase * .3 + col * .8 + row) * .035;
          if (energy < .12 && f > .65) continue;
          ctx.fillStyle = palette[clamp(Math.floor(energy * 8), 0, 6)];
          ctx.fillRect(left + col * cw, bottom - (row + 1) * ch, Math.max(.6, cw - .8), Math.max(.6, ch - .7));
        }
      }
    } else {
      const amber = canvas.id === 'noise';
      const rgb = amber ? '244,168,87' : '54,238,193';
      const values = remote ? packet?.[canvas.id] : null;
      const amplitude = x => {
        if (!remote) return signal(x, phase, canvas.id);
        if (!values?.length) return 0;
        const progress = reduceMotion ? 1 : clamp((performance.now() - packetReceivedAt) / 180, 0, 1);
        const old = previousPacket?.[canvas.id];
        const shift = values.length * (packet?.interval_ms ?? 200) / 4000;
        const sample = (array, i) => {
          const lo = clamp(Math.floor(i), 0, array.length - 1), hi = Math.min(lo + 1, array.length - 1);
          return array[lo] + (array[hi] - array[lo]) * clamp(i - lo, 0, 1);
        };
        const index = x * (values.length - 1), oldIndex = index + shift * progress;
        const value = old && oldIndex < old.length - 1 && progress < 1
          ? sample(old, oldIndex) : sample(values, index - shift * (1 - progress));
        return clamp(value * (packet?.display_gain ?? 1), -1, 1);
      };
      const gradient = ctx.createLinearGradient(0, top, 0, bottom);
      gradient.addColorStop(0, `rgba(${rgb},.03)`); gradient.addColorStop(.5, `rgba(${rgb},.18)`); gradient.addColorStop(1, `rgba(${rgb},.02)`);
      const samples = Math.max(400, Math.ceil(pw * 2));
      ctx.beginPath();ctx.moveTo(left, top + ph / 2);
      for (let i = 0; i <= samples; i++) {
        const x = i / samples;
        ctx.lineTo(left + x * pw, top + ph / 2 - amplitude(x) * ph * .44);
      }
      ctx.lineTo(right, top + ph / 2); ctx.closePath(); ctx.fillStyle = gradient; ctx.fill();
      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const x = i / samples, y = top + ph / 2 - amplitude(x) * ph * .44;
        if (i === 0) ctx.moveTo(left, y); else ctx.lineTo(left + x * pw, y);
      }
      ctx.strokeStyle = `rgba(${rgb},.88)`; ctx.lineWidth = amber ? .95 : 1.05; ctx.stroke();
    }
    ctx.restore();
    chartState.set(canvas, phase);
  }
  const canvases = [...document.querySelectorAll('canvas')];
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let animationId;
  function refreshCharts(animate = true) {
    cancelAnimationFrame(animationId);
    if (remote) {
      const start = performance.now();
      function streamFrame(now) {
        canvases.filter(c => c.id !== 'spectrum').forEach(c => draw(c));
        if (!reduceMotion && now - start < 200) animationId = requestAnimationFrame(streamFrame);
      }
      draw($('spectrum')); animationId = requestAnimationFrame(streamFrame); return;
    }
    if (!animate || reduceMotion) { canvases.forEach(canvas => draw(canvas)); return; }
    const target = tick, start = performance.now();
    function frame(now) {
      const progress = Math.min((now - start) / 650, 1);
      canvases.forEach(canvas => draw(canvas, target - 1 + progress));
      if (progress < 1) animationId = requestAnimationFrame(frame);
    }
    animationId = requestAnimationFrame(frame);
  }
  const observer = new ResizeObserver(entries => entries.forEach(entry => draw(entry.target, chartState.get(entry.target) ?? tick)));
  canvases.forEach(canvas => observer.observe(canvas));

  function renderRecords() {
    const content = $('transcript-content');
    content.replaceChildren();
    content.setAttribute('aria-label', remote ? '语音转写记录' : '模拟语音转写记录');
    if (!records.length) {
      const empty = document.createElement('p'); empty.className = 'transcript-empty';
      empty.textContent = '暂无转写记录。启动麦克风采集并配置中文模型后，说一句话试试。';
      content.append(empty);
    }
    records.slice(-24).forEach(record => {
      const row = document.createElement('article'); row.className = 'utterance';
      // The structure is constant; transcript text is assigned separately as textContent.
      row.innerHTML = '<time class="utterance-time"></time><span class="speaker-avatar"><svg><use href="#mic"/></svg></span><div class="utterance-body"><div class="utterance-top"><span>说话人 01</span><span class="completed">已完成</span></div><p></p></div>';
      row.querySelector('time').textContent = record.time;
      row.querySelector('p').textContent = record.text;
      row.querySelector('.completed').textContent = record.status === 'refining' ? '正在复核' : record.status === 'final' ? '已复核' : '流式结果';
      row.querySelector('.completed').title = record.refinement_ms ? `本地复核 ${record.refinement_ms} ms` : '流式文字会在本地模型复核后更新';
      content.append(row);
    });
    $('word-count').textContent = `${records.reduce((n, r) => n + r.text.replace(/\s/g, '').length, 0)} 字`;
    content.scrollTo({top: content.scrollHeight, behavior: reduceMotion ? 'instant' : 'smooth'});
  }
  function addRecord() {
    records.push({time: timeOf(new Date()), text: phrases[(records.length) % phrases.length]});
    renderRecords();
  }
  function updateMetrics() {
    $('noise-value').innerHTML = `${(-42.6 + Math.sin(tick * .7) * 1.2).toFixed(1).replace('-', '−')} <small>dBFS</small>`;
    $('snr-value').innerHTML = `${(32.8 + Math.sin(tick * .6) * .7).toFixed(1)} <small>dB</small>`;
    $('latency-value').textContent = Math.round(128 + Math.sin(tick * .8) * 9);
    const accuracy = (98.6 + Math.sin(tick * .5) * .2).toFixed(1);
    $('accuracy-value').textContent = accuracy;
    $('accuracy-bar').style.width = `${accuracy}%`;
    $('updated').textContent = `更新于 ${timeOf(new Date())}`;
  }
  function toast(message) {
    clearTimeout(toastTimer); $('toast').textContent = message; $('toast').classList.add('visible');
    toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 2400);
  }
  function fullText() { return records.map(r => `[${r.time}] 说话人 01：${r.text}`).join('\n\n'); }
  $('pause-button').addEventListener('click', () => {
    if (remote) { command('/api/control', {action: paused ? 'resume' : 'pause'}); return; }
    paused = !paused; document.body.classList.toggle('paused', paused);
    $('pause-label').textContent = paused ? '继续识别' : '暂停识别';
    $('pause-icon').textContent = paused ? '▷' : 'Ⅱ';
    $('live-badge').innerHTML = `<i></i>${paused ? 'PAUSED' : 'DEMO'}`;
    $('listening-label').textContent = paused ? '识别已暂停，点击继续恢复' : '正在聆听，等待下一段语音…';
    $('pause-button').setAttribute('aria-pressed', String(paused));
  });
  $('reset-button').addEventListener('click', () => {
    if (remote) { command('/api/control', {action: 'reset'}); return; }
    tick = 0; elapsed = 0; records = [];
    $('elapsed').textContent = '00:00';
    addRecord(); updateMetrics(); refreshCharts(false); toast('模拟会话已重置');
  });
  $('export-button').addEventListener('click', () => {
    const blob = new Blob([`\uFEFF语音识别记录（${$('data-mode').textContent}）\n\n`, fullText()], {type: 'text/plain;charset=utf-8'});
    const url = URL.createObjectURL(blob); const link = document.createElement('a');
    link.href = url; link.download = `语音识别记录-${new Date().toISOString().slice(0,10)}.txt`;
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); toast('转写记录已导出');
  });
  $('copy-button').addEventListener('click', async () => {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(fullText());
      else {
        const field = document.createElement('textarea');field.value = fullText();field.style.cssText = 'position:fixed;left:-9999px';
        document.body.append(field);field.select();const copied = document.execCommand('copy');field.remove();
        if (!copied) throw new Error('Copy unavailable');
      }
      toast('全文已复制');
    } catch { toast('浏览器未允许复制，请使用导出记录'); }
  });
  function clock() {
    const now = new Date();
    $('time').textContent = timeOf(now);
    $('date').textContent = `${now.getFullYear()} / ${pad(now.getMonth()+1)} / ${pad(now.getDate())}  ${['星期日','星期一','星期二','星期三','星期四','星期五','星期六'][now.getDay()]}`;
  }
  async function command(path, body) {
    try {
      const response = await fetch(path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || '操作失败');
      return data;
    } catch (error) { toast(error.message); return null; }
  }
  function applyState(state) {
    serverState = state;
    paused = state.paused || !state.running;
    document.body.classList.toggle('paused', paused);
    $('pause-label').textContent = state.paused ? '继续识别' : '暂停识别';
    $('pause-icon').textContent = state.paused ? '▷' : 'Ⅱ';
    $('pause-button').disabled = !state.running;
    $('pause-button').setAttribute('aria-pressed', String(state.paused));
    $('connect-button').textContent = state.running ? '停止采集' : '启动采集';
    if (state.running) $('source-select').value = state.source;
    $('source-select').disabled = state.running;
    $('device-select').disabled = state.running;
    $('device-select').hidden = $('source-select').value !== 'microphone';
    $('live-badge').innerHTML = `<i></i>${!state.running ? 'STANDBY' : state.paused ? 'PAUSED' : state.source === 'demo' ? 'DEMO' : 'LIVE'}`;
    $('data-mode').textContent = state.source === 'demo' ? '模拟数据演示' : '真实硬件数据';
    $('engine-status').textContent = state.error || `${state.engine} · ${state.refinement || ''}`;
    $('engine-status').classList.toggle('error-state', Boolean(state.error));
    $('listening-label').textContent = state.error || (!state.running ? '选择音频源，启动采集' : state.paused ? '采集已暂停' : state.source === 'pcm' && !state.receiving ? '等待设备推送 PCM 音频…' : state.partial || '正在接收音频，等待下一段语音…');
    $('elapsed').textContent = `${pad(Math.floor(state.elapsed/60))}:${pad(Math.floor(state.elapsed)%60)}`;
    if (state.records_revision !== revision) {
      revision = state.records_revision; records = state.records; renderRecords();
    }
    if (state.chart && (!packet || state.chart.sequence !== packet.sequence)) {
      previousPacket = packet; packet = state.chart; packetReceivedAt = performance.now(); refreshCharts(false);
    } else if (!state.chart && packet) { packet = null; refreshCharts(false); }
    const m = state.metrics;
    const draft = $('transcript-draft');
    draft.textContent = state.partial || (state.running && !state.paused ? '请开始说话，识别内容将在这里实时出现…' : '启动采集，开始实时转写');
    draft.classList.toggle('has-speech', Boolean(state.partial));
    $('waveform-gain').textContent = `两图统一显示增益 ×${packet?.display_gain ?? 1} · 幅值轴为显示值`;
    const input = state.input;
    $('source-info').textContent = input ? `${(input.sample_rate / 1000).toFixed(1)} → 16 kHz · MONO` : '16 kHz · MONO';
    $('source-info').title = input?.name || '音频处理采样率：16 kHz，单声道';
    $('recognition-status').textContent = state.source === 'demo' ? '模拟转写' : state.recognition_ready ? '离线转写已就绪' : '中文模型未就绪';
    $('recognition-status').classList.toggle('error-state', state.source !== 'demo' && !state.recognition_ready);
    if (state.running && !state.paused && !state.error && state.source !== 'demo' && !state.recognition_ready) {
      $('listening-label').textContent = '正在分析音频 · 请配置 Vosk 中文模型以启用转写';
    }
    $('noise-value').innerHTML = `${m.noise_db == null ? '—' : m.noise_db.toFixed(1)} <small>dBFS</small>`;
    $('snr-value').innerHTML = `${m.snr_db == null ? '—' : m.snr_db.toFixed(1)} <small>dB</small>`;
    $('latency-value').textContent = m.latency_ms == null ? '—' : m.latency_ms.toFixed(0);
    const latestRefined = [...records].reverse().find(r => r.refinement_ms);
    $('latency-note').textContent = state.source === 'demo' ? '模拟处理耗时' : latestRefined ? `最近复核 ${(latestRefined.refinement_ms / 1000).toFixed(1)} s · 初稿实时` : '单块处理 · 不含分句等待';
    $('language-value').textContent = m.language || '待识别';
    $('language-note').textContent = state.source === 'demo' ? '模拟数据' : '模型配置语种';
    $('accuracy-value').textContent = m.accuracy == null ? '—' : m.accuracy.toFixed(1);
    $('accuracy-bar').style.width = `${m.accuracy ?? 0}%`;
    $('accuracy-note').textContent = state.source === 'demo' ? '模拟数据' : m.confidence == null ? '待标注评测' : `初稿置信度 ${(m.confidence * 100).toFixed(1)}%`;
    $('accuracy-note').title = '真实准确率需要人工参考文本进行 CER/WER 评测；词置信度不等于准确率。';
    $('updated').textContent = packet ? `更新于 ${packet.time}` : '等待音频数据';
  }
  function connect() {
    clearTimeout(reconnectTimer);
    socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/dashboard`);
    socket.onopen = () => {
      revision = -1; packet = null;
      refreshCharts(false);
      $('connection-status').textContent = '数据链路已连接';
    };
    socket.onmessage = event => {
      try { applyState(JSON.parse(event.data)); } catch { toast('收到无法解析的设备数据'); }
    };
    socket.onclose = () => {
      $('connection-status').textContent = '连接断开 · 正在重连';
      $('connection-status').classList.add('error-state');
      $('pause-button').disabled = true;
      $('connect-button').disabled = true;
      $('listening-label').textContent = '数据链路断开，当前为最后一次接收的数据';
      reconnectTimer = setTimeout(connect, 2500);
    };
    socket.addEventListener('open', () => {
      $('connection-status').classList.remove('error-state');
      $('connect-button').disabled = false;
    });
  }
  async function loadDevices() {
    if (!served) { toast('硬件接入需通过 Python 服务打开页面，请运行 start.ps1'); return; }
    try {
      const response = await fetch('/api/devices'); const data = await response.json();
      if (!response.ok) throw new Error(data.detail || '读取设备失败');
      $('device-select').replaceChildren(new Option('系统默认设备', ''));
      data.devices.forEach(d => $('device-select').add(new Option(`${d.name} · #${d.id}`, d.id)));
      toast(data.devices.length ? `已发现 ${data.devices.length} 个输入设备` : '未发现输入设备');
    } catch (error) { toast(error.message); }
  }
  $('devices-button').addEventListener('click', loadDevices);
  $('source-select').addEventListener('change', () => {
    $('device-select').hidden = $('source-select').value !== 'microphone';
    if ($('source-select').value === 'microphone') loadDevices();
  });
  $('connect-button').addEventListener('click', async () => {
    if (!served) { toast('请运行 start.ps1，使用 Python 服务连接真实硬件'); return; }
    const source = $('source-select').value;
    const device = $('device-select').value;
    $('connect-button').disabled = true;
    try {
      if (serverState?.running) await command('/api/stop', {});
      else await command('/api/start', {source, device: device === '' ? null : Number(device)});
    } finally { $('connect-button').disabled = false; }
  });
  clock();
  if (staticSite) {
    remote = true; paused = true;
    document.body.classList.add('paused');
    ['connect-button', 'pause-button', 'reset-button', 'devices-button', 'source-select', 'device-select'].forEach(id => { $(id).disabled = true; });
    $('connection-status').textContent = '独立网站 · 采集设备未连接';
    $('live-badge').innerHTML = '<i></i>OFFLINE';
    $('data-mode').textContent = '云端静态页面 · 无实时音频';
    $('recognition-status').textContent = '设备离线';
    $('transcript-draft').textContent = '网站正常运行，等待采集设备连接';
    $('listening-label').textContent = '当前仅托管界面，尚未配置云端数据同步';
    $('engine-status').textContent = 'GitHub Pages · Python 识别服务未连接';
    $('language-value').textContent = '—';
    $('language-note').textContent = '等待设备';
    $('noise-value').innerHTML = '— <small>dBFS</small>';
    $('snr-value').innerHTML = '— <small>dB</small>';
    $('latency-value').textContent = '—';
    $('latency-note').textContent = '无实时数据';
    $('accuracy-value').textContent = '—';
    $('accuracy-note').textContent = '待标注评测';
    $('accuracy-bar').style.width = '0%';
    $('updated').textContent = '等待云端数据源';
    renderRecords();
    $('transcript-content').firstElementChild.textContent = '没有公开发布的历史转写。跨设备查看历史记录需要接入云数据库。';
    refreshCharts(false);
  }
  else if (served) {
    $('source-select').value = 'microphone'; $('device-select').hidden = false;
    $('pause-button').disabled = true; $('connect-button').disabled = true;
    $('connection-status').textContent = '正在连接音频服务…';
    connect(); loadDevices();
  }
  else {
    $('connect-button').textContent = '硬件接入说明';
    $('recognition-status').textContent = '模拟转写';
    records = phrases.slice(0, 3).map((text, i) => ({time: timeOf(new Date(Date.now() - (2 - i) * 8000)), text}));
    renderRecords(); updateMetrics(); refreshCharts(false);
  }
  setInterval(() => { clock(); if (!remote && !paused) {elapsed++; $('elapsed').textContent = `${pad(Math.floor(elapsed/60))}:${pad(elapsed%60)}`;} }, 1000);
  setInterval(() => {
    if (remote || paused) return;
    tick++; refreshCharts(); updateMetrics();
    if (tick % 3 === 0) addRecord();
  }, 4000);
})();
