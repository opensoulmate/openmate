// pet-drive.js — 驱动协议内核（2027-01-01 鲸伴差距四件套，原生实现不照搬）：
//   ① 命令回执闭环 createDrive()   —— 驱动事件带 id（缺省宠物端生成），处理完回
//      {t:'receipt', id, state:'received'|'completed'|'failed', detail}
//   ② 能力声明 buildCapabilities() —— {t:'capabilities', version, acts, model, voice, features}
//      动作范围随当前模型实际能力（VRM 款有表情/弹簧骨，生成款没有）
//   ③ 0-100 了解度 createFamiliarity() —— 每项上限+日限，公式可解释、不可刷分
//   ④ 键盘互动 createKeystrokeTracker() —— 击键节流（微动/打字频繁 idle-talk）
// 浏览器（pet-lite.html <script>）与 node（冒烟 scripts/pet-drive-smoke.cjs）同源共用：
// UMD 双出口，禁 DOM 依赖，时钟/存储全注入。
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  if (root && typeof root === 'object') root.PetDrive = mod;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = 'openmate-pet/1.1.0';

  // ── ① 命令回执闭环 ─────────────────────────────────────────────────────────
  // 驱动事件带 id；没带则宠物端生成（回执仍照发，驱动方按需关联）。
  function genId(kind) {
    return 'pet-' + String(kind || 'cmd') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  // handlers[kind](ev) → 值/Promise。约定返回：
  //   {ok:false, detail} → 回执 failed；其余（含 void）→ completed，detail 取 r.detail。
  // 未登记的事件 → failed(unknown-event)（禁静默吞命令）。
  function createDrive(opts) {
    opts = opts || {};
    const send = typeof opts.send === 'function' ? opts.send : function () {};
    const handlers = opts.handlers || {};
    const idGen = typeof opts.idGen === 'function' ? opts.idGen : genId;
    const now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };

    function receipt(id, state, detail) {
      try {
        send({ t: 'receipt', id: String(id), state: state, detail: detail || null, ts: now() });
      } catch { /* 回执失败不扰主路 */ }
    }

    function handle(ev) {
      if (!ev || typeof ev !== 'object' || !ev.t) return null;
      const kind = String(ev.t);
      if (!ev.id) ev.id = idGen(kind); // 没带 id=宠物端生成
      const id = ev.id;
      const h = handlers[kind];
      if (typeof h !== 'function') {
        receipt(id, 'failed', { kind: kind, error: 'unknown-event' });
        return null;
      }
      receipt(id, 'received', { kind: kind });
      const done = Promise.resolve()
        .then(function () { return h(ev); })
        .then(function (r) {
          if (r && r.ok === false) receipt(id, 'failed', Object.assign({ kind: kind }, r.detail || {}));
          else receipt(id, 'completed', Object.assign({ kind: kind }, (r && r.detail) || {}));
        }, function (err) {
          receipt(id, 'failed', { kind: kind, error: String((err && err.message) || err).slice(0, 120) });
        });
      return done;
    }

    return { handle: handle, receipt: receipt };
  }

  // ── ② 能力声明 ─────────────────────────────────────────────────────────────
  // 动作范围随当前模型实际能力：
  //   vrm  —— 程序化 + GLB 剪辑 + 别名 + 动捕（VRMA）+ 情绪包 + 学习库（表情/弹簧骨）
  //   glb  —— 程序化 + GLB 剪辑 + 别名 + 学习库
  //   spec —— 仅程序化 + 学习库（生成款无剪辑/无动捕/无表情）
  function toNameList(x) {
    if (!x) return [];
    if (Array.isArray(x)) return x.map(String);
    return Object.keys(x);
  }

  function buildCapabilities(input) {
    input = input || {};
    const kind = input.modelKind === 'vrm' || input.modelKind === 'glb' || input.modelKind === 'spec'
      ? input.modelKind : 'spec';
    const s = input.sources || {};
    const acts = new Set();
    toNameList(s.proc).forEach(function (a) { if (a) acts.add(a); });
    toNameList(s.lib).forEach(function (a) { if (a) acts.add(a); });
    if (kind !== 'spec') {
      toNameList(s.prims).forEach(function (a) { if (a && a !== 'null') acts.add(a); });
      toNameList(s.alias).forEach(function (a) { if (a) acts.add(a); });
    }
    if (kind === 'vrm') {
      toNameList(s.vrma).forEach(function (a) { if (a) acts.add(a); });
      toNameList(s.emotions).forEach(function (a) { if (a) acts.add(a); });
    }
    const features = ['speech', 'motions'];
    if (input.hasFace || kind === 'vrm') features.push('expressions');
    if (kind === 'vrm') features.push('spring-bones');
    const voice = input.voice || {};
    return {
      t: 'capabilities',
      version: input.version || VERSION,
      acts: Array.from(acts).sort(),
      model: kind,
      voice: {
        rate: Number(voice.rate) > 0 ? Number(voice.rate) : 1,
        streams: Array.isArray(voice.streams) && voice.streams.length ? voice.streams.slice() : ['stream', 'local', 'server', 'system'],
      },
      features: features,
      ts: input.ts != null ? input.ts : Date.now(),
    };
  }

  // ── ③ 0-100 了解度（公式可解释、不可刷分）─────────────────────────────────
  // level = Σ min(上限, 计数)，四项上限 20+30+25+25 = 100：
  //   visits        到访次数   每日 +1（重开窗/刷新同日不涨）      上限 20
  //   conversations 对话次数   每日 +5（同日刷对话不涨过日限）    上限 30
  //   actionsSeen   见过动作   只认新种类 + 每日新见 +8           上限 25
  //   daysActive    活跃天数   每自然日 +1（同日重复不涨）        上限 25
  // 主存档=localStorage 五元组 {visits, conversations, actionsSeen, daysActive, lastDay}；
  // 日限计数/已见动作集=伴生键（不进主存档，主存档形状守协议）。
  const FAM_KEY = 'pet-fam-v1';
  const FAM_DAY_KEY = 'pet-fam-day-v1';
  const FAM_SEEN_KEY = 'pet-fam-seen-v1';
  const FAM_RULES = {
    visits:        { label: '到访',     daily: 1, cap: 20 },
    conversations: { label: '对话',     daily: 5, cap: 30 },
    actionsSeen:   { label: '见过动作', daily: 8, cap: 25 },
    daysActive:    { label: '活跃天数', daily: 1, cap: 25 },
  };

  function dayStr(ms) {
    const d = new Date(ms);
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function memStorage() {
    const m = {};
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
      setItem: function (k, v) { m[k] = String(v); },
    };
  }

  function createFamiliarity(storage, opts) {
    opts = opts || {};
    const store = storage || memStorage();
    const now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };

    function readJson(key, fallback) {
      try {
        const raw = store.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw);
      } catch { return fallback; }
    }
    function writeJson(key, val) {
      try { store.setItem(key, JSON.stringify(val)); } catch { /* 配额/私隐模式=静默 */ }
    }

    function load() {
      const d = readJson(FAM_KEY, null);
      const data = (d && typeof d === 'object') ? d : {};
      return {
        visits: Math.max(0, parseInt(data.visits, 10) || 0),
        conversations: Math.max(0, parseInt(data.conversations, 10) || 0),
        actionsSeen: Math.max(0, parseInt(data.actionsSeen, 10) || 0),
        daysActive: Math.max(0, parseInt(data.daysActive, 10) || 0),
        lastDay: String(data.lastDay || ''),
      };
    }
    function save(data) {
      writeJson(FAM_KEY, {
        visits: data.visits, conversations: data.conversations, actionsSeen: data.actionsSeen,
        daysActive: data.daysActive, lastDay: data.lastDay,
      });
    }

    function snapshot() {
      const data = load();
      const breakdown = {};
      let level = 0;
      Object.keys(FAM_RULES).forEach(function (k) {
        const pts = Math.min(FAM_RULES[k].cap, data[k]);
        breakdown[k] = { count: data[k], pts: pts, cap: FAM_RULES[k].cap, daily: FAM_RULES[k].daily };
        level += pts;
      });
      level = Math.max(0, Math.min(100, level));
      return {
        t: 'familiarity',
        level: level,
        breakdown: breakdown,
        text: '了解度 ' + level + '：聊过 ' + data.conversations + ' 次、见过 ' + data.actionsSeen + ' 种动作',
        data: data,
      };
    }

    // 跨天结算：lastDay 翻天 → daysActive+1（首日也算 1 天）、日限计数清零。
    // 同日重复操作走日限=不涨（不可刷分）。
    function rollDay(data, today) {
      if (data.lastDay === today) return false;
      data.daysActive += 1;
      data.lastDay = today;
      writeJson(FAM_DAY_KEY, { date: today, visits: 0, conversations: 0, actionsSeen: 0 });
      return true;
    }

    // kind: 'visit' | 'conversation' | 'action'(key=动作名) | 'day'（仅跨天结算）
    function bump(kind, key) {
      const data = load();
      const today = dayStr(now());
      let changed = rollDay(data, today);
      const day = readJson(FAM_DAY_KEY, null);
      const tally = (day && day.date === today && typeof day === 'object') ? day
        : { date: today, visits: 0, conversations: 0, actionsSeen: 0 };

      if (kind === 'visit') {
        if (tally.visits < FAM_RULES.visits.daily && data.visits < FAM_RULES.visits.cap) {
          data.visits += 1; tally.visits += 1; changed = true;
        }
      } else if (kind === 'conversation') {
        if (tally.conversations < FAM_RULES.conversations.daily && data.conversations < FAM_RULES.conversations.cap) {
          data.conversations += 1; tally.conversations += 1; changed = true;
        }
      } else if (kind === 'action') {
        const k = String(key || '').trim();
        const seen = readJson(FAM_SEEN_KEY, []);
        const list = Array.isArray(seen) ? seen : [];
        if (k && list.indexOf(k) < 0 && tally.actionsSeen < FAM_RULES.actionsSeen.daily && data.actionsSeen < FAM_RULES.actionsSeen.cap) {
          list.push(k);
          while (list.length > 200) list.shift();
          writeJson(FAM_SEEN_KEY, list);
          data.actionsSeen += 1; tally.actionsSeen += 1; changed = true;
        }
      }
      // rollDay 跨天也算变更（daysActive+1），一并广播
      save(data);
      writeJson(FAM_DAY_KEY, tally);
      const snap = snapshot();
      snap.changed = changed;
      return snap;
    }

    return { load: load, save: save, bump: bump, snapshot: snapshot, rules: FAM_RULES };
  }

  // ── ④ 键盘互动（击键节流）─────────────────────────────────────────────────
  // tap() → 'micro'（点头/眼神跟一下，节流）| 'talk'（打字频繁=idle-talk 微动）| null。
  // 纯节流计数，无 DOM——宠物窗把 micro/talk 接到微动实现。
  function createKeystrokeTracker(opts) {
    opts = opts || {};
    const microGap = opts.microGapMs || 700;   // 微动最小间隔：击键连打不抽搐
    const talkGap = opts.talkGapMs || 12000;   // idle-talk 冷却
    const talkWindow = opts.talkWindowMs || 6000;
    const talkNeed = opts.talkNeed || 5;
    const now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    let lastMicro = 0, lastTalk = 0;
    const taps = [];
    return {
      tap: function () {
        const t = now();
        taps.push(t);
        while (taps.length && t - taps[0] > talkWindow) taps.shift();
        if (taps.length >= talkNeed && t - lastTalk >= talkGap) {
          lastTalk = t; taps.length = 0;
          return 'talk';
        }
        if (t - lastMicro >= microGap) { lastMicro = t; return 'micro'; }
        return null;
      },
    };
  }

  return {
    VERSION: VERSION,
    genId: genId,
    createDrive: createDrive,
    buildCapabilities: buildCapabilities,
    createFamiliarity: createFamiliarity,
    createKeystrokeTracker: createKeystrokeTracker,
    FAM_RULES: FAM_RULES,
  };
});