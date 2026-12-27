/* 桌宠节拍引擎（pet-beat）——「听拍跳舞」的耳朵
 *
 * 架构（2026-12-27 用户令「播放音乐还能跳舞」+「根据电脑所有音频内容来进行动作」）：
 *   ① 声源  : 系统音频回环（Electron getDisplayMedia + audio:'loopback'，Windows=WASAPI
 *             回环免驱动，Linux=Pulse/PipeWire）= 电脑上正在播的一切（QQ音乐/网易云/
 *             视频/游戏 BGM）。拿不到回环（普通浏览器/无音频设备）= 静默降级，不报错。
 *   ② 节拍  : 低频段（43Hz-1kHz，鼓组基频区）频谱通量 onset 检测 + 自适应阈值
 *             （均值+1.4σ）+ 不应期 230ms（上限 ~260BPM）→ 拍点序列中位数 BPM，
 *             折叠到 70-180 主区间（半拍/倍拍自愈）。
 *   ③ 输出  : onBeat({bpm, energy, beat}) 每拍回调（pet3d 舞蹈层 / 2D CSS 舞蹈同源
 *             消费）；静默 3s（无拍点且音量低）→ onSilence() 一次（回静息，不清拍数）。
 *
 * 铁律：纯本地分析——音频不出电脑（用户红线：文件不传云端）。
 * 回环流只分析不放音（不接 destination：系统本来就在响，接了=回授自啸）。
 */
(function () {
  'use strict';
  const DBG = (...a) => { try { console.debug('[pet-beat]', ...a); } catch { /* noop */ } };

  let ctx = null;
  let analyser = null;
  let raf = 0;
  let running = false;
  let source = 'none'; // loopback | node | none
  let lastOnset = 0;
  let lastLoud = 0;
  let silenced = true;
  const onsets = [];
  const BINS = 24; // 低频段 bin 数（1024 FFT @44.1k ≈ 43Hz/bin → 43-1030Hz）

  const api = {
    onBeat: null,
    onSilence: null,
    bpm: 0,
    beats: 0,
    energy: 0,
    get source() { return source; },
    get running() { return running; },
    get ctx() { return ctx; },
  };

  // 系统音频回环（必须经 Electron 主进程 setDisplayMediaRequestHandler 回 audio:'loopback'）。
  // video 形式必填（回环 API 约束），拿到流即弃视频轨，只留音频。
  async function startSystemAudio() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) return null;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { width: 1, height: 1, frameRate: 1 },
        audio: true,
      });
      for (const t of stream.getVideoTracks()) { t.stop(); stream.removeTrack(t); }
      return stream.getAudioTracks().length ? stream : null;
    } catch (e) {
      DBG('loopback unavailable:', e && e.name);
      return null;
    }
  }

  function attachNode(node, opts) {
    if (!ctx) return false;
    if (analyser) { try { analyser.disconnect(); } catch { /* noop */ } }
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.25;
    node.connect(analyser); // 只分析不放音（回环语义：不制造二次出声）
    source = (opts && opts.source) || 'node';
    return true;
  }

  const bins = new Uint8Array(512);
  const prev = new Float32Array(BINS);
  const fluxHist = [];

  function frame() {
    raf = requestAnimationFrame(frame);
    if (!analyser) return;
    analyser.getByteFrequencyData(bins);
    let e = 0;
    let flux = 0;
    for (let i = 0; i < BINS; i += 1) {
      const v = bins[i + 1] / 255;
      e += v;
      const d = v - prev[i];
      if (d > 0) flux += d;
      prev[i] = v;
    }
    const energy = Math.min(1, (e / BINS) * 1.6);
    api.energy = energy;
    fluxHist.push(flux);
    if (fluxHist.length > 43) fluxHist.shift();
    let mean = 0;
    for (const f of fluxHist) mean += f;
    mean /= fluxHist.length || 1;
    let sd = 0;
    for (const f of fluxHist) sd += (f - mean) * (f - mean);
    sd = Math.sqrt(sd / (fluxHist.length || 1));

    const now = performance.now();
    if (flux > mean + 1.4 * sd && flux > 0.9 && now - lastOnset > 230) {
      lastOnset = now;
      lastLoud = now;
      silenced = false;
      onsets.push(now);
      if (onsets.length > 9) onsets.shift();
      if (onsets.length >= 4) {
        const iv = [];
        for (let i = 1; i < onsets.length; i += 1) iv.push(onsets[i] - onsets[i - 1]);
        iv.sort((a, b) => a - b);
        const med = iv[iv.length >> 1];
        if (med > 250 && med < 1200) {
          let b = 60000 / med;
          while (b < 70) b *= 2;
          while (b > 180) b /= 2;
          api.bpm = api.bpm ? Math.round(api.bpm * 0.7 + b * 0.3) : Math.round(b);
        }
      }
      api.beats += 1;
      if (api.onBeat) api.onBeat({ bpm: api.bpm, energy, beat: api.beats, t: now });
    }
    // 静默判定：3s 无拍点且音量低 → 停舞（只报一次；拍数/BPM 保留，音乐回来继续）
    if (!silenced && now - lastLoud > 3000 && energy < 0.06) {
      silenced = true;
      if (api.onSilence) api.onSilence();
    }
    if (energy >= 0.06) lastLoud = now;
  }

  async function start() {
    if (running) return api;
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    running = true;
    lastLoud = performance.now();
    raf = requestAnimationFrame(frame);
    const stream = await startSystemAudio();
    if (stream) {
      attachNode(ctx.createMediaStreamSource(stream), { source: 'loopback' });
      DBG('loopback capture on');
    } else {
      source = 'none';
      DBG('no loopback — beat source idle (in-page nodes still accepted)');
    }
    return api;
  }

  function stop() {
    running = false;
    cancelAnimationFrame(raf);
    if (analyser) { try { analyser.disconnect(); } catch { /* noop */ } analyser = null; }
    source = 'none';
  }

  api.start = start;
  api.stop = stop;
  api.attachNode = attachNode;
  window.PetBeat = api;
})();
