// 对话入口准入过滤（用户令 2026-11-21："需要凭据的不要出现在对话里面"）。
// 对话界面（新建会话的 agent 选择器、会话树 agent 行）只许出现"真能收发消息"的
// agent：已装 + 凭据就位 + 可用。判定真源：opensoul /api/agents 的 SUPPORT_TIER/
// 凭据状态 + registry 探测注册（探测即注册=握手+真开会话两级全过）；缺凭据
// （needs-credentials）与不可用的直接不显示——UI 零分类措辞（不分类不解释不贴
// 标签，就不出现在对话入口）。
// 恢复令：/settings Agent 管理保持全量（装/配/凭据入口），条目一条不许少；
// 撤入口不删能力，acp 路由保留。
export type ChatEntryDetected = {
  id?: string;
  available?: boolean;
  support_tier?: string;
  kind?: string;
  acp_id?: string;
};

// 不可用（用户拍板"显示不可用"→ 不进对话入口；2026-11-21 深测 basic/stream
// 零回复 3/10 佐证）。目录 id（pi-agent）与会话真源 id（pi）双列防漏。
export const CHAT_ENTRY_UNUSABLE = new Set(["pi", "pi-agent"]);

/** 对话入口准入：真能收发消息（装+凭据+可用）才显示。 */
export function chatEntryAllowed(did: string, detected?: ChatEntryDetected): boolean {
  if (CHAT_ENTRY_UNUSABLE.has(did)) return false;
  if (detected) {
    if (CHAT_ENTRY_UNUSABLE.has(detected.id ?? "")) return false;
    // 非 agent（裸模型/运行框架/工具）不进对话入口（概念归位口径）
    if ((detected.kind ?? "agent") !== "agent") return false;
    // 凭据就位：实测分级非 e2e-ok（needs-credentials/catalog-only）不进；
    // 未知分级（自定义 agent 等）按已就绪，注册探测另行把关
    if ((detected.support_tier ?? "e2e-ok") !== "e2e-ok") return false;
    // 已装且可用：未装/不可用不进
    if (detected.available === false) return false;
  }
  return true;
}
