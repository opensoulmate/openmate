'use client';

// StudioFrame —— Grapes Studio 导出插件的通用渲染宿主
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

  // 动作桥：iframe 内 data-action 元素点击（注入脚本转发）→ 宿主事件
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data;
      if (d && d.type === 'grapes-action') {
        window.dispatchEvent(new CustomEvent('grapes:action', {
          detail: { pluginId, action: d.action, payload: d.payload || {} },
        }));
        console.log('[StudioFrame] action from', pluginId, d.action, d.payload);
      }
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
    parent.postMessage({type:'grapes-action', action: el.getAttribute('data-action'), payload:{}}, '*');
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
