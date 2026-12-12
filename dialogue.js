(() => {
  'use strict';
  const panel = document.createElement('section');
  panel.className = 'panel dialogue-panel';
  panel.innerHTML = `<div class="panel-heading"><div class="panel-title"><h2>天曈智行 · 实时语音对话</h2></div><span id="dialogue-state" role="status">未连接中继</span></div>
    <div class="dialogue-controls"><label>中继地址 <input id="relay-url" type="url" placeholder="wss://你的服务/voice/relay" autocomplete="off"></label><button id="dialogue-start" class="button primary">开始语音对话</button><button id="dialogue-stop" class="button" disabled>结束对话</button></div>
    <p class="dialogue-notice">开始后，将使用当前手机或电脑的麦克风，并把音频发送到你填写的中继。中继可能调用有费用或额度限制的服务；网页不会自动开通或充值。建议佩戴耳机。</p>
    <div class="dialogue-results" aria-live="polite"><p><b>你说：</b><span id="dialogue-input">等待语音</span></p><p><b>助手：</b><span id="dialogue-output">等待回答</span></p></div>`;
  document.querySelector('.main-grid').before(panel);
  const $ = id => document.getElementById(id);
  let socket, stream, context, source, worklet, muted, timer, active = false, ready = false;
  let playbackTime = 0, responseText = '', pendingByte = null;
  const playback = new Set();
  function status(message) { $('dialogue-state').textContent = message; }
  async function stop(message = '对话已结束') {
    active = ready = false; clearTimeout(timer);
    const ws = socket; socket = null;
    if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({type:'session.close'})); ws.close(); }
    else if (ws) ws.close();
    stream?.getTracks().forEach(track => track.stop()); stream = null;
    worklet?.disconnect(); source?.disconnect(); muted?.disconnect();
    for (const node of playback) { try { node.stop(); } catch {} }
    playback.clear(); pendingByte = null;
    if (context && context.state !== 'closed') await context.close();
    context = null;
    $('dialogue-start').disabled = false; $('dialogue-stop').disabled = true;
    status(message);
  }
  function play(delta) {
    if (!context || !delta) return;
    const binary = atob(delta);
    if (binary.length > 1048576) throw new Error('音频回复过大');
    const bytes = [];
    if (pendingByte !== null) bytes.push(pendingByte);
    for (let i = 0; i < binary.length; i++) bytes.push(binary.charCodeAt(i));
    pendingByte = bytes.length % 2 ? bytes.pop() : null;
    if (!bytes.length) return;
    if (playbackTime - context.currentTime > 20) throw new Error('回复音频积压，请重新开始对话');
    const buffer = context.createBuffer(1, bytes.length / 2, 24000);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      let n = bytes[i * 2] | bytes[i * 2 + 1] << 8;
      if (n >= 32768) n -= 65536;
      data[i] = n / 32768;
    }
    const node = context.createBufferSource(); node.buffer = buffer;
    node.connect(context.destination); playback.add(node);
    node.onended = () => playback.delete(node);
    playbackTime = Math.max(playbackTime, context.currentTime + .03);
    node.start(playbackTime); playbackTime += buffer.duration;
  }
  async function start() {
    if (active) return;
    let url;
    try {
      url = new URL($('relay-url').value.trim());
      if (url.username || url.password || url.search || url.hash) throw new Error('请填写不含密钥、用户名或参数的中继地址');
      const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
      if (url.protocol !== 'wss:' && !(local && location.protocol !== 'https:' && url.protocol === 'ws:')) throw new Error('公网中继必须使用 wss://');
      if (!isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) throw new Error('请在支持麦克风的 HTTPS 浏览器中打开');
    } catch (error) { status(error.message); return; }
    active = true; $('dialogue-start').disabled = true; $('dialogue-stop').disabled = false;
    try {
      context = new AudioContext({sampleRate:16000}); await context.resume();
      stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
      if (!active) { stream.getTracks().forEach(t => t.stop()); stream = null; return; }
      await context.audioWorklet.addModule(new URL('voice-capture.js', document.baseURI));
      if (!active) return;
      source = context.createMediaStreamSource(stream);
      worklet = new AudioWorkletNode(context, 'voice-capture');
      muted = context.createGain(); muted.gain.value = 0;
      source.connect(worklet); worklet.connect(muted); muted.connect(context.destination);
      const ws = socket = new WebSocket(url.href);
      worklet.port.onmessage = event => {
        if (!active || !ready || ws.readyState !== WebSocket.OPEN) return;
        if (ws.bufferedAmount > 64000) { void stop('网络上传积压，已停止麦克风'); return; }
        ws.send(event.data);
      };
      timer = setTimeout(() => void stop('中继初始化超时，请检查地址和服务状态'), 15000);
      status('正在连接中继…');
      ws.onopen = () => {
        if (!active || socket !== ws) return;
        ws.send(JSON.stringify({type:'session.create',session:{model:'1.2.6.1',instructions:'你是天曈智行助手。用一句简短中文回答。',audio:{input:{format:{type:'pcm',rate:16000}},output:{format:{type:'pcm_s16le',rate:24000},voice:'zh_female_xiaohe_jupiter_bigtts',speed:25}}}}));
      };
      ws.onmessage = event => {
        if (!active || socket !== ws) return;
        try {
          const data = JSON.parse(event.data);
          switch (data.type) {
            case 'session.created': clearTimeout(timer); ready = true; status('已连接 · 正在聆听'); break;
            case 'conversation.item.input_audio_transcription.completed':
              $('dialogue-input').textContent = data.text || ''; responseText = ''; $('dialogue-output').textContent = '正在生成回答…'; status('已转写 · 等待回复'); break;
            case 'response.output_text.delta': responseText += data.delta || ''; $('dialogue-output').textContent = responseText; break;
            case 'response.output_text.done': responseText = data.text || responseText; $('dialogue-output').textContent = responseText; break;
            case 'response.output_audio.delta': play(data.delta); status('正在接收语音回复'); break;
            case 'response.done': pendingByte = null; status('本轮回复已接收 · 可以继续说话'); break;
            case 'error': void stop(`中继错误：${data.code || 'upstream_error'}`); break;
          }
        } catch (error) { void stop(`中继数据异常：${error.message}`); }
      };
      ws.onerror = () => { if (socket === ws) void stop('中继连接失败，请检查网络、地址及服务端访问权限'); };
      ws.onclose = () => { if (socket === ws) void stop('中继连接已断开，麦克风已关闭'); };
    } catch (error) { await stop(`无法开始对话：${error.message}`); }
  }
  $('dialogue-start').addEventListener('click', start);
  $('dialogue-stop').addEventListener('click', () => void stop());
  window.addEventListener('pagehide', () => { active = ready = false; stream?.getTracks().forEach(t => t.stop()); socket?.close(); });
})();
