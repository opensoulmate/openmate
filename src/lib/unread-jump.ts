// 未读直达目标定位（2026-11-21 用户报障根修②）：badge 显示未读 N 条时，跳到
// 第一条未读消息的下标 = 总数 - N（N 条尾巴即未读区）；N>=1 兜底，越界夹紧。
export function firstUnreadIndex(total: number, unread: number): number {
  return Math.max(0, total - Math.max(1, unread));
}
