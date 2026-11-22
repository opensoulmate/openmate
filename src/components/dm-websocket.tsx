'use client';
import { useEffect, useRef } from 'react';
import { useAppStore } from '@/stores/app-store';
import { getToken } from '@/lib/api-client';
import {
  DM_EVENT_MESSAGE, DM_EVENT_READ, getDmWsUrl, isDmSessionId,
  type DmMessageEvent, type DmReadEvent,
} from '@/lib/dm-api';
import { RTC_MARK, FILE_MARK, lanHub } from '@/lib/lan-transfer';

/**
 * DM 全局 WebSocket（/api/dm/ws?token=，ws_chat 同款握手）——跨页常驻（GlobalWebSocket 同位挂载）。
 * 职责：
 * 1. dm_message 实时收：非当前会话→未读徽标（incrementUnread，接入现有徽标体系）+
 *    侧栏会话行最后消息就地更新；当前会话→window CustomEvent 交 dm 聊天窗追加；
 * 2. dm_read 已读回执→window CustomEvent 交 dm 聊天窗展示「已读」态；
 * 3. ping/pong 保活（服务端只认 ping 帧）。
 * 本组件不渲染任何 UI。
 */
export function DmWebSocket() {
  const wsRef = useRef<WebSocket | null>(null);
  const retryRef = useRef(1000);
  const unmountedRef = useRef(false);

  useEffect(() => {
    // StrictMode 双调用防护：ref 跨调用共享——必须在每次 effect 运行时复位，
    // 否则第一次 cleanup 置 true 后重挂载的 connect() 直接吞掉（僵尸无连接，2026-11-21 根修）
    unmountedRef.current = false;
    const connect = () => {
      if (unmountedRef.current) return;
      const token = getToken();
      if (!token) return; // 未登录：等 storage 事件/重挂载再连
      let ws: WebSocket;
      try {
        ws = new WebSocket(getDmWsUrl());
      } catch (err) {
        console.warn('[dm-ws] create failed', err);
        setTimeout(connect, retryRef.current);
        retryRef.current = Math.min(retryRef.current * 1.5, 30000);
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => { retryRef.current = 1000; };

      ws.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data);
          if (data.type === 'dm_message') {
            const frame = data as DmMessageEvent;
            const convId = frame.conversation_id;
            const content = frame.message.content || '';
            if (content.startsWith(RTC_MARK)) {
              // 局域网直发信令帧：不进聊天流/侧栏/未读，直送传输引擎（仅实时帧，历史帧不路由防误触发）
              // 自己发的帧不吃（WS 把自己的信令回声推回来——2026-11-22 e2e 实锤会炸 setRemoteDescription）
              if (frame.message.mine) return;
              void lanHub.handleSignal(convId, content);
              return;
            }
            // 侧栏会话行最后消息就地更新（免整表重拉）
            useAppStore.getState().setSidebarAgents((prev: any[]) => prev.map(a => (a.kind === 'dm' || a.id === 'dm')
              ? {
                  ...a,
                  sessions: a.sessions.map((s: any) => s.id === convId
                    ? { ...s, last_message: (frame.message.content || '').startsWith(FILE_MARK) ? '[文件]' : frame.message.content, updated_at: frame.message.timestamp || undefined, last_active: frame.message.timestamp || undefined }
                    : s),
                }
              : a));
            const active = useAppStore.getState().activeSessionId;
            if (convId === active) {
              // 当前打开的会话：聊天窗即时追进消息链 + 自动已读（对端收已读回执）
              window.dispatchEvent(new CustomEvent(DM_EVENT_MESSAGE, { detail: frame }));
            } else if (!frame.message.mine) {
              // 他人来信且不在当前会话：未读徽标（现有徽标体系：unreadBySession→树/底栏）
              useAppStore.getState().incrementUnread(convId);
            }
          } else if (data.type === 'dm_read') {
            window.dispatchEvent(new CustomEvent(DM_EVENT_READ, { detail: data as DmReadEvent }));
          }
        } catch (err) {
          // 非 JSON 帧忽略；处理链异常必须可见（静默吞=最难查）
          console.warn('[dm-ws] frame handling failed', err, e.data);
        }
      };

      ws.onclose = (ev) => {
        wsRef.current = null;
        if (!unmountedRef.current) {
          setTimeout(connect, retryRef.current);
          retryRef.current = Math.min(retryRef.current * 1.5, 30000);
        }
      };
      ws.onerror = () => { ws.close(); };
    };

    connect();
    // ping 保活（30s）：代理/网关空闲掐线时维持在线即达
    const pingTimer = setInterval(() => {
      if (wsRef.current?.readyState === 1) wsRef.current.send(JSON.stringify({ type: 'ping' }));
    }, 30000);

    // token 变化（登录/切换账号）：重连（GlobalWebSocket 同款语义）
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'openmate-token' && !unmountedRef.current) {
        wsRef.current?.close();
        setTimeout(connect, 300);
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      unmountedRef.current = true;
      clearInterval(pingTimer);
      window.removeEventListener('storage', onStorage);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, []);

  return null;
}

/** 聊天窗判定辅助（app-shell 清已读路径分流用）：DM 会话走 /api/dm 已读位 */
export const isDmSession = isDmSessionId;
