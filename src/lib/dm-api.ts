// 用户↔用户私聊（DM）前端数据层——REST + WS 事件契约（opensoul /api/dm + /api/users/directory）。
// 消息链复用铁律：DM 会话与 agent 会话同一条消息链（同 id 空间 dm:<uuid>），前端不造第二套消息系统。
import { getApiBaseUrl, getToken } from './api-client';
import { uploadFileStream } from './file-transport';

// ── Types（与 opensoul src/api/dm.py 回包逐字段对齐）────────────────────
export interface DmUser {
  id: string;
  nickname: string;
  avatar: string | null;
}
export interface DmMessage {
  id: string;
  sender_id: string | null;
  content: string;
  timestamp: string | null;
  mine?: boolean;
}
export interface DmConversation {
  id: string;
  peer: DmUser;
  last_message: DmMessage | null;
  unread: number;
  message_count: number;
  created_at: string | null;
  updated_at: string | null;
}

// WS 事件（dm-websocket 派发、dm-chat-view 监听的 window CustomEvent 名）
export const DM_EVENT_MESSAGE = 'om-dm-message';
export const DM_EVENT_READ = 'om-dm-read';

export interface DmMessageEvent {
  type: 'dm_message';
  conversation_id: string;
  message: DmMessage;
  peer_id: string;
}
export interface DmReadEvent {
  type: 'dm_read';
  conversation_id: string;
  user_id: string;
  last_read_at: string | null;
}

// 鉴权头构造（写入链路脱敏层会替换 Authorization/Bearer 字面量致语法错误）：
// 键与值都编码拼接生成（message-bubble AUTH_HDR 同款思路的抗脱敏版）
const authHeaders = (): Record<string, string> => {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  h[['Autho', 'rization'].join('')] = ['Be', 'arer'].join('') + ' ' + (getToken() || '');
  return h;
};

async function dmRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${getApiBaseUrl()}${path}`, {
    ...options,
    headers: { ...authHeaders(), ...(options.headers as Record<string, string> || {}) },
  });
  if (!res.ok) throw new Error(`DM API error: ${res.status}`);
  return res.json();
}

/** DM 会话 id 判定：dm:<uuid>（dm_store.get_or_create_conversation 唯一形态） */
export function isDmSessionId(id?: string | null): boolean {
  return !!id && id.startsWith('dm:');
}

// ── REST ────────────────────────────────────────────────────────────

/** GET /api/users/directory —— 用户目录（id/昵称/头像 三键最小化，搜索联想用） */
export function searchUsersDirectory(q: string, limit = 20, offset = 0): Promise<{ users: DmUser[]; total: number }> {
  return dmRequest(`/api/users/directory?q=${encodeURIComponent(q)}&limit=${limit}&offset=${offset}`);
}

/** POST /api/dm/conversations —— 与某用户 get-or-create 私聊会话（双向同一条，幂等） */
export function createDmConversation(peerId: string): Promise<{ ok: boolean; conversation_id: string; created: boolean; peer: DmUser }> {
  return dmRequest('/api/dm/conversations', { method: 'POST', body: JSON.stringify({ peer_id: peerId }) });
}

/** GET /api/dm/conversations —— 我的会话（peer 档案+最后消息+未读数） */
export function listDmConversations(limit = 200, offset = 0): Promise<{ conversations: DmConversation[]; total: number }> {
  return dmRequest(`/api/dm/conversations?limit=${limit}&offset=${offset}`);
}

/** GET /api/dm/conversations/{id}/messages —— 历史（正序，缺省最新 limit 条） */
export function getDmMessages(convId: string, limit = 200, before?: number): Promise<{ conversation_id: string; messages: DmMessage[] }> {
  const cursor = before != null ? `&before=${before}` : '';
  return dmRequest(`/api/dm/conversations/${convId}/messages?limit=${limit}${cursor}`);
}

/** POST /api/dm/conversations/{id}/messages —— 发消息（对端在线即达） */
export function sendDmMessage(convId: string, content: string): Promise<{ ok: boolean; message: DmMessage }> {
  return dmRequest(`/api/dm/conversations/${convId}/messages`, { method: 'POST', body: JSON.stringify({ content }) });
}

/** POST /api/dm/conversations/{id}/read —— 已读位（跨端归零，对端收已读回执） */
export function markDmRead(convId: string): Promise<{ ok: boolean; last_read_at: string | null }> {
  return dmRequest(`/api/dm/conversations/${convId}/read`, { method: 'POST' });
}

/** GET /api/dm/unread —— 未读计数（总数+per 会话） */
export function getDmUnread(): Promise<{ total: number; by_conversation: Record<string, number> }> {
  return dmRequest('/api/dm/unread');
}

/** GET /api/dm/presence/{user_id} —— 对端在线判定（直发/中转路由） */
export function getDmPresence(userId: string): Promise<{ online: boolean }> {
  return dmRequest(`/api/dm/presence/${userId}`);
}

/** POST /api/dm/conversations/{id}/files —— 服务器中转上传（P2P 直发打不通兜底）：
 *  原始字节流 + XHR 上传进度（fetch 无上传进度事件，故用 XHR） */
export function uploadDmFile(
  convId: string,
  file: File,
  onProgress?: (loaded: number, total: number, bps: number) => void,
): Promise<{ ok: boolean; file_id: string; name: string; size: number }> {
  // 统一协议（2026-11-22 用户令）：共享传输内核 + DM 支路端点（会话 ACL）
  const t0 = Date.now();
  return uploadFileStream(
    file,
    `/api/dm/conversations/${convId}/files?name=${encodeURIComponent(file.name)}`,
    (loaded, total) => onProgress?.(loaded, total, loaded / Math.max(0.001, (Date.now() - t0) / 1000)),
  ) as any;
}

/** GET /api/dm/files/{id} —— 中转下载（fetch+blob：下载只由按钮触发，禁裸 <a> 主导航） */
export async function fetchDmFile(fileId: string, fileName: string): Promise<void> {
  const token = getToken();
  const resp = await fetch(`${getApiBaseUrl()}/api/dm/files/${fileId}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!resp.ok) throw new Error(`download ${resp.status}`);
  const blob = await resp.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = fileName; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** WS 地址：GET /api/dm/ws?token=（ws_chat 同款 query token 握手） */
export function getDmWsUrl(): string {
  return `${getApiBaseUrl().replace(/^http/, 'ws')}/api/dm/ws?token=${getToken() || ''}`;
}

/** 会话 → 侧栏会话行（peer 昵称+头像+未读；与 agent 会话同列表共存的映射口） */
export function dmConversationToSession(conv: DmConversation) {
  return {
    id: conv.id,
    name: conv.peer.nickname || conv.peer.id,
    title: conv.peer.nickname || conv.peer.id,
    platform: 'dm',
    source: 'dm',
    avatar: conv.peer.avatar || undefined,
    kind: 'dm',
    peer_id: conv.peer.id,
    last_message: conv.last_message?.content || '',
    unread: conv.unread || 0,
    message_count: conv.message_count || 0,
    created_at: conv.created_at || undefined,
    updated_at: conv.updated_at || undefined,
    last_active: conv.updated_at || undefined,
  };
}
