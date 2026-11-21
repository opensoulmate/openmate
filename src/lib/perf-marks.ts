// 前端性能探针（用户令 2026-11-21：可观测性铁律——三段 mark，console 可查）。
// 口径：导航→树可见→消息可见 三段 + splash 放行点。mark 只打点不改行为；
// console.table([om-perf]) 在「消息可见」时自动汇总一次，window.__omPerf 可随时复查。
//
// 内容级语义（禁 JS click 探针铁律）：
//   splash-dismiss  = SplashGate 遮罩真正放行（渐进门根修后的放行点）
//   tree-visible    = 会话树首次渲染出非空 agent/会话行
//   messages-visible= 消息区首次渲染出非空消息气泡
// 外部真路径测量（CDP Page.addScriptToEvaluateOnNewDocument 注入 DOM 探针）与此互为佐证。

type OmPerfEntry = { name: string; markMs: number };

const marks = new Map<string, number>();
const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
let summaryLogged = false;

/** 打点（重复调用只记第一次——与「首次可见」语义一致） */
export function perfMark(name: string): void {
  if (marks.has(name)) return;
  const now = typeof performance !== 'undefined' ? performance.now() : 0;
  marks.set(name, now);
  try { performance.mark(`om:${name}`); } catch { /* noop */ }
  if (name === 'messages-visible') maybeLogSummary();
}

function segments(): OmPerfEntry[] {
  return Array.from(marks.entries())
    .map(([name, t]) => ({ name, markMs: Math.round(t - t0) }))
    .sort((a, b) => a.markMs - b.markMs);
}

function maybeLogSummary(): void {
  if (summaryLogged) return;
  summaryLogged = true;
  const segs = segments();
  // console 可查：三段 mark + 各段间隔一目了然
  console.log('[om-perf] 导航→树可见→消息可见（ms，自文档起点）');
  try { console.table(segs); } catch { console.log('[om-perf]', segs); }
}

/** 随时复查：window.__omPerf() */
export function perfReport(): { entries: OmPerfEntry[]; navToTree: number | null; navToMessages: number | null } {
  const get = (k: string) => (marks.has(k) ? Math.round(marks.get(k)! - t0) : null);
  return {
    entries: segments(),
    navToTree: get('tree-visible'),
    navToMessages: get('messages-visible'),
  };
}

// 浏览器环境挂全局（console 可查铁律）；SSR 下静默
if (typeof window !== 'undefined') {
  (window as unknown as { __omPerf?: unknown }).__omPerf = perfReport;
}
