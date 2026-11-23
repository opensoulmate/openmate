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

  // set-data 水合桥（终局3）：宿主 CustomEvent 'forge:set-data' → iframe 填 {{变量}}+数据件
  useEffect(() => {
    const onSetData = (e: Event) => {
      const data = (e as CustomEvent).detail;
      try {
        frameRef.current?.contentWindow?.postMessage({ type: 'forge-set-data', data: data || {} }, '*');
      } catch { /* iframe 未就绪 */ }
    };
    window.addEventListener('forge:set-data', onSetData);
    return () => window.removeEventListener('forge:set-data', onSetData);
  }, []);

  // 注入动作转发+水合脚本（同 srcdoc 一起进沙箱；不碰插件 HTML 本体）
  const srcdoc = html
    ? html.replace('</body>', `<script>
document.addEventListener('click', function(e){
  var el = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
  if (el && el.getAttribute('data-action')) {
    parent.postMessage({type:'forge-action', action: el.getAttribute('data-action'), payload:{}}, '*');
  }
}, true);
function forgeHydrate(data){
  data = data || {};
  var all = document.querySelectorAll('*');
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    if (el.children.length === 0 && el.textContent && el.textContent.indexOf('{{') >= 0) {
      el.textContent = el.textContent.replace(/\\{\\{([\\w.]+)\\}\\}/g, function(_, k){ return data[k] != null ? String(data[k]) : '{{' + k + '}}'; });
    }
  }
  var binds = document.querySelectorAll('[data-forge-bind]');
  for (var j = 0; j < binds.length; j++) {
    (function(el){
      var spec = el.getAttribute('data-forge-bind') || '';
      var kind = spec.split(':')[0];
      var key = spec.slice(kind.length + 1).replace(/[{}]/g, '');
      var v = data[key];
      if (!v || !Array.isArray(v)) return;
      if (kind === 'list') {
        el.innerHTML = v.map(function(r){ return '<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.08)"><span>' + (r.label != null ? r.label : '') + '</span><span>' + (r.value != null ? r.value : '') + '</span></div>'; }).join('');
      } else if (kind === 'table') {
        var cols = (el.getAttribute('data-forge-cols') || '').split(',').filter(Boolean);
        var head = cols.map(function(c){ return '<th style="border:1px solid rgba(255,255,255,0.12);padding:4px 8px;text-align:left;color:#f8f8f2;font-weight:600">' + c + '</th>'; }).join('');
        var body = v.map(function(r){ return '<tr>' + cols.map(function(c){ return '<td style="border:1px solid rgba(255,255,255,0.12);padding:4px 8px;text-align:left;color:#c8c8d0">' + (r[c] != null ? r[c] : '') + '</td>'; }).join('') + '</tr>'; }).join('');
        el.innerHTML = '<thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody>';
      } else if (kind === 'chart') {
        var max = 1;
        v.forEach(function(r){ if (Number(r.value) > max) max = Number(r.value); });
        el.innerHTML = v.map(function(r){
          var h = Math.round(Number(r.value || 0) / max * 100);
          return '<div style="display:flex;flex-direction:column;align-items:center;gap:4px;flex:1;min-width:24px"><div style="width:100%;height:' + h + '%;min-height:4px;background:rgba(189,147,249,0.7);border-radius:4px 4px 0 0"></div><span style="font-size:10px;color:#c8c8d0">' + (r.label != null ? r.label : '') + '</span></div>';
        }).join('');
      }
    })(binds[j]);
  }
}
window.addEventListener('message', function(e){
  var d = e.data;
  if (d && d.type === 'forge-set-data') forgeHydrate(d.data);
});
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
