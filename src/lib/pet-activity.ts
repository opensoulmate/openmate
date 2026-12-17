// 桌面宠物活动状态推导（Hermes 借鉴清单第 8 件）
//
// 对标 Hermes apps/desktop store/pet.ts 的 derivePetState（优先级 error > 完成 >
// 工具执行 > 思考 > 空闲），但输入信号用 OpenSoulmate 会话真源的既有字段：
//   · sessionDataMap[sid].loading —— 回合在途
//   · message.toolCalls[].state === 'running' —— 工具执行中（真 ACP tool_call 事件）
//   · 末条 agent 消息文本（错误前缀判定；连接丢失/会话过期消息可能晚于 loading 沿
//     到达——waitForConnection 15s 超时实测——故错误判定不只看回合收尾拍）
// 纯函数零副作用，可单测；广播与动画渲染都不在本模块。

export type PetActivityState = 'idle' | 'thinking' | 'working' | 'done' | 'error';

export interface PetActivityInput {
  /** 当前回合在途（loading） */
  loading: boolean;
  /** 上一拍的 loading（真→假=回合刚结束） */
  prevLoading: boolean;
  /** 末条 agent 消息存在 state==='running' 的工具调用 */
  runningTool: boolean;
  /** 末条 agent 消息的纯文本（错误前缀判定用） */
  lastAgentText: string;
  /** 错误消息前缀表（'⚠️' + i18n 的 chat.error/connectionLost/sessionExpired，调用方注入） */
  errorPrefixes: string[];
  /** 末条 agent 消息文本相对上一拍变了（新消息/流式尾巴在长） */
  lastAgentChanged: boolean;
  /** 回合产生了回复（末条 agent 文本 ≠ 回合开始时的文本）——空回合收尾不算完成 */
  turnProducedReply: boolean;
}

/**
 * 活动→动画状态（单一推导真源）。
 * 优先级（Hermes 同构）：错误消息一到即 error > 在途工具执行 > 在途思考 >
 * 回合收尾（有回复=done，空回合=idle）> 空闲。
 * done/error 是瞬时态：渲染层停留数秒后自行回落 idle（不在此处定时）。
 */
export function derivePetActivity(input: PetActivityInput): PetActivityState {
  const text = (input.lastAgentText || '').trim();
  const isErrorText = input.errorPrefixes.some((p) => !!p && text.startsWith(p));
  if (isErrorText && (input.lastAgentChanged || input.prevLoading)) {
    return 'error';
  }
  if (input.loading) {
    return input.runningTool ? 'working' : 'thinking';
  }
  if (input.prevLoading) {
    return input.turnProducedReply ? 'done' : 'idle';
  }
  return 'idle';
}

/** 瞬时态（done/error）在渲染层的停留时长（ms），到点回落 idle。 */
export const PET_TRANSIENT_MS = 3500;
