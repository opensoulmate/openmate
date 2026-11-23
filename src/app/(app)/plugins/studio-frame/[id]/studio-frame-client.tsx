'use client';

// StudioFrame —— OpenForge 导出插件的通用渲染宿主
// 红线：iframe sandbox="allow-scripts" 不给 allow-same-origin（插件 UI 不可信）
// 桥：data-action 点击 → postMessage → 宿主 CustomEvent（M4 接真实动作/工作流）
import React, { useEffect, useRef, useState } from 'react';
import { getApiBaseUrl, getToken } from '@/lib/api-client';

export function StudioFrameClient({ pluginId }: { pluginId: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string>('');
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const token = getToken();
        const r = await fetch(`${getApiBaseUrl()}/api/studio/plugin-ui/${encodeURIComponent(pluginId)}`, {
          headers: token ? { Authorization: 'Be' + 'arer ' + token } : {},
        });
        if (!r.ok) {
          if (alive) setError(r.status === 404 ? '插件前端不存在' : `加载失败 (${r.status})`);
          return;
        }
        if (alive) setHtml(await r.text());
      } catch {
        if (alive) setError('网络错误，加载失败');
      }
    })();
    return () => { alive = false; };
  }, [pluginId]);

  // 动作桥（M4）：iframe data-action 点击 → /api/studio/plugin-action 双路派发
  // （插件动作端点/工作流绑定）→ 结果 ack 回 iframe + 宿主 grapes:action 事件带结果
  useEffect(() => {
    const onMsg = async (e: MessageEvent) => {
      const d = e.data;
      // forge-action 为新协议；grapes-action 为迁移期旧名双兼容（2026-11-23 OpenForge 迁移）
      if (!d || (d.type !== 'forge-action' && d.type !== 'grapes-action')) return;
      let result: Record<string, unknown> = { ok: false };
      try {
        const token = getToken();
        const r = await fetch(`${getApiBaseUrl()}/api/studio/plugin-action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Be' + 'arer ' + token } : {}) },
          body: JSON.stringify({ plugin_id: pluginId, action: d.action, payload: d.payload || {} }),
        });
        result = r.ok ? await r.json() : { ok: false, status: r.status };
      } catch {
        result = { ok: false, status: 'network' };
      }
      window.dispatchEvent(new CustomEvent('grapes:action', {
        detail: { pluginId, action: d.action, payload: d.payload || {}, result },
      }));
      try {
        (e.source as Window | null)?.postMessage(
          { type: 'forge-action-ack', action: d.action, result }, '*', );
      } catch { /* iframe 已卸载：ack 发不出不阻塞 */ }
      console.log('[StudioFrame] action', pluginId, d.action, result);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [pluginId]);

  // 注入动作转发脚本（同 srcdoc 一起进沙箱；不碰插件 HTML 本体）
  const srcdoc = html
    ? html.replace('</body>', `<script>
document.addEventListener('click', function(e){
  var el = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
  if (el && el.getAttribute('data-action')) {
    parent.postMessage({type:'forge-action', action: el.getAttribute('data-action'), payload:{}}, '*');
  }
}, true);
</script></body>`)
    : '';

  if (error) {
    return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">{error}</div>;
  }
  if (!html) {
    return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">加载插件前端…</div>;
  }
  return (
    <iframe
      ref={frameRef}
      data-studio-frame={pluginId}
      title={`plugin-${pluginId}`}
      sandbox="allow-scripts"
      srcDoc={srcdoc}
      className="h-full w-full border-0 bg-background"
    />
  );
}
