'use client';
/**
 * ACP审批弹窗组件 — human.approval.required事件触发
 *
 * 当Agent引擎执行高危操作（shell命令、文件删除、浏览器操作等）时，
 * 前端通过WebSocket收到human.approval.required事件，弹出此模态框
 * 让用户确认是否批准该操作。
 *
 * 点击"批准"或"拒绝"后，发送session/approval回传给Agent Engine。
 */

import { useState, useEffect, useCallback } from 'react';
import { Shield, ShieldCheck, ShieldOff, AlertTriangle, CheckCircle, XCircle, Loader2 } from 'lucide-react';

// 审批请求数据结构（对应ACP v1.0 human.approval.required payload）
export interface AcpApprovalRequest {
  request_id: string;       // 审批请求唯一ID（如 apr-xxxx）
  tool_name: string;        // 工具名称（browser | shell | write_file | delete_file）
  risk_level: string;       // 风险等级（low | medium | high）
  description: string;      // 即将执行的操作说明
  // borrow-list #4：ACP session/request_permission 流程支持「总是允许/永不允许」
  // （选完落按用户级 floors 清单，下次直接放行/直接拒）。旧 human.approval.required
  // 流程无持久化语义，不传此标志时只显示批准/拒绝。
  supports_always?: boolean;
  // 风险步 Allow/Skip（openSkydive Top3-① 借鉴）：语义风险操作（发送/删除/支付/
  // 提交类）先弹两路确认——Allow=执行这一步、Skip=跳过这一步；不落 floors 清单
  // （与 supports_always 互斥传入）
  risk_step?: boolean;
}

// 组件Props
interface AcpApprovalModalProps {
  request: AcpApprovalRequest | null;  // 当前审批请求，null则不显示
  onApprove: (requestId: string, comment: string) => void;  // 批准回调
  onReject: (requestId: string, comment: string) => void;   // 拒绝回调
  onApproveAlways?: (requestId: string, comment: string) => void;  // 总是允许（落允许清单）
  onRejectAlways?: (requestId: string, comment: string) => void;   // 永不允许（落deny清单）
  onClose: () => void;  // 关闭弹窗（审批完成后自动调用）
}

// 风险等级对应的颜色和图标配置
const RISK_CONFIG: Record<string, { color: string; bgColor: string; borderColor: string; label: string; labelKey: string }> = {
  low: {
    color: 'text-info',
    bgColor: 'bg-info/10',
    borderColor: 'border-info/30',
    label: '低风险',
    labelKey: '低风险',
  },
  medium: {
    color: 'text-warning',
    bgColor: 'bg-warning/10',
    borderColor: 'border-warning/30',
    label: '中风险',
    labelKey: '中风险',
  },
  high: {
    color: 'text-destructive',
    bgColor: 'bg-destructive/10',
    borderColor: 'border-destructive/30',
    label: '高风险',
    labelKey: '高风险',
  },
};

// 工具名称对应的中文标签
const TOOL_LABELS: Record<string, string> = {
  browser: '浏览器操作',
  shell: 'Shell命令执行',
  terminal: '终端命令执行',
  execute_code: '代码执行',
  write_file: '文件写入',
  patch: '文件修改',
  delete_file: '文件删除',
  read_file: '文件读取',
};

