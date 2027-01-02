// pet-life.js — 桌宠动作/表情/说话引擎（数字人化 2026-12-26 用户令：
// 「光显示不会运动、不会跳舞、不会说话」「你跟它说干什么，它就干什么」）。
// 单一真源：pet-lite.html（轻量层）与 pet-client（应用面板）共用同一引擎。
// 标准 DOM/WAAPI/WebAudio 零依赖；TTS 走 pet:synthesize 桥（本地开源 kokoro），
// 桥不可用回落 speechSynthesis（有声优先，不装哑巴）。形象 markup 由 PetSprite
// 自发布注入（.om-pet-svg/.om-pet-mouth/.om-pet-eyes 钩子），引擎只驱动不动皮肤。
(function () {
  'use strict';

  const svgOf = (root) => root && root.querySelector('.om-pet-svg');
  const mouthOf = (root) => root && root.querySelector('.om-pet-mouth');
  const eyesOf = (root) => root && root.querySelector('.om-pet-eyes');

  let stage = null, root = null, busy = false, audCtx = null, speaking = false;
  let idleAnims = [], timers = [];

  const rnd = (a, b) => a + Math.random() * (b - a);
  const clearTimers = () => { timers.forEach((t) => clearTimeout(t)); timers = []; };
  const later = (fn, ms) => { const t = setTimeout(fn, ms); timers.push(t); return t; };

  // ── 变换驱动（WAAPI fill:forwards，下一动作前 cancel 掉旧的）──
  function move(el, frames, opts) {
    if (!el || typeof el.animate !== 'function') return null;
    const a = el.animate(frames, Object.assign({ fill: 'forwards' }, opts));
    return a;
  }
  function cancelAll(list) {
    list.forEach((a) => { try { a.cancel(); } catch { /* 已结束 */ } });
    return [];
  }

  // ── 嘴型/表情 ──
  // ── 情绪→口型/眨眼（2027-01-02 播放层消费）：开心口型+10%、思考眨眼-20%（间隔×1.2）；
  // 幅度限幅（口型增益 0.85-1.15 且开口钳 0..1，眨眼倍率 0.8-1.3）。
  let moodState = '';
  const MOOD_MOUTH = { happy: 1.10, playful: 1.08, teasing: 1.05, angry: 1.06, sad: 0.92, thinking: 0.95, serious: 1.0 };
  const MOOD_BLINK = { thinking: 1.20, sad: 1.15, serious: 1.10, happy: 0.95, playful: 0.92, angry: 0.92, teasing: 0.96 };
  const moodMouthGain = () => Math.min(1.15, Math.max(0.85, MOOD_MOUTH[moodState] || 1));
  const moodBlinkScale = () => Math.min(1.3, Math.max(0.8, MOOD_BLINK[moodState] || 1));
  function setMood(m) {
    const name = typeof m === 'string' ? m : (m && m.mood) || '';
    moodState = MOOD_MOUTH[name] ? String(name) : '';
  }
  function driveMouth(openness, wide) {
    const o = Math.max(0, Math.min(1, (openness || 0) * moodMouthGain()));
    // 3D 口型同步（2026-12-28 用户令「加嘴才能驱动口型」）：同一语音幅度喂 VRM morph/
    // 生成款口型骨架（setMouth 内部按 state.speak 分发）。
    if (window.Pet3D && window.Pet3D.setMouth) {
      try { window.Pet3D.setMouth({ A: o, O: o * 0.55, I: o * 0.3 }); } catch (e) { /* 引擎未就绪 */ }
    }
    const m = mouthOf(root);
    if (!m) return;
    const w = wide == null ? o * 0.18 : wide;
    m.style.transform = `scaleY(${1 + o * 1.15}) scaleX(${1 + w})`;
  }
  function squint(on) {
    const e = eyesOf(root);
    if (!e) return;
    e.style.transform = on ? 'scaleY(0.62) translateY(2px)' : '';
    e.style.transformOrigin = '50% 60%';
  }

  // ── 动作库（数字人级：预备-动作-跟随-回弹，Q 弹曲线）──
  const ACTS = {
    happy: { dur: 820, kf: [
      { transform: 'translateY(0) scale(1,1)', offset: 0 },
      { transform: 'translateY(-7px) scale(0.97,1.05)', offset: 0.3, easing: 'cubic-bezier(.2,.9,.3,1.4)' },
      { transform: 'translateY(0) scale(1.04,0.96)', offset: 0.55 },
      { transform: 'translateY(-3px) scale(0.99,1.02)', offset: 0.78 },
      { transform: 'translateY(0) scale(1,1)', offset: 1 },
    ], say: '耶！' },
    dance: { dur: 2300, kf: [
      { transform: 'translateY(0) rotate(0deg) scale(1)', offset: 0 },
      { transform: 'translateY(-8px) rotate(-11deg) scale(1.04)', offset: 0.12, easing: 'cubic-bezier(.3,1.4,.4,1)' },
      { transform: 'translateY(0) rotate(10deg) scale(0.98,1.03)', offset: 0.24 },
      { transform: 'translateY(-9px) rotate(-9deg) scale(1.03)', offset: 0.36 },
      { transform: 'translateY(0) rotate(9deg) scale(0.98,1.03)', offset: 0.48 },
      { transform: 'translateY(-16px) rotate(360deg) scale(1.06)', offset: 0.66, easing: 'cubic-bezier(.3,1.2,.4,1)' },
      { transform: 'translateY(0) rotate(360deg) scale(1.02,0.97)', offset: 0.8 },
      { transform: 'translateY(-5px) rotate(362deg) scale(1)', offset: 0.92 },
      { transform: 'translateY(0) rotate(360deg) scale(1)', offset: 1 },
    ], say: '看我跳一支！' },
    jump: { dur: 780, kf: [
      { transform: 'translateY(0) scale(1,1)', offset: 0 },
      { transform: 'translateY(2px) scale(1.1,0.86)', offset: 0.18, easing: 'cubic-bezier(.3,.8,.4,1)' },
      { transform: 'translateY(-38px) scale(0.92,1.12)', offset: 0.48, easing: 'cubic-bezier(.2,.7,.3,1)' },
      { transform: 'translateY(0) scale(1.12,0.88)', offset: 0.72 },
      { transform: 'translateY(-5px) scale(0.98,1.03)', offset: 0.88 },
      { transform: 'translateY(0) scale(1,1)', offset: 1 },
    ], say: '跳！' },
    spin: { dur: 1000, kf: [
      { transform: 'rotate(0deg) scale(1)', offset: 0 },
      { transform: 'rotate(0deg) scale(0.9,1.08)', offset: 0.16, easing: 'cubic-bezier(.3,.9,.4,1.3)' },
      { transform: 'rotate(360deg) scale(1.1)', offset: 0.66, easing: 'cubic-bezier(.25,.8,.35,1)' },
      { transform: 'rotate(360deg) scale(0.97,1.03)', offset: 0.84 },
      { transform: 'rotate(360deg) scale(1)', offset: 1 },
    ], say: '转个圈～' },
    wave: { dur: 1350, kf: [
      { transform: 'rotate(0deg) translateY(0)', offset: 0 },
      { transform: 'rotate(-15deg) translateY(-3px)', offset: 0.16, easing: 'cubic-bezier(.3,1.3,.4,1)' },
      { transform: 'rotate(13deg) translateY(-2px)', offset: 0.34 },
      { transform: 'rotate(-13deg) translateY(-3px)', offset: 0.52 },
      { transform: 'rotate(12deg) translateY(-1px)', offset: 0.7 },
      { transform: 'rotate(-5deg) translateY(0)', offset: 0.86 },
      { transform: 'rotate(0deg) translateY(0)', offset: 1 },
    ], say: '你好呀！' },
    walk: { dur: 1500, kf: [
      { transform: 'translateX(0) translateY(0) rotate(0deg)', offset: 0 },
      { transform: 'translateX(18px) translateY(-4px) rotate(4deg)', offset: 0.18, easing: 'cubic-bezier(.4,1.2,.5,1)' },
      { transform: 'translateX(30px) translateY(0) rotate(-3deg)', offset: 0.34 },
      { transform: 'translateX(12px) translateY(-4px) rotate(3deg)', offset: 0.52 },
      { transform: 'translateX(-14px) translateY(0) rotate(-4deg)', offset: 0.7 },
      { transform: 'translateX(-4px) translateY(-3px) rotate(2deg)', offset: 0.86 },
      { transform: 'translateX(0) translateY(0) rotate(0deg)', offset: 1 },
    ], say: '走两步～' },
    nod: { dur: 900, kf: [
      { transform: 'translateY(0) scaleY(1)', offset: 0 },
      { transform: 'translateY(4px) scaleY(0.96)', offset: 0.25 },
      { transform: 'translateY(0) scaleY(1.01)', offset: 0.45 },
      { transform: 'translateY(4px) scaleY(0.97)', offset: 0.68 },
      { transform: 'translateY(0) scaleY(1)', offset: 1 },
    ], say: '嗯嗯！' },
    shake: { dur: 1000, kf: [
      { transform: 'rotate(0deg)', offset: 0 },
      { transform: 'rotate(-13deg)', offset: 0.18 },
      { transform: 'rotate(12deg)', offset: 0.38 },
      { transform: 'rotate(-10deg)', offset: 0.58 },
      { transform: 'rotate(6deg)', offset: 0.78 },
      { transform: 'rotate(0deg)', offset: 1 },
    ], say: '不要嘛～' },
    think: { dur: 1600, kf: [
      { transform: 'rotate(0deg) translateY(0)', offset: 0 },
      { transform: 'rotate(-4deg) translateY(-2px)', offset: 0.2 },
      { transform: 'rotate(-3deg) translateY(-1px)', offset: 0.62 },
      { transform: 'rotate(0deg) translateY(0)', offset: 1 },
    ], say: '嗯…让我想想' },
    giggle: { dur: 1100, kf: [
      { transform: 'translateY(0) rotate(0deg)', offset: 0 },
      { transform: 'translateY(-5px) rotate(-3deg)', offset: 0.16 },
      { transform: 'translateY(0) rotate(2deg)', offset: 0.32 },
      { transform: 'translateY(-4px) rotate(-2deg)', offset: 0.48 },
      { transform: 'translateY(0) rotate(1deg)', offset: 0.64 },
      { transform: 'translateY(-2px) rotate(-1deg)', offset: 0.8 },
      { transform: 'translateY(0) rotate(0deg)', offset: 1 },
    ], say: '嘿嘿～' },
  };

  let actAnims = [];
  let actToken = null; // act 状态所有权（P1-8）：被取消的 act 只结算自己的 Promise

  function act(name, opts) {
    const svg = svgOf(root);
    if (!svg) return Promise.resolve(false);
    const def = ACTS[name];
    if (!def) return Promise.resolve(false);
    opts = opts || {};
    busy = true;
    actAnims = cancelAll(actAnims);
    if (name === 'wave') squint(true);
    return new Promise((resolve) => {
      const my = {};
      actToken = my;
      const a = move(svg, def.kf, { duration: def.dur, easing: 'linear' });
      if (!a) { if (actToken === my) { busy = false; actToken = null; } resolve(false); return; }
      actAnims.push(a);
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        if (actToken === my) { squint(false); busy = false; actToken = null; }
        resolve(ok);
      };
      a.onfinish = () => finish(true);
      // 取消也结算（2027-01-01 审查 P1-8 根修）：cancel 后 Promise 永挂=busy 卡 true=
      // 眨眼/微动永久冻结。cancel 时 resolve(false)；被新动作接管的不抢状态权。
      a.oncancel = () => finish(false);
      if (opts.say !== false && def.say) later(() => speak(def.say, { state: 'working' }), Math.round(def.dur * 0.3));
    });
  }

  function sleep() {
    const svg = svgOf(root);
    if (!svg) return;
    busy = true;
    actAnims = cancelAll(actAnims);
    actToken = null; // P1-8：入睡接管状态权——被取消 act 的 oncancel 不许再动 busy
    squint(true);
    driveMouth(0.12);
    // 慢呼吸=睡着了（替代快节奏 idle）
    actAnims.push(move(svg, [
      { transform: 'translateY(0) scale(1,1)' },
      { transform: 'translateY(2px) scale(1.01,0.985)' },
      { transform: 'translateY(0) scale(1,1)' },
    ], { duration: 3600, iterations: Infinity, easing: 'ease-in-out' }));
  }
  function wake() {
    actAnims = cancelAll(actAnims);
    squint(false);
    driveMouth(0);
    busy = false;
    act('happy', { say: false });
    speak('醒啦！', { state: 'done' });
  }

  // ── 说话（数字人嘴型）：TTS 合成→包络驱动嘴；speechSynthesis 兜底 ──
  // 打断控制（2026-12-27 架构清单）：新台词进来立刻掐掉上一句+清队列，不叠音
  let currentAudio = null;
  let activeAbort = null;   // 2027-01-01 审查 P0：打断须取消合成流（否则服务端继续烧 CPU、
  let activeReader = null;  // reader.read() 卡住则 speakBusy 永不归还=整只桌宠哑掉）
  function stopSpeech() {
    speechNextTime = 0; // 打断=时间轴清零（下一条重新起头）
    setMood(null);      // 打断=情绪复位（口型/眨眼回默认）
    speakQueue.length = 0; // 显式打断=队列一并清（2026-12-28）
    // 朗读按钮等外部播放器可经 window.__petStopSpeech 互斥（2026-12-27）
    try { if (currentAudio && currentAudio.src) currentAudio.src.stop(); } catch { /* 已停 */ }
    currentAudio = null;
    try { if (activeReader) activeReader.cancel(); } catch { /* noop */ }
    activeReader = null;
    try { if (activeAbort) activeAbort.abort(); } catch { /* noop */ }
    activeAbort = null;
    try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch { /* noop */ }
  }
  function playAudioDataUrl(dataUrl) {
    // 不再内部 stopSpeech：下一条台词的合成与上一条的播放重叠（预取），内部停=掐死上一条；
    // 显式打断仍走 PetLife.stopSpeech（清队列+重置时间轴）。
    return new Promise((resolve) => {
      try {
        audCtx = audCtx || new (window.AudioContext || window.webkitAudioContext)();
        const ctx = audCtx;
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        fetch(dataUrl).then((r) => r.arrayBuffer()).then((ab) => ctx.decodeAudioData(ab)).then((buf) => {
          const src = ctx.createBufferSource();
          src.buffer = buf;
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          src.connect(analyser);
          analyser.connect(ctx.destination);
          const data = new Uint8Array(analyser.frequencyBinCount);
          speaking = true;
          let running = true;
          const tick = () => {
            // 口型 tick 绑定所有权（2027-01-01 审查 P1-7）：只有仍占着话筒的声源能写
            // 口型——多段并存时僵尸 RAF 循环会累积、双 RMS 抢写口型。交接即退场。
            if (!running || !currentAudio || currentAudio.src !== src) { running = false; return; }
            analyser.getByteTimeDomainData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i += 1) { const v = (data[i] - 128) / 128; sum += v * v; }
            const rms = Math.sqrt(sum / data.length);
            driveMouth(Math.min(1, rms * 4.6));
            if (window.Pet3D && window.Pet3D.tapBeat) window.Pet3D.tapBeat(rms); // 伴乐跳舞：拍点锁相
            requestAnimationFrame(tick);
          };
          currentAudio = { src };
          src.onended = () => {
            running = false; speaking = false; driveMouth(0);
            if (currentAudio && currentAudio.src === src) currentAudio = null;
            resolve(buf.duration * 1000);
          };
          src.start();
          tick();
        }).catch(() => { speaking = false; driveMouth(0); resolve(0); });
      } catch { speaking = false; resolve(0); }
    });
  }

  // 流式播放（2026-12-27 用户令「说话延迟彻底解决」）：/api/pet-tts 分句流水边合成边
  // 回传，<audio> 渐进播放——首音=首句合成（约 0.2-0.5s）而非整段；Analyser 包络驱动
  // 嘴型与整段版同款。失败=0 让调用方逐级兜底（dataUrl→远端→系统声），不装哑巴。
  let speechNextTime = 0; // 跨台词连续时间轴（2026-12-29「一会儿快一会儿慢」根修）
  window.__petAudioStat = { underruns: 0, chunks: 0, segs: 0 };
  function playStreamUrl(url, opts) {
    // 播放层韵律（2027-01-02 播放层消费）：气口乘 pause_scale（0.8-1.3 限幅）、句尾拖音
    //（tail=trailing）拉长尾帧静音；pause_scale 取合并参数显式值（prosody.pause_scale），
    // 无显式值按情绪名映射镜像 moods.yaml（thinking/sad 慢=气口长，happy/angry 快=气口短）。
    const playOpts = opts || {};
    const flatProsody = (playOpts.prosody && typeof playOpts.prosody === 'object') ? playOpts.prosody : {};
    const evList = Array.isArray(playOpts.prosodyEv) ? playOpts.prosodyEv : [];
    const lastEv = evList.length ? evList[evList.length - 1] : null;
    const tailKind = String(flatProsody.tail || (lastEv && lastEv.tail) || 'flat');
    const MOOD_PAUSE = { happy: 0.92, playful: 0.90, serious: 1.10, thinking: 1.20, teasing: 1.05, sad: 1.25, angry: 0.85 };
    const moodName = typeof playOpts.mood === 'string' ? playOpts.mood : (playOpts.mood && playOpts.mood.mood) || '';
    const explicitPause = Number(flatProsody.pause_scale);
    const pauseScale = Math.min(1.3, Math.max(0.8, Number.isFinite(explicitPause) && explicitPause > 0 ? explicitPause : (MOOD_PAUSE[moodName] || 1)));
    const tailTrailing = tailKind === 'trailing'; // 句尾拖音=段后追加气口拉长尾帧静音
    // WebAudio 分块即到即播（2026-12-28 用户三报「延迟严重」根修）：实测 <audio> 拉 WAV
    // 流（未知长）要攒完整段 3.4s 才 'canplay'=「流式合成」全被播放器缓冲吃掉。改 fetch 流
    // 逐块进 AudioBufferSourceNode 首尾相接排期：首块到=出声（服务端合成多快就多快）。
    // 嘼型/伴乐拍点照走 Analyser 同一链。首声耗时打点回遥测（用户端真值，不再拿开发机自嗨）。
    // 不再内部 stopSpeech（2026-12-29 排队丢件根因）：下一条台词的合成与上一条的播放
    // 重叠（预取），内部停=掐上一条+清队列=排队的再下一条被扫掉。显式打断仍走
    // PetLife.stopSpeech（清队列+重置时间轴），打断语义不变。
    return new Promise((resolve) => {
      try {
        audCtx = audCtx || new (window.AudioContext || window.webkitAudioContext)();
        const ctx = audCtx;
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.connect(ctx.destination);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const t0 = performance.now();
        let stopped = false;
        let started = false;
        // 接续共享时间轴：与上一条首尾相接（+90ms 固定气口=自然换气，停顿不再忽长忽短）
        let nextTime = speechNextTime > 0 ? speechNextTime + 0.09 * pauseScale : 0; // 气口×pause_scale（2027-01-02 播放层消费）
        let totalMs = 0;
        let firstChunkAt = 0;
        const srcs = [];
        const src = {
          stop() {
            stopped = true;
            srcs.forEach((s) => { try { s.stop(); } catch { /* 已停 */ } });
          },
        };
        currentAudio = { src };
        speaking = true;
        const tick = () => {
          // 口型 tick 绑定所有权（2027-01-01 审查 P1-7 根修）：原只看 stopped/speaking
          // ——speaking 是全局共享态，下一段开口后旧循环仍活着=僵尸 RAF 逐段累积、双 RMS
          // 抢写口型。改认话筒所有权：currentAudio.src 已易主=本循环立即退场。
          if (stopped || !currentAudio || currentAudio.src !== src) return;
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i += 1) { const v = (data[i] - 128) / 128; sum += v * v; }
          driveMouth(Math.min(1, Math.sqrt(sum / data.length) * 4.6));
          if (window.Pet3D && window.Pet3D.tapBeat) window.Pet3D.tapBeat(Math.sqrt(sum / data.length));
          requestAnimationFrame(tick);
        };
        const pushPcm = (bytes, fmt) => {
          if (!fmt || stopped || !bytes.length) return;
          const bytesPer = fmt.bits / 8;
          const frames = Math.floor(bytes.length / (bytesPer * fmt.channels));
          if (frames <= 0) return;
          const ab = ctx.createBuffer(fmt.channels, frames, fmt.sampleRate);
          const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          for (let c = 0; c < fmt.channels; c += 1) {
            const ch = ab.getChannelData(c);
            for (let i = 0; i < frames; i += 1) {
              const o = (i * fmt.channels + c) * bytesPer;
              ch[i] = fmt.bits === 16 ? (dv.getInt16(o, true) / 32768) : dv.getFloat32(o, true);
            }
          }
          const s = ctx.createBufferSource();
          s.buffer = ab;
          s.connect(analyser);
          const startAt = Math.max(ctx.currentTime + 0.10, nextTime); // 抖动缓冲 100ms（专家规格 80-150ms）
          // 欠载/气口客观度量（2026-12-29：「一会儿快一会儿慢」不靠耳朵猜）：
          // 与上一块末尾的缝 >20ms = 排期断档（underrun），打点回遥测看真实分布。
          if (window.__petAudioStat) {
            const gap = Math.round((startAt - nextTime) * 1000);
            if (nextTime > 0 && gap > 20) window.__petAudioStat.underruns += 1;
            if (nextTime > 0 && gap > 20 && window.__petBeacon) window.__petBeacon('audio-gap', { ms: gap });
            window.__petAudioStat.chunks += 1;
          }
          s.start(startAt);
          nextTime = startAt + ab.duration;
          speechNextTime = nextTime; // 回写共享时间轴=下一条从这接上
          totalMs += ab.duration * 1000;
          srcs.push(s);
          if (!started) {
            started = true;
            tick();
            if (window.__petBeacon) window.__petBeacon('audio-first', { ms: Math.round(performance.now() - t0), fetchMs: firstChunkAt });
          }
        };
        (async () => {
          try {
            const myAbort = new AbortController(); // 2027-01-01 P0：可被打断取消
            activeAbort = myAbort;
            const resp = await fetch(url, { signal: myAbort.signal });
            if (!resp.ok || !resp.body) throw new Error('stream ' + resp.status);
            const reader = resp.body.getReader();
            activeReader = reader;
            let buf = new Uint8Array(0);
            let fmt = null;
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!firstChunkAt) {
                firstChunkAt = Math.round(performance.now() - t0);
                if (window.__petBeacon) window.__petBeacon('audio-fetch', { ms: firstChunkAt }); // 分段遥测：首音频块到前端
              }
              const merged = new Uint8Array(buf.length + value.length);
              merged.set(buf, 0);
              merged.set(value, buf.length);
              buf = merged;
              if (!fmt && buf.length >= 44) {
                const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
                fmt = { channels: dv.getUint16(22, true), sampleRate: dv.getUint32(24, true), bits: dv.getUint16(34, true) };
                buf = buf.subarray(44); // 首块带 RIFF 头（长度置未知），后续=裸 PCM 直拼
              }
              if (fmt && buf.length) {
                // 半样本 carry（2026-12-29 学 Speechify/Luke Oliff 文章实修）：PCM 每样本
                // 2 字节，网络块可在半样本处断开——直接整块解码=奇数字节后的全部样本错位
                // 成噪音。只排偶数字节，奇数尾巴留给下一块拼上。
                const usable = buf.length - (buf.length % (fmt.bits / 8));
                if (usable > 0) pushPcm(buf.subarray(0, usable), fmt);
                buf = usable < buf.length ? buf.slice(usable) : new Uint8Array(0);
              }
            }
            // 排期完立即返回：队列下一条马上开始合成（与本条播放重叠）——此前等音频
            // 播完+120ms 才返回=台词间空 200-500ms 随机停顿（「一会儿快一会儿慢」根因）。
            // 句尾拖音（tail=trailing）拉长尾帧静音（2027-01-02 播放层消费）：段后气口
            // 追加 0.25s（服务端另有 pause_scale 尾帧静音，双层合计仍在保守幅度内）。
            if (tailTrailing) { nextTime += 0.25; speechNextTime = nextTime; }
            if (window.__petAudioStat) window.__petAudioStat.segs += 1;
            if (window.__petBeacon) window.__petBeacon('audio-seg', { ms: Math.round(totalMs), fetchMs: firstChunkAt });
            resolve(Math.round(totalMs) || 1);
            const wait = Math.max(0, (nextTime - ctx.currentTime) * 1000 + 60);
            const mySrc = src;
            setTimeout(() => {
              if (stopped) return;
              // 只有仍是自己占着话筒才收状态（下一条已开口=不许掐它的嘴）
              if (currentAudio && currentAudio.src === mySrc) {
                speaking = false;
                driveMouth(0);
                if (window.__petBeacon) window.__petBeacon('audio-end', { ms: Math.round(totalMs) }); // 真实出声收尾
              }
            }, wait);
          } catch (e) {
            if (window.__petBeacon) window.__petBeacon('audio-fail', { err: String((e && e.message) || 'x').slice(0, 60) });
            speaking = false; driveMouth(0); resolve(0);
          }
        })();
      } catch { speaking = false; driveMouth(0); resolve(0); }
    });
  }

  // ── 客户端本地 TTS（2026-12-28 用户问「客户端本地TTS」+遥测实锤网络仅 0.12s、慢在服务端合成）──
  // Web Speech API=Chromium 内置走系统语音：合成即出声（~0.2s）、音频不出机。口型用边界事件
  // +伪幅度驱动（无 Analyser 可用）；不可用/无中文声=回退服务端流（pocket 音色）。
  function localVoice() {
    try {
      const vs = ((window.speechSynthesis && window.speechSynthesis.getVoices()) || []).filter((v) => /zh|Chinese|cmn/i.test(v.lang || '') || /Xiaoxiao|Yunxi|Xiaoyi|Yunyang|Huihui|Yaoyao|Kangkang|Hanhan/i.test(v.name || ''));
      // 优选神经声（Win11 在线神经声质量最好）→ 其它中文声；老 SAPI 兜底
      const pick = (re) => vs.find((v) => re.test(v.name || '')) || null;
      return pick(/Xiaoxiao|Yunxi|Xiaoyi|Yunyang/i) || pick(/Huihui|Yaoyao|Kangkang|Hanhan/i) || vs[0] || null;
    } catch { return null; }
  }
  function speakLocal(text) {
    return new Promise((resolve) => {
      try {
        if (!('speechSynthesis' in window)) return resolve(0);
        const v = localVoice();
        if (!v || !/zh|Chinese|cmn/i.test(v.lang || '')) return resolve(0); // 无中文声=别拿英文念中文
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.voice = v; u.rate = 1.04; u.pitch = 1.06;
        const t0 = performance.now();
        let spoken = 0;
        let mouthT = 0;
        u.onstart = () => {
          spoken = 1;
          if (window.__petBeacon) window.__petBeacon('audio-first', { ms: Math.round(performance.now() - t0), local: 1, v: (v.name || '').slice(0, 20) });
          if (window.Pet3D && window.Pet3D.setState) window.Pet3D.setState('speaking');
          // 伪幅度口型：说话期间张合（边界事件补相位）
          mouthT = setInterval(() => {
            const o = 0.32 + Math.abs(Math.sin(performance.now() / 96)) * 0.5;
            driveMouth(o, 0.06);
          }, 60);
        };
        u.onboundary = () => { try { driveMouth(0.85, 0.08); } catch { /* noop */ } };
        const done = () => {
          clearInterval(mouthT);
          driveMouth(0);
          if (window.Pet3D && window.Pet3D.setState) window.Pet3D.setState('idle');
          resolve(spoken ? Math.round(performance.now() - t0) : 0);
        };
        u.onend = done;
        u.onerror = done;
        window.speechSynthesis.speak(u);
        setTimeout(() => { if (!spoken) done(); }, 4000); // 系统语音无 start=判死回退
      } catch { resolve(0); }
    });
  }

  function speakFallback(text) {
    return new Promise((resolve) => {
      try {
        const synth = window.speechSynthesis;
        if (!synth || typeof SpeechSynthesisUtterance === 'undefined') { resolve(0); return; }
        stopSpeech(); // 打断：不叠音
        const u = new SpeechSynthesisUtterance(text);
        u.rate = 1.08; u.pitch = 1.25;
        speaking = true;
        const t0 = performance.now();
        // 无 boundary 事件的环境也张嘴：伪包络摆动
        const swing = setInterval(() => driveMouth(0.28 + 0.5 * Math.abs(Math.sin(performance.now() / 95))), 90);
        u.onend = () => { clearInterval(swing); speaking = false; driveMouth(0); resolve(performance.now() - t0); };
        u.onerror = () => { clearInterval(swing); speaking = false; driveMouth(0); resolve(0); };
        synth.speak(u);
      } catch { resolve(0); }
    });
  }

  // 服务端声线（2026-12-27「按对话内容生成语音」）：同来源 /api/pet-tts 走服务端
  // 声线档（melo/御姐/萝莉…，与对话朗读同一声音真源）——远程端没有本地模型也能开口。
  // 情绪参数（2027-01-02 情绪进语音链）：mood=情绪元数据、prosody=合并语音参数，随合成请求
  // 下行到 ttsd（强度阈值已在 pet-sync 侧裁好：rate/pitch=1=不动参数，tail/停顿事件保留）。
  function moodBody(opts) {
    const o = opts || {};
    return {
      mood: o.mood || null,
      prosody: o.prosody || null,
    };
  }
  function moodQuery(opts) {
    const b = moodBody(opts);
    if (!b.mood && !b.prosody) return '';
    return '&mood=' + encodeURIComponent(JSON.stringify(b.mood)) +
      '&prosody=' + encodeURIComponent(JSON.stringify(b.prosody));
  }
  async function synthRemote(text, opts) {
    try {
      let voice = 'pocket';
      try { voice = localStorage.getItem('openmate-pet-voice') || 'pocket'; } catch { /* noop */ }
      const r = await fetch((window.__petApiBase || '') + '/api/pet-tts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, voice, ...moodBody(opts) }),
      });
      const j = await r.json();
      if (j && j.ok && j.dataUrl) return j.dataUrl;
    } catch { /* 服务不可达=兜底出声 */ }
    return null;
  }
  async function speakRemoteOrFallback(t, opts) {
    const url = await synthRemote(t, opts);
    return url ? await playAudioDataUrl(url) : await speakFallback(t);
  }

  // 说话排队（2026-12-28 流式开口）：多条 [[say:短句]] 依次播不互踩——此前每条 speak
  // 都 stopSpeech 打断前一条=分句标签只留最后一条。显式 stopSpeech 仍清队列（打断语义不变）。
  const speakQueue = [];
  let speakBusy = false;
  async function speak(text, opts) {
    opts = opts || {};
    const t = String(text || '').trim();
    if (!t) return 0;
    if (opts.silent) return Math.max(1800, t.length * 160); // 只亮头顶云不出声（自语用）
    // ⚠️ silent 分支必须在占锁之前返回：此前它在 speakBusy=true 之后 return=speakBusy
    // 永不归还，此后所有台词都进队列没人泵=整只桌宠变哑（语音不同步的根因之一）
    if (speakBusy && !opts.flush) {
      speakQueue.push({ text: t, opts });
      return 1;
    }
    speakBusy = true;
    setMood(opts && opts.mood); // 情绪→口型幅度/眨眼频率（2027-01-02 播放层消费，限幅）
    squint(true);
    if (window.Pet3D && window.Pet3D.setState) window.Pet3D.setState('speaking');
    const bridge = window.openmateDesktop && window.openmateDesktop.pet;
    let voice = 'pocket';
    try { voice = localStorage.getItem('openmate-pet-voice') || 'pocket'; } catch { /* noop */ }
    let ms = 0;
    // 本地 TTS 优先（2026-12-28 用户问「客户端本地TTS」；遥测实锤网络仅 0.12s、慢在服务端
    // 合成 2.4-3.8s）：Web Speech 系统声=合成即出声+音频不出机。开关 'openmate-pet-tts'
    // =local/pocket（声线键 openmate-pet-voice 只管服务端音色，互不干扰）。
    let ttsMode = 'pocket'; // 默认=pocket 音色（2026-12-28 用户：系统声太难听）；'openmate-pet-tts'=local 可切回本地
    try { ttsMode = localStorage.getItem('openmate-pet-tts') || 'pocket'; } catch { /* noop */ }
    if (ttsMode === 'local') {
      try { ms = await speakLocal(t); } catch { ms = 0; }
    }
    // 流式兜底（本地无中文声/被禁/失败）：分句流水边合成边播，首音=首句合成；
    // 失败逐级兜底=流式→本地整段 dataUrl→服务端声线→系统声（禁哑巴）。
    if (!ms) {
      try {
        ms = await playStreamUrl((window.__petApiBase || '') + '/api/pet-tts?text=' + encodeURIComponent(t) + '&voice=' + encodeURIComponent(voice) + moodQuery(opts), opts);
      } catch { ms = 0; }
    }
    if (!ms) {
      if (bridge && bridge.synthesize) {
        try {
          const r = await bridge.synthesize(t, voice);
          if (r && r.ok && r.dataUrl) ms = await playAudioDataUrl(r.dataUrl);
          else ms = await speakRemoteOrFallback(t, opts); // 本地合成失败=服务端声线→系统声
        } catch { ms = await speakRemoteOrFallback(t, opts); }
      } else {
        ms = await speakRemoteOrFallback(t, opts);
      }
    }
    squint(false);
    if (window.Pet3D && window.Pet3D.setState) window.Pet3D.setState('idle');
    speakBusy = false;
    const nxt = speakQueue.shift(); // 排队泵：下一条开口（分句标签连播不互踩）
    if (nxt) setTimeout(() => { speak(nxt.text, nxt.opts); }, 20);
    return ms;
  }

  // ── 「跟它说干什么，它就干什么」：意图→动作+回应 ──
  function command(text, opts) {
    const t = String(text || '').trim();
    if (!t) return;
    // 台词直念（2026-12-27 根修「多说了 spin」）：[[say:台词]] 走到这里时带「说：」前缀=
    // 纯台词，禁进关键词路由器——否则台词里带"转/舞/跳"字就被劫持成动作+念动作自带词。
    // 情绪元数据（2027-01-02）：say 队列信封的 mood/prosody 随台词进语音层。
    const sayM = t.match(/^说[：:]\s*([\s\S]+)$/);
    if (sayM) { speak(sayM[1].trim(), { state: 'working', mood: (opts && opts.mood) || null, prosody: (opts && opts.prosody) || null }); return; }
    const has = (re) => re.test(t);
    if (has(/唱|来一?首/)) { const m = t.match(/(?:唱|说|来一?首)[：:，, ]*(.+)/); act('happy', { say: false }); speak(m ? m[1] : '啦啦啦～'); return; }
    if (has(/不跳|别跳|停下|stop.?dance/i)) { if (window.Pet3D && window.Pet3D.danceOff) window.Pet3D.danceOff(); return; }
    if (has(/舞|dance/i)) {
      act('dance');
      const bpm = t.match(/(\d{2,3})\s*bpm/i);
      if (bpm && window.Pet3D && window.Pet3D.danceOn) window.Pet3D.danceOn(Number(bpm[1]));
      return;
    }
    if (has(/转|spin/i)) { act('spin'); return; }
    if (has(/挥手|打招呼|你好|hello|hi/i)) { act('wave'); return; }
    if (has(/跳|jump/i)) { act('jump'); return; }
    if (has(/走|散步|walk/i)) { act('walk'); return; }
    if (has(/点头|嗯|ok|好/i)) { act('nod'); return; }
    if (has(/摇头|不要|别/i)) { act('shake'); return; }
    if (has(/睡觉|睡吧|晚安|sleep/i)) { speak('那我眯一会儿…', { state: 'done' }); sleep(); return; }
    if (has(/醒|起床|wake/i)) { wake(); return; }
    if (has(/笑|开心|高兴|happy/i)) { act('happy'); return; }
    // 默认：应答+开心（收到指令就有反应，不装死）
    act('happy', { say: false });
    const replies = ['吱吱～收到！', '好嘞！', '在呢在呢！', '交给我！'];
    speak(replies[Math.floor(Math.random() * replies.length)], { state: 'done' });
  }

  // ── 待机生命感：呼吸 + 眨眼 + 随机小动作（没闲着=活的）──
  function idleLife() {
    const svg = svgOf(root);
    if (!svg) return;
    idleAnims = cancelAll(idleAnims);
    idleAnims.push(move(svg, [
      { transform: 'translateY(0) scale(1,1)' },
      { transform: 'translateY(-1.5px) scale(1.008,1.014)' },
      { transform: 'translateY(0) scale(1,1)' },
    ], { duration: 3400, iterations: Infinity, easing: 'ease-in-out' }));
    const blink = () => {
      if (speaking || busy) { later(blink, rnd(1600, 3200) * moodBlinkScale()); return; }
      const e = eyesOf(root);
      if (e) {
        const old = e.style.transform;
        e.style.transform = 'scaleY(0.08)';
        later(() => { e.style.transform = old || ''; }, 110);
      }
      later(blink, rnd(2600, 6400) * moodBlinkScale()); // 眨眼频率随情绪（思考-20%=间隔×1.2）
    };
    later(blink, rnd(1800, 3600));
    const glance = () => {
      if (!speaking && !busy) {
        // 自然化（2026-12-27 用户令「说话动作要自然，不用我单独命令」）：
        // 以微动为主（小点头/偷笑/歪头想），中动作稀有，大动作不自嗨；
        // 偶发自语只亮头顶云（silent=不读出声，说话声留给对话回合）。
        const roll = Math.random();
        if (roll < 0.62) {
          const micros = ['nod', 'giggle', 'think'];
          act(micros[Math.floor(Math.random() * micros.length)], { say: false });
        } else if (roll < 0.88) {
          const mid = ['stretch', 'happy', 'walk'];
          act(mid[Math.floor(Math.random() * mid.length)], { say: false });
        } else {
          const musings = ['嗯…', '嘿嘿', '在呢～', '（发呆中）', '今天也要加油', '呼…'];
          speak(musings[Math.floor(Math.random() * musings.length)], { silent: true });
        }
      }
      later(glance, rnd(12000, 26000));
    };
    later(glance, rnd(9000, 18000));
  }

  // ── 入场：孙悟空翻筋斗 v2（2026-12-27 用户令「屏幕外右上方一个跟斗云翻进来/
  // 由远及近/落地很有弹性地跳几下」）──
  // 页内=翻转 1080°（3 个跟头）+从小不点放大→落地 squash 弹跳两下；
  // 窗口飞行+落地弹跳在 pet.js（1400ms+760ms），两路同拍合成一个观感。
  function enter() {
    const svg = svgOf(root);
    if (!svg) return;
    actAnims = cancelAll(actAnims);
    const a = move(svg, [
      { transform: 'translate(52px, -38px) scale(0.14) rotate(0deg)', opacity: 0, offset: 0 },
      { transform: 'translate(34px, -25px) scale(0.32) rotate(360deg)', opacity: 1, offset: 0.12 },
      { transform: 'translate(14px, -9px) scale(0.6) rotate(740deg)', offset: 0.32 },
      { transform: 'translate(0, -4px) scale(0.92) rotate(1000deg)', offset: 0.52 },
      // 落地弹性：压扁→弹起拉伸→再压→回位（与窗口 playLandBounce 衰减弹跳同拍）
      { transform: 'translate(0, 0) scale(1.05, 0.92) rotate(1080deg)', offset: 0.65 },
      { transform: 'translate(0, -10px) scale(0.94, 1.1)', offset: 0.73 },
      { transform: 'translate(0, 0) scale(1.04, 0.95)', offset: 0.82 },
      { transform: 'translate(0, -4px) scale(0.98, 1.03)', offset: 0.9 },
      { transform: 'translate(0, 0) scale(1)', offset: 1 },
    ], { duration: 2160, easing: 'cubic-bezier(.22,.8,.3,1)' });
    if (a) { actAnims.push(a); a.onfinish = () => { actAnims = cancelAll(actAnims); }; }
  }

  function attach(stageEl, rootEl) {
    stage = stageEl || document.getElementById('stage');
    root = rootEl || document.getElementById('pet-root') || document.body;
    clearTimers();
    idleAnims = cancelAll(idleAnims);
    idleLife();
    return api;
  }

  // 3D 模式委托（2026-12-27 用户令：3D 桌宠+2D 保留）：pet3d 引擎在场时
  // 动作/入场/睡眠/唤醒走 3D（机器人骨架+动作组合语法），气泡语音台词仍走本体 speak。
  const d3 = () => (window.Pet3D && window.Pet3D.active ? window.Pet3D : null);
  const api = {
    stopSpeech: () => { try { stopSpeech(); } catch (e) { /* noop */ } }, // 新回合冲队列（2026-12-28 串词根修）
    attach,
    enter: () => (d3() ? d3().enter() : enter()),
    act: (name, opts) => (d3() ? d3().act(name, opts) : act(name, opts)),
    sleep: () => (d3() ? d3().sleep() : sleep()),
    wake: () => (d3() ? d3().wake() : wake()),
    speak,
    speakAudio: playAudioDataUrl,
    setMood: (m) => { try { setMood(m); } catch (e) { /* noop */ } }, // 情绪→口型/眨眼（限幅）
    command,
    driveMouth: (o, w) => { if (!d3()) driveMouth(o, w); else d3().driveMouth(o, w); },
    setBusy: (v) => { busy = !!v; if (d3()) d3().setBusy(v); },
    isBusy: () => (d3() ? d3().isBusy() : busy),
  };
  window.PetLife = api;
  // 旧接口兼容（pet-lite 原 __omPetSpeak）+ 统一驱动口（广播/面板/agent 同口）
  window.__omPetSpeak = {
    speak: (audioUrl, opts) => playAudioDataUrl(audioUrl),
    driveMouth,
    setState: (s) => {
      const svg = svgOf(root);
      if (svg && s) svg.setAttribute('data-state', s);
    },
  };
  window.__omPetAct = (name, opts) => api.act(name, opts);
  window.__omPetCommand = (text) => command(text);
  window.__petStopSpeech = stopSpeech; // 朗读按钮互斥钩子（2026-12-27）
  // AudioContext 手势保险（web 端 autoplay 限制；Electron 壳已 appendSwitch 放行——双保险）
  ['pointerdown', 'mousedown', 'keydown', 'touchstart'].forEach((ev) => {
    window.addEventListener(ev, () => { try { if (audCtx && audCtx.state === 'suspended') audCtx.resume().catch(() => {}); } catch (e) { /* noop */ } }, { once: true, capture: true });
  });
  window.__petSpeakAudio = playAudioDataUrl; // 朗读共用桌宠播放引擎（WebAudio+resume，绕 autoplay 拦截）
})();
