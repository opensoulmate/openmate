'use client';
/**
 * 登录界面标准件（R）——真源逐字迁移：~/openmate/src/components/login-page.tsx 370-558
 * 的布局/样式全量沉 openface（页面壳/卡片/品牌区/表单/按钮/勾选组/分割线/OAuth 行/设置行），
 * 表单/鉴权逻辑走内容槽注入缝（产品绑自己的 auth API 只写内容）：
 * - onLogin/onRegister/onVerify=鉴权缝；accountField=账号历史下拉槽（真源 LoginAccountField 位）；
 *   qrPanel=扫码面板槽（真源 LoginQrPanel 位）；oauth=第三方按钮行槽；footer=设置行槽
 *   （服务器地址 + SuperEllipse 36 logo，真源同款）；extraFields=邮箱/验证码等产品字段。
 * 类名/度量/间距/交互态逐字（禁风格化重写）：页面 flex 居中 min-h-[var(--app-height,100dvh)]、
 * 卡片 p-8 rounded-xl border bg-card max-w-96 shadow-lg、品牌区 w-16 圆 + h1 text-2xl、
 * 输入框 px-4 py-3 pr-12 rounded-lg border bg-background text-sm、主按钮 min-h-[44px] bg-primary、
 * 勾选组 min-h-[44px] + w-4 h-4 rounded accent-[var(--color-primary)]、分割线 flex-1 h-px bg-border。
 */
import { useState, type ReactNode } from 'react';
import { LogIn, UserPlus, Loader2, Eye, EyeOff, QrCode, Keyboard } from 'lucide-react';

export interface LoginShellProps {
  /** 品牌标题（真源 h1：OpenMate） */
  title?: string;
  /** 副标题（缺省按 mode：登录/注册/扫码；可传函数） */
  subtitle?: string | ((mode: 'login' | 'register' | 'verify') => string);
  /** 品牌区图标（缺省=真源 LogIn/UserPlus 32 in w-16 圆） */
  brandIcon?: ReactNode;
  /** 模式（受控；缺省内部态） */
  mode?: 'login' | 'register' | 'verify';
  onModeChange?: (m: 'login' | 'register' | 'verify') => void;
  /** 鉴权缝：登录 */
  onLogin?: (username: string, password: string, rememberMe: boolean) => void | Promise<void>;
  /** 鉴权缝：注册 */
  onRegister?: (username: string, password: string, email: string) => void | Promise<void>;
  /** 鉴权缝：验证码校验 */
  onVerify?: (code: string) => void | Promise<void>;
  loading?: boolean;
  error?: string;
  /** 信息性提示（verify 步原因等，非错误红） */
  hint?: string;
  /** 账号字段槽（真源 LoginAccountField 位：账号历史下拉）；缺省=标准输入框 */
  accountField?: ReactNode;
  /** 产品扩展字段（邮箱/验证码，真源 register/verify 行位） */
  extraFields?: ReactNode;
  /** 记住密码/自动登录勾选组槽（缺省=真源 QQ 式勾选组，联动逻辑内置） */
  rememberRow?: ReactNode;
  /** 扫码面板槽（真源 LoginQrPanel 位） */
  qrPanel?: ReactNode;
  /** 扫码/账号切换（受控；缺省内部态 + 右上 11×11 钮） */
  qrMode?: boolean;
  onToggleQr?: () => void;
  /** 第三方登录行槽（真源 oauthProviders 区位，含「或使用以下方式登录」分割线） */
  oauth?: ReactNode;
  /** 设置行槽（真源 footer：服务器地址 + SuperEllipse logo） */
  footer?: ReactNode;
  /** 主按钮文案覆盖 */
  labels?: Partial<{
    username: string; password: string; email: string; verifyCode: string;
    login: string; register: string; pleaseWait: string;
    hasAccountLogin: string; noAccountRegister: string;
    rememberPassword: string; autoLogin: string;
    switchToQr: string; switchToAccount: string;
  }>;
  className?: string;
}

const DEFAULTS = {
  username: '用户名', password: '密码', email: '邮箱（选填）', verifyCode: '验证码',
  login: '登录', register: '注册', pleaseWait: '请稍候...',
  hasAccountLogin: '已有账号，直接登录', noAccountRegister: '没有账号，立即注册',
  rememberPassword: '记住密码', autoLogin: '自动登录',
  switchToQr: '切换到扫码登录', switchToAccount: '切换到账号密码登录',
};