export function AcpApprovalModal({ request, onApprove, onReject, onApproveAlways, onRejectAlways, onClose }: AcpApprovalModalProps) {
  const [comment, setComment] = useState('');        // 用户备注（可选）
  const [submitting, setSubmitting] = useState(false); // 提交中状态
  const [result, setResult] = useState<'approve' | 'reject' | 'approve_always' | 'reject_always' | null>(null); // 审批结果

  // 请求变化时重置状态
  useEffect(() => {
    setComment('');
    setSubmitting(false);
    setResult(null);
  }, [request?.request_id]);

  // 审批完成后自动关闭（延迟1.2秒让用户看到结果反馈）
  useEffect(() => {
    if (result) {
      const timer = setTimeout(() => {
        onClose();
      }, 1200);
      return () => clearTimeout(timer);
    }
  }, [result, onClose]);

  // 处理批准操作
  const handleApprove = useCallback(() => {
    if (!request || submitting) return;
    setSubmitting(true);
    setResult('approve');
    onApprove(request.request_id, comment);
  }, [request, submitting, comment, onApprove]);

  // 处理拒绝操作
  const handleReject = useCallback(() => {
    if (!request || submitting) return;
    setSubmitting(true);
    setResult('reject');
    onReject(request.request_id, comment);
  }, [request, submitting, comment, onReject]);

  // borrow-list #4「总是允许」：批准并落永久允许清单（同命令下次零打扰放行）
  const handleApproveAlways = useCallback(() => {
    if (!request || submitting || !onApproveAlways) return;
    setSubmitting(true);
    setResult('approve_always');
    onApproveAlways(request.request_id, comment);
  }, [request, submitting, comment, onApproveAlways]);

  // borrow-list #4「永不允许」：拒绝并落 deny 清单（同命令下次直接拒，永不弹窗）
  const handleRejectAlways = useCallback(() => {
    if (!request || submitting || !onRejectAlways) return;
    setSubmitting(true);
    setResult('reject_always');
    onRejectAlways(request.request_id, comment);
  }, [request, submitting, comment, onRejectAlways]);

  // ESC键关闭（仅在提交前有效）
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    if (request) {
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }
  }, [request, submitting, onClose]);

  // 无请求时不渲染
  if (!request) return null;

  const riskConfig = RISK_CONFIG[request.risk_level] || RISK_CONFIG.medium;
  const toolLabel = TOOL_LABELS[request.tool_name] || request.tool_name;
  // 风险步 Allow/Skip（openSkydive Top3-①）：同一弹窗两路语义——Allow 执行 / Skip 跳过
  const isRiskStep = !!request.risk_step;
  const approveLabel = isRiskStep ? 'Allow 执行' : '批准';
  const rejectLabel = isRiskStep ? 'Skip 跳过' : '拒绝';
  // 「总是允许/永不允许」只在 ACP session/request_permission 流程展示
  // （该流程选项回包落按用户级 floors 清单；旧 human.approval.required 无持久化）
  const showAlways = !!request.supports_always && !!onApproveAlways && !!onRejectAlways;
  // 2026-12-05 长命令折叠根修：codex execute 的 tool_name=整条 heredoc 命令，
  // 整段塞单行 chip 会撑爆弹窗（批准/拒绝按钮被顶出屏幕看不全）——
  // chip 只显首行，完整命令进下方滚动预览，弹窗高度锁 viewport。
  const isLongTool = request.tool_name.length > 48 || request.tool_name.includes('\n');
  const toolLabelShort = TOOL_LABELS[request.tool_name]
    || (isLongTool ? `${request.tool_name.split('\n')[0].slice(0, 42)}…` : request.tool_name);

  return (
    // 遮罩层 — 半透明黑色背景，点击不关闭（审批必须显式操作）
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      {/* 弹窗主体 */}
      <div className="relative w-full max-w-md mx-4 bg-card border border-border rounded-2xl shadow-overlay overflow-hidden anim-spring-in max-h-[85vh] flex flex-col">

        {/* ── 顶部风险标识条 ── */}
        <div className={`flex items-center gap-2 px-5 py-3 ${riskConfig.bgColor} border-b ${riskConfig.borderColor}`}>
          <Shield className={`w-4 h-4 ${riskConfig.color}`} />
          <span className={`text-sm font-semibold ${riskConfig.color}`}>
            {isRiskStep ? '风险步确认（Allow/Skip）' : '安全审批'} · {riskConfig.label}
          </span>
          <span className="ml-auto text-xs text-muted-foreground font-mono">
            {request.request_id}
          </span>
        </div>

        {/* ── 内容区域（超长滚动，头部/按钮钉住） ── */}
        <div className="px-5 py-4 space-y-4 flex-1 min-h-0 overflow-y-auto">

          {/* 审批结果反馈（提交后显示） */}
          {result && (
            <div className={`flex flex-col items-center gap-3 py-6 ${result === 'approve' || result === 'approve_always' ? 'text-success' : 'text-destructive'}`}>
              {result === 'approve' || result === 'approve_always' ? (
                <CheckCircle className="w-12 h-12" />
              ) : (
                <XCircle className="w-12 h-12" />
              )}
              <span className="text-lg font-semibold">
                {result === 'approve' ? (isRiskStep ? '已 Allow：执行这一步' : '已批准')
                  : result === 'approve_always' ? '已批准 · 总是允许（下次不再询问）'
                  : result === 'reject_always' ? '已拒绝 · 永不允许（下次直接拒绝）'
                  : (isRiskStep ? '已 Skip：跳过这一步（agent 继续其余步骤）' : '已拒绝')}
              </span>
            </div>
          )}

          {/* 审批表单（提交前显示） */}
          {!result && (
            <>
              {/* 工具名称（chip 截断；长命令全量在下方滚动预览） */}
              <div className="flex items-center gap-3 min-w-0">
                <span className="text-xs text-muted-foreground w-16 shrink-0">工具</span>
                <span className="text-sm font-medium bg-muted px-2.5 py-1 rounded-md truncate min-w-0" title={request.tool_name}>
                  {toolLabelShort}
                </span>
              </div>
              {isLongTool && (
                <pre className="text-xs font-mono bg-surface-low border border-border rounded-lg p-3 max-h-44 overflow-auto whitespace-pre-wrap break-all leading-relaxed">
                  {request.tool_name}
                </pre>
              )}

              {/* 风险等级 */}
              <div className="flex items-center gap-3">
                <span className="text-xs text-muted-foreground w-16 shrink-0">风险</span>
                <span className={`text-sm font-medium px-2.5 py-1 rounded-md ${riskConfig.bgColor} ${riskConfig.color}`}>
                  {riskConfig.label}
                </span>
              </div>

              {/* 操作描述 */}
              <div className="space-y-1.5">
                <span className="text-xs text-muted-foreground">操作说明</span>
                <div className="text-sm bg-surface-low border border-border rounded-lg p-3 leading-relaxed max-h-44 overflow-y-auto whitespace-pre-wrap break-words">
                  {request.description || '（无详细说明）'}
                </div>
              </div>

              {/* 高风险警告 */}
              {request.risk_level === 'high' && (
                <div className="flex items-start gap-2 text-xs text-warning dark:text-warning bg-warning/10 border border-warning/20 rounded-lg px-3 py-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>此操作风险较高，请仔细确认后再批准。拒绝后Agent将跳过此操作。</span>
                </div>
              )}

              {/* 用户备注（可选） */}
              <div className="space-y-1.5">
                <span className="text-xs text-muted-foreground">备注（可选）</span>
                <textarea
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="输入审批备注..."
                  rows={2}
                  className="w-full text-sm bg-surface-low border border-border rounded-lg px-3 py-2 outline-none focus:border-primary/50 resize-none transition-colors"
                />
              </div>
            </>
          )}
        </div>

        {/* ── 底部操作按钮（提交前显示）：记忆行（总是允许/永不允许）+ 主行（拒绝/批准） ── */}
        {!result && (
          <div className="px-5 py-4 border-t border-border bg-surface-low space-y-2">
            {showAlways && (
              <>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleRejectAlways}
                    disabled={submitting}
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-destructive/30 bg-card text-destructive hover:bg-destructive/10 disabled:opacity-50 transition-all"
                    title="拒绝并记住：此类命令以后一律直接拒绝，不再弹窗"
                  >
                    <ShieldOff className="w-3.5 h-3.5" strokeWidth={1.5} />
                    永不允许
                  </button>
                  <button
                    onClick={handleApproveAlways}
                    disabled={submitting}
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-success/30 bg-card text-success dark:text-success hover:bg-success/10 disabled:opacity-50 transition-all"
                    title="批准并记住：同命令以后直接放行，不再弹窗"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.5} />
                    总是允许
                  </button>
                </div>
                <p className="text-label-sm text-muted-foreground text-center leading-relaxed">
                  总是允许＝同命令下次直接放行；永不允许＝同命令下次直接拒绝（写入你的审批底线清单）
                </p>
              </>
            )}
            <div className="flex items-center gap-3">
              <button
                onClick={handleReject}
                disabled={submitting}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium border border-border bg-card hover:bg-destructive/10 hover:text-destructive hover:border-destructive/30 disabled:opacity-50 transition-all"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <XCircle className="w-4 h-4" />
                )}
                {rejectLabel}
              </button>
              <button
                onClick={handleApprove}
                disabled={submitting}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 transition-all"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <CheckCircle className="w-4 h-4" />
                )}
                {approveLabel}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
