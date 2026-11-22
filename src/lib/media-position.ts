/**
 * 媒体播放位置记忆（P0#1，抄 Hermes transcript-video.tsx 机制）。
 * 流式输出/切会话会把消息行卸载重挂——裸 <video> 重挂=从 0 重放；
 * 按 src 记 {time, paused}，重挂后恢复断点。有界 Map（24 条）防泄漏，纯内存。
 */
const MAX_REMEMBERED = 24
const positions = new Map<string, { time: number; paused: boolean }>()

export function rememberMediaPosition(src: string, time: number, paused: boolean): void {
  if (!src || !Number.isFinite(time) || time <= 0) return
  positions.delete(src)
  positions.set(src, { time, paused })
  if (positions.size > MAX_REMEMBERED) {
    const oldest = positions.keys().next().value
    if (oldest !== undefined) positions.delete(oldest)
  }
}

export function recallMediaPosition(src: string): { time: number; paused: boolean } | undefined {
  return positions.get(src)
}