export function LoginShell({
  title = 'OpenMate',
  subtitle,
  brandIcon,
  mode: modeProp,
  onModeChange,
  onLogin,
  onRegister,
  onVerify,
  loading,
  error,
  hint,
  accountField,
  extraFields,
  rememberRow,
  qrPanel,
  qrMode: qrProp,
  onToggleQr,
  oauth,
  footer,
  labels,
  className,
}: LoginShellProps) {
  const t = { ...DEFAULTS, ...labels };
  const [internalMode, setInternalMode] = useState<'login' | 'register' | 'verify'>('login');
  const mode = modeProp ?? internalMode;
  const setMode = (m: 'login' | 'register' | 'verify') => { onModeChange?.(m); if (modeProp === undefined) setInternalMode(m); };
  const [internalQr, setInternalQr] = useState(false);
  const qrMode = qrProp ?? internalQr;
  const toggleQr = () => { onToggleQr?.(); if (qrProp === undefined) setInternalQr(v => !v); };

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [verifyCode, setVerifyCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberPwd, setRememberPwd] = useState(false);
  const [autoLogin, setAutoLoginOn] = useState(false);

  const handleSubmit = async () => {
    if (mode === 'register') await onRegister?.(username, password, email);
    else if (mode === 'verify') await onVerify?.(verifyCode);
    else await onLogin?.(username, password, rememberPwd || autoLogin);
  };

  const sub = typeof subtitle === 'function' ? subtitle(mode)
    : subtitle ?? (qrMode ? '扫码登录' : mode === 'register' ? '创建账号' : '登录以继续');

  return (
    // min-h-[var(--app-height,...)]：键盘弹出时登录表单整卡在可视区内重新居中（真源逐字）
    <div className={`flex items-center justify-center min-h-[var(--app-height,100dvh)] bg-background px-4 py-8 ${className ?? ''}`}>
      <div className="relative p-8 rounded-xl border bg-card w-full max-w-96 shadow-lg">
        {/* 扫码/账号密码 切换（真源右上 11×11 钮逐字） */}
        <button
          type="button"
          onClick={toggleQr}
          title={qrMode ? t.switchToAccount : t.switchToQr}
          aria-label={qrMode ? t.switchToAccount : t.switchToQr}
          className="absolute right-3 top-3 w-11 h-11 flex items-center justify-center rounded-lg text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
        >
          {qrMode ? <Keyboard className="w-5 h-5" /> : <QrCode className="w-5 h-5" />}
        </button>

        {/* 品牌区（真源逐字） */}
        <div className="text-center mb-6">
          <div className="w-16 h-16 shrink-0 overflow-hidden rounded-full bg-primary/10 flex items-center justify-center mx-auto mb-4">
            {brandIcon ?? (mode === 'register' ? <UserPlus size={32} className="text-primary shrink-0" /> : <LogIn size={32} className="text-primary shrink-0" />)}
          </div>
          <h1 className="text-2xl font-bold">{title}</h1>
          <p className="text-sm text-muted-foreground mt-1">{sub}</p>
        </div>

        {qrMode ? (
          qrPanel
        ) : (
          <>
            {/* 账号字段槽（真源 LoginAccountField 位；缺省=标准输入框同款类名） */}
            {accountField ?? (
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
                placeholder={t.username}
                disabled={loading}
                autoFocus
                className="w-full mb-3 px-4 py-3 rounded-lg border bg-background text-sm"
              />
            )}
            {/* 密码框 + 显隐钮（真源逐字） */}
            <div className="relative w-full mb-3">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
                placeholder={t.password}
                className="w-full px-4 py-3 pr-12 rounded-lg border bg-background text-sm"
                autoComplete="current-password"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={t.password}
                className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground transition-colors"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {/* 产品扩展字段（邮箱/验证码；verify 步可用受控 verifyCode 由 extraFields 自绑） */}
            {extraFields ?? (mode === 'register' && (
              <input
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
                placeholder={t.email}
                className="w-full mb-3 px-4 py-3 rounded-lg border bg-background text-sm"
              />
            ))}
            {mode === 'verify' && (
              <input
                value={verifyCode}
                onChange={(e) => setVerifyCode(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
                placeholder={t.verifyCode}
                className="w-full mb-3 px-4 py-3 rounded-lg border bg-background text-sm"
              />
            )}

            {/* 记住密码 / 自动登录（真源 QQ 式勾选组逐字：勾自动登录必勾记住密码，取消记住密码连带取消自动登录） */}
            {rememberRow ?? (
              <div className="flex items-center justify-between mb-3 text-sm">
                <label className="flex items-center gap-2 min-h-[44px] cursor-pointer select-none text-muted-foreground hover:text-foreground transition-colors">
                  <input
                    type="checkbox"
                    checked={rememberPwd}
                    onChange={(e) => { setRememberPwd(e.target.checked); if (!e.target.checked) setAutoLoginOn(false); }}
                    className="w-4 h-4 rounded accent-[var(--color-primary)]"
                  />
                  {t.rememberPassword}
                </label>
                <label className="flex items-center gap-2 min-h-[44px] cursor-pointer select-none text-muted-foreground hover:text-foreground transition-colors">
                  <input
                    type="checkbox"
                    checked={autoLogin}
                    onChange={(e) => { setAutoLoginOn(e.target.checked); if (e.target.checked) setRememberPwd(true); }}
                    className="w-4 h-4 rounded accent-[var(--color-primary)]"
                  />
                  {t.autoLogin}
                </label>
              </div>
            )}

            {hint && <p className="text-xs text-muted-foreground mb-3 text-center">{hint}</p>}
            {error && <p className="text-xs text-destructive mb-3 text-center">{error}</p>}

            {/* 主按钮 / 切换注册（真源逐字） */}
            <button
              onClick={handleSubmit}
              disabled={loading}
              className="w-full min-h-[44px] px-4 py-3 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 flex items-center justify-center gap-2 mb-3"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : mode === 'register' ? <UserPlus className="w-4 h-4" /> : <LogIn className="w-4 h-4" />}
              {loading ? t.pleaseWait : mode === 'register' ? t.register : t.login}
            </button>
            {mode !== 'verify' && (
              <button
                onClick={() => setMode(mode === 'register' ? 'login' : 'register')}
                className="w-full min-h-[44px] px-4 py-3 rounded-lg border text-sm text-muted-foreground hover:bg-muted"
              >
                {mode === 'register' ? t.hasAccountLogin : t.noAccountRegister}
              </button>
            )}

            {/* 第三方登录行槽（真源 oauthProviders 区位：分割线 + 按钮行） */}
            {oauth}
          </>
        )}

        {/* 设置行槽（真源 footer：服务器地址 + SuperEllipse logo） */}
        {footer}
      </div>
    </div>
  );
}

/** 真源「或使用以下方式登录」分割线行（OAuth 行头部，逐字） */
export function LoginOAuthDivider({ label = '或使用以下方式登录' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground mb-3">
      <div className="flex-1 h-px bg-border" />
      <span>{label}</span>
      <div className="flex-1 h-px bg-border" />
    </div>
  );
}
