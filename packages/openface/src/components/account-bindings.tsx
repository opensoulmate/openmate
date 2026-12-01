'use client';
/**
 * 账号绑定管理（W2 逐字迁移）——真源：~/openmate/src/components/account-bindings.tsx（101 行，
 * 类名/文案/交互态逐字）：微信/QQ 登录绑定；无密码账号不许解绑最后一个身份（后端二次校验）。
 * 注入缝：fetchIdentities/fetchProviders/bind/unbind（缺省=真源端点 /api/user/identities、
 * /api/user/oauth/providers、/api/user/identities/{p}/bind-url、DELETE /api/user/identities/{p}，
 * Bearer=localStorage openmate-token 真源逐字）；产品绑鉴权只写内容。
 */
import { useEffect, useState } from 'react';
import { Loader2, Check, Plus, Trash2 } from 'lucide-react';

export interface BoundIdentity {
  provider: string;
  nickname?: string;
}

const ZH: Record<string, string> = {
  'bindings.wechatShort': '微',
  'bindings.wechat': '微信',
  'bindings.qq': 'QQ',
  'bindings.boundTo': '已绑定：{{n}}',
  'bindings.notBound': '未绑定',
  'bindings.unbind': '解绑',
  'bindings.bind': '绑定',
  'bindings.notConfigured': '该登录方式未配置',
  'bindings.bindFailed': '发起绑定失败',
  'bindings.unbindFailed': '解绑失败',
};

function defaultT(key: string, opts?: Record<string, unknown>): string {
  let s = ZH[key] ?? key;
  if (opts) for (const [k, v] of Object.entries(opts)) s = s.replace(`{{${k}}}`, String(v));
  return s;
}

export interface AccountBindingsProps {
  /** API 基址（真源 getApiBaseUrl() 位，产品绑） */
  apiBase?: string;
  /** Bearer token（缺省=localStorage openmate-token 真源逐字） */
  token?: string | null;
  /** 注入缝：已绑身份列表 */
  fetchIdentities?: () => Promise<BoundIdentity[]>;
  /** 注入缝：可用登录方式 */
  fetchProviders?: () => Promise<string[]>;
  /** 注入缝：发起绑定（返回 OAuth 跳转 url） */
  bind?: (provider: string) => Promise<{ url?: string; detail?: string }>;
  /** 注入缝：解绑（无密码账号不许解绑最后一个身份=后端二次校验，detail 回显） */
  unbind?: (provider: string) => Promise<{ ok: boolean; detail?: string }>;
  /** i18n 透传（真源 useTranslation().t 同签名）；缺省=中文默认文案 */
  t?: (key: string, opts?: Record<string, unknown>) => string;
}

export function AccountBindings({
  apiBase = '',
  token,
  fetchIdentities,
  fetchProviders,
  bind: bindProp,
  unbind: unbindProp,
  t: tProp,
}: AccountBindingsProps) {
  const [identities, setIdentities] = useState<BoundIdentity[]>([]);
  const [providers, setProviders] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const t = tProp ?? defaultT;

  const authHeaders = () => {
    const tok = token !== undefined ? token : (typeof window !== 'undefined' ? localStorage.getItem('openmate-token') : null);
    return { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) };
  };

  const load = async () => {
    try {
      const [i, p] = await Promise.all([
        fetchIdentities
          ? fetchIdentities()
          : fetch(`${apiBase}/api/user/identities`, { headers: authHeaders() }).then(r => r.json()).then(j => j.identities || []),
        fetchProviders
          ? fetchProviders()
          : fetch(`${apiBase}/api/user/oauth/providers`).then(r => r.json()).then(j => j.providers || []),
      ]);
      setIdentities(i || []);
      setProviders(p || []);
    } catch { /* 离线时保持空态（真源逐字） */ }
  };

  useEffect(() => { load(); }, []);

  const bind = async (provider: string) => {
    setBusy(provider); setMsg('');
    try {
      let d: { url?: string; detail?: string };
      if (bindProp) {
        d = await bindProp(provider);
      } else {
        const r = await fetch(`${apiBase}/api/user/identities/${provider}/bind-url`, { headers: authHeaders() });
        d = await r.json();
      }
      if (d.url) window.location.href = d.url;
      else setMsg(d.detail || t('bindings.notConfigured'));
    } catch {
      setMsg(t('bindings.bindFailed'));
    }
    setBusy('');
  };

  const unbind = async (provider: string) => {
    setBusy(provider); setMsg('');
    try {
      if (unbindProp) {
        const d = await unbindProp(provider);
        if (!d.ok) setMsg(d.detail || t('bindings.unbindFailed'));
        else await load();
      } else {
        const r = await fetch(`${apiBase}/api/user/identities/${provider}`, { method: 'DELETE', headers: authHeaders() });
        const d = await r.json();
        if (!r.ok) setMsg(d.detail || t('bindings.unbindFailed')); // 无密码账号不许解绑最后一个身份=后端 detail 回显
        else await load();
      }
    } catch {
      setMsg(t('bindings.unbindFailed'));
    }
    setBusy('');
  };

  const bound = (p: string) => identities.find(i => i.provider === p);

  return (
    <div>
      <div className="flex flex-col gap-2">
        {['wechat', 'qq'].map(p => {
          const b = bound(p);
          return (
            <div key={p} className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
              <div className="flex h-9 w-9 items-center justify-center rounded-full text-white text-xs font-medium"
                style={{ background: p === 'wechat' ? '#07C160' : '#12B7F5' }}>
                {p === 'wechat' ? t('bindings.wechatShort') : 'QQ'}
              </div>
              <div className="flex-1">
                <div className="text-xs lg:text-sm font-medium">{p === 'wechat' ? t('bindings.wechat') : t('bindings.qq')}</div>
                <div className="text-xs text-muted-foreground">
                  {b ? t('bindings.boundTo', { n: b.nickname || b.provider }) : t('bindings.notBound')}
                </div>
              </div>
              {b ? (
                <button onClick={() => unbind(p)} disabled={busy === p}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-md border text-xs text-muted-foreground hover:bg-background hover:text-red-500 disabled:opacity-50">
                  {busy === p ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                  {t('bindings.unbind')}
                </button>
              ) : (
                <button onClick={() => bind(p)} disabled={busy === p || !providers.includes(p)}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-md border text-xs text-primary hover:bg-primary/10 disabled:opacity-50">
                  {busy === p ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />}
                  {t('bindings.bind')}
                </button>
              )}
            </div>
          );
        })}
      </div>
      {msg && <div className="mt-2 text-xs text-red-500">{msg}</div>}
    </div>
  );
}
