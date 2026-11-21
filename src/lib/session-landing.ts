// 删除会话落点（2026-11-21 用户报障：「会话删除了可是聊天窗口的内容怎么没自动跳转」）。
// 删的是当前打开的会话 → 主窗自动落到下一个/上一个会话（树序），没有了就落"新建会话"
// 空态；已删=不可达，不许留已删会话的内容在窗上。
export interface FlatSession {
  sessionId: string;
  agentId: string;
}

/** 树序展平（agent 行顺序 × 各自会话顺序）——落点"下一个/上一个"的顺序真源 */
export function flattenTreeSessions(agents: Array<{ id: string; sessions: Array<{ id: string }> }>): FlatSession[] {
  const out: FlatSession[] = [];
  for (const a of agents) {
    for (const s of a.sessions) {
      out.push({ sessionId: s.id, agentId: a.id });
    }
  }
  return out;
}

/**
 * 删除落点：原位置的下一条 → 没有下一条则前一条 → 列表空了返回 null（=新建会话空态）。
 * 未知 id（不在树里）：落最后一条（离当前视图最近）。
 */
export function pickDeleteLanding(flat: FlatSession[], deletedId: string): FlatSession | null {
  const rest = flat.filter(f => f.sessionId !== deletedId);
  if (rest.length === 0) return null;
  const idx = flat.findIndex(f => f.sessionId === deletedId);
  if (idx === -1) return rest[rest.length - 1];
  return rest[Math.min(idx, rest.length - 1)];
}
