"use client";
/**
 * 记忆写入审批面板（Hermes 借鉴清单第 13 件）——记忆写入审批门的用户面。
 *
 * 治理总纲（用户定案）：默认自动写+规则自审直拦（过程流水/敏感凭据/编造内容），
 * 仅例外人审（涉敏 PII / 画像·偏好大幅改写 / 规则判不确定）——高频弹窗=审批
 * 轰炸，严禁：弹窗一次只弹一条、可关可后看，其余进队列徽标兜底。
 *
 * - 写入模式开关（自动写入 on/off）：关=人工在环写入全进人审+后台抽取不落库
 * - 待审批单：放行 / 改写后放行 / 拒绝（处置全留痕 memory_audit，归一）
 * - 已拦截面：规则直拦的写入（真拦可见，可复核）
 * - 文件契约：用户画像/偏好/教训/MEMORY.md/LTM 各面「职责·谁有权写·何时进上下文」
 *   + USER.md 用户画像文件（镜像面，读时重生成）
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ShieldCheck, ShieldX, FileEdit, CheckCircle2, XCircle, Loader2,
  RefreshCw, FileText, ScrollText, UserRound, Clock,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getApiBaseUrl } from "@/lib/api-client";

export interface WriteApproval {
  approval_id: string;
  target: string;
  source: string;
  fact_type: string;
  item_key: string;
  content: string;
  final_content: string;
  rule: string;
  reason: string;
  category: string;
  status: string;
  applied: number;
  created_at: number;
}

interface GateConfig {
  auto_write: boolean;
  review_pii: boolean;
  review_profile_rewrite: boolean;
  review_uncertain: boolean;
}

interface ContractEntry {
  file_id: string;
  title: string;
  purpose: string;
  storage: string;
  source_of_truth: string;
  writers: { who: string; how: string; gate: string }[];
  context: { where: string; when: string; budget: number } | null;
  discipline: string;
}

const TARGET_LABEL: Record<string, string> = {
  ltm: "LTM 记忆库",
  profile: "用户画像",
  memory_file: "MEMORY.md",
};

function fmtTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function MemoryApprovalPanel({ onState, onDismissed }: { onState?: (pending: number, autoWrite: boolean) => void; onDismissed?: () => void }) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<WriteApproval[]>([]);
  const [blocked, setBlocked] = useState<{ new_value: string; reason: string; created_at: number }[]>([]);
  const [config, setConfig] = useState<GateConfig | null>(null);
  const [contract, setContract] = useState<ContractEntry[]>([]);
  const [profileFile, setProfileFile] = useState<string>("");
  const [loading, setLoading] = useState(false);
  // 弹窗：一次只弹一条（防审批轰炸）；dismissed=true 后不再自动弹（徽标兜底）
  const [modalIdx, setModalIdx] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [editText, setEditText] = useState("");
  const [noteText, setNoteText] = useState("");
  const [showContract, setShowContract] = useState(false);
  const poppedFor = useRef<string>("");

  const apiBase = getApiBaseUrl();

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [pRes, cRes, bRes] = await Promise.all([
        fetch(`${apiBase}/api/hippo/write-gate/pending?status=pending&limit=50`),
        fetch(`${apiBase}/api/hippo/write-gate/config`),
        fetch(`${apiBase}/api/hippo/ltm/audit/history?event=GATE_REJECT&limit=30`),
      ]);
      const pData = pRes.ok ? await pRes.json() : { approvals: [] };
      const rows: WriteApproval[] = pData.approvals || [];
      setPending(rows);
      if (cRes.ok) {
        const cData = await cRes.json();
        setConfig(cData.config);
      }
      onState?.(rows.length, config?.auto_write ?? true);
      if (bRes.ok) {
        const bData = await bRes.json();
        const hist = (bData.history || []).filter((h: { reason: string }) =>
          (h.reason || "").startsWith("write_gate:"));
        setBlocked(hist);
      }
      // 弹窗只弹最新一条且未被用户关过（防轰炸纪律）
      if (rows.length > 0 && !dismissed && poppedFor.current !== rows[0].approval_id) {
        poppedFor.current = rows[0].approval_id;
        setEditText(rows[0].content);
        setNoteText("");
        setModalIdx(0);
      }
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase, dismissed]);

  useEffect(() => {
    fetchAll();
    const timer = setInterval(fetchAll, 20000);
    return () => clearInterval(timer);
  }, [fetchAll]);

  const fetchContract = useCallback(async () => {
    try {
      const [cRes, pRes] = await Promise.all([
        fetch(`${apiBase}/api/hippo/write-gate/contract`),
        fetch(`${apiBase}/api/hippo/write-gate/profile-file`),
      ]);
      if (cRes.ok) {
        const data = await cRes.json();
        setContract(data.contract || []);
      }
      if (pRes.ok) {
        const data = await pRes.json();
        setProfileFile(data.text || "");
      }
    } catch {
      /* 展示面失败不影响审批主流程 */
    }
  }, [apiBase]);

  useEffect(() => {
    if (showContract) fetchContract();
  }, [showContract, fetchContract]);

  const toggleAutoWrite = async () => {
    if (!config) return;
    const next = !config.auto_write;
    const res = await fetch(`${apiBase}/api/hippo/write-gate/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_write: next }),
    });
    if (res.ok) {
      const data = await res.json();
      setConfig(data.config);
      onState?.(pending.length, data.config.auto_write);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  };

  const decide = async (approval: WriteApproval, verdict: "approve" | "reject", rewrite?: string | null) => {
    const res = await fetch(`${apiBase}/api/hippo/write-gate/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        approval_id: approval.approval_id,
        verdict,
        content: rewrite ?? null,
        note: noteText || "",
      }),
    });
    if (res.ok) {
      setModalIdx(null);
      poppedFor.current = "";
      await fetchAll();
    }
  };

  const modalItem = modalIdx !== null ? pending[modalIdx] : null;

  return (
    <div className="space-y-3 lg:space-y-4" data-approval-panel="memory-write-gate">
      {/* 写入模式开关（自动模式可关：关=全人工） */}
      <div className="rounded-xl border border-border bg-card p-3 lg:p-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck size={16} className="text-emerald-500 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs lg:text-sm font-medium">
              {t("memoryGate.autoWrite", "自动写入")} · {config?.auto_write
                ? t("memoryGate.autoOn", "开（默认自动落库，仅例外人审）")
                : t("memoryGate.autoOff", "关（全部写入进人审）")}
            </div>
            <div className="text-[10px] lg:text-xs text-muted-foreground truncate">
              {t("memoryGate.autoWriteHint", "规则自审直拦：过程流水/敏感凭据/编造内容；仅涉敏/画像改写/判不确定弹确认")}
            </div>
          </div>
        </div>
        <button
          onClick={toggleAutoWrite}
          data-auto-write-toggle={config?.auto_write ? "on" : "off"}
          className={cn(
            "relative w-11 h-6 rounded-full transition-colors shrink-0",
            config?.auto_write ? "bg-emerald-500" : "bg-muted-foreground/40",
          )}
          aria-label={t("memoryGate.autoWrite", "自动写入")}
        >
          <span
            className={cn(
              "absolute top-0.5 w-5 h-5 rounded-full bg-white transition-all",
              config?.auto_write ? "left-[22px]" : "left-0.5",
            )}
          />
        </button>
      </div>

      {/* 待审批队列 */}
      <div className="rounded-xl border border-border bg-card p-3 lg:p-4 space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-xs lg:text-sm font-medium flex items-center gap-1.5">
            <Clock size={14} className="text-amber-500" />
            {t("memoryGate.pendingTitle", "待审批写入")}（{pending.length}）
          </h3>
          <button
            onClick={fetchAll}
            className="flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[10px] lg:text-xs hover:bg-muted transition-colors"
          >
            {loading ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
            {t("common.refresh", "刷新")}
          </button>
        </div>
        {pending.length === 0 ? (
          <div className="text-[10px] lg:text-xs text-muted-foreground py-4 text-center" data-approval-empty="1">
            {t("memoryGate.noPending", "没有待审批写入——默认自动写入按记忆纪律自动落库，仅例外进这里")}
          </div>
        ) : (
          pending.map((a, i) => (
            <div
              key={a.approval_id}
              data-approval-item={a.approval_id}
              className="rounded-lg border border-border p-2 lg:p-3 space-y-1.5"
            >
              <div className="flex items-center gap-2 text-[10px] text-muted-foreground flex-wrap">
                <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600">
                  {TARGET_LABEL[a.target] || a.target}
                </span>
                <span className="font-mono">{a.rule}</span>
                <span>{fmtTime(a.created_at)}</span>
                <span className="truncate">{a.reason}</span>
              </div>
              <p className="text-xs lg:text-sm whitespace-pre-wrap break-words">{a.content}</p>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => { setEditText(a.content); setNoteText(""); setModalIdx(i); }}
                  data-review-btn={a.approval_id}
                  className="flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[10px] lg:text-xs hover:bg-muted transition-colors"
                >
                  <FileEdit size={11} />{t("memoryGate.review", "审批")}
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* 已拦截（规则自审直拦，真拦可见可复核） */}
      <div className="rounded-xl border border-border bg-card p-3 lg:p-4 space-y-2">
        <h3 className="text-xs lg:text-sm font-medium flex items-center gap-1.5">
          <ShieldX size={14} className="text-red-500" />
          {t("memoryGate.blockedTitle", "已拦截（记忆纪律）")}（{blocked.length}）
        </h3>
        {blocked.length === 0 ? (
          <div className="text-[10px] lg:text-xs text-muted-foreground py-2" data-blocked-empty="1">
            {t("memoryGate.noBlocked", "暂无拦截记录")}
          </div>
        ) : (
          <div className="space-y-1.5">
            {blocked.map((b, i) => (
              <div key={i} data-blocked-item={i} className="rounded-lg border border-border/70 p-2 text-[10px] lg:text-xs">
                <div className="font-mono text-red-500/80">{b.reason}</div>
                <div className="text-muted-foreground line-through decoration-red-400/40 line-clamp-2">{b.new_value}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 文件契约 + USER.md */}
      <div className="rounded-xl border border-border bg-card p-3 lg:p-4 space-y-2">
        <button
          onClick={() => setShowContract((v) => !v)}
          data-contract-toggle="1"
          className="flex items-center gap-1.5 text-xs lg:text-sm font-medium w-full text-left"
        >
          <ScrollText size={14} className="text-indigo-500" />
          {t("memoryGate.contractTitle", "记忆文件契约（谁写·何时进上下文）")}
          <span className="ml-auto text-[10px] text-muted-foreground">
            {showContract ? t("common.collapse", "收起") : t("common.expand", "展开")}
          </span>
        </button>
        {showContract && (
          <div className="space-y-2" data-contract-body="1">
            {contract.map((c) => (
              <div key={c.file_id} data-contract-entry={c.file_id} className="rounded-lg border border-border/70 p-2 space-y-1">
                <div className="flex items-center gap-1.5 text-xs lg:text-sm font-medium">
                  {c.file_id === "user_profile" ? <UserRound size={12} className="text-primary" /> : <FileText size={12} className="text-primary" />}
                  {c.title}
                </div>
                <div className="text-[10px] lg:text-xs text-muted-foreground space-y-0.5">
                  <div><b>{t("memoryGate.purpose", "职责")}：</b>{c.purpose}</div>
                  <div><b>{t("memoryGate.writers", "谁有权写")}：</b>
                    {c.writers.map((w) => `${w.who}（${w.how}；${w.gate}）`).join(" / ")}
                  </div>
                  <div><b>{t("memoryGate.context", "何时进上下文")}：</b>
                    {c.context ? `${c.context.where}｜${c.context.when}｜${t("memoryGate.budget", "预算")} ${c.context.budget}` : "—"}
                  </div>
                  <div><b>{t("memoryGate.storage", "存储")}：</b>{c.storage}（{t("memoryGate.sourceOfTruth", "真源")}：{c.source_of_truth}）</div>
                  <div><b>{t("memoryGate.discipline", "写入纪律")}：</b>{c.discipline}</div>
                </div>
              </div>
            ))}
            <div className="rounded-lg border border-border/70 p-2">
              <div className="text-[10px] lg:text-xs font-medium mb-1 flex items-center gap-1.5">
                <UserRound size={12} className="text-primary" />USER.md（{t("memoryGate.profileMirror", "用户画像镜像面，手改无效")}）
              </div>
              <pre className="text-[10px] lg:text-xs text-muted-foreground whitespace-pre-wrap max-h-64 overflow-y-auto rounded bg-muted/30 p-2">{profileFile || "(-)"}</pre>
            </div>
          </div>
        )}
      </div>

      {/* 审批弹窗：一次只弹一条（防审批轰炸），可拒绝/改写后放行/放行 */}
      {modalItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" data-approval-modal="1">
          <div className="w-full max-w-lg rounded-xl border border-border bg-card p-4 space-y-3 shadow-xl">
            <div className="flex items-center gap-2">
              <ShieldCheck size={18} className="text-amber-500" />
              <div>
                <div className="text-sm font-medium">{t("memoryGate.modalTitle", "记忆写入需你确认（例外人审）")}</div>
                <div className="text-[10px] text-muted-foreground">
                  {TARGET_LABEL[modalItem.target] || modalItem.target} · {modalItem.rule} · {fmtTime(modalItem.created_at)}
                </div>
              </div>
            </div>
            <div className="text-[10px] lg:text-xs text-muted-foreground">{modalItem.reason}</div>
            <textarea
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              data-approval-edit="1"
              rows={5}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs lg:text-sm outline-none focus:ring-2 focus:ring-amber-500/20"
            />
            <input
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder={t("memoryGate.notePlaceholder", "备注（可选，落审计）")}
              className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-[10px] lg:text-xs outline-none focus:ring-2 focus:ring-amber-500/20"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                onClick={() => { setModalIdx(null); setDismissed(true); onDismissed?.(); }}
                data-approval-later="1"
                className="rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted transition-colors"
              >
                {t("memoryGate.later", "稍后处理")}
              </button>
              <button
                onClick={() => decide(modalItem, "reject")}
                data-approval-reject="1"
                className="flex items-center gap-1 rounded-lg border border-red-500/40 text-red-500 px-3 py-1.5 text-xs hover:bg-red-500/10 transition-colors"
              >
                <XCircle size={12} />{t("memoryGate.reject", "拒绝")}
              </button>
              <button
                onClick={() => decide(modalItem, "approve", editText === modalItem.content ? null : editText)}
                data-approval-approve="1"
                className="flex items-center gap-1 rounded-lg bg-emerald-500 text-white px-3 py-1.5 text-xs hover:bg-emerald-600 transition-colors"
              >
                <CheckCircle2 size={12} />
                {editText !== modalItem.content
                  ? t("memoryGate.approveRewrite", "改写后放行")
                  : t("memoryGate.approve", "放行")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function MemoryApprovalDetail({ pendingCount, autoWrite }: { pendingCount: number; autoWrite: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3 text-xs lg:text-sm">
      <div className="rounded-lg border border-border p-3 space-y-1">
        <div className="flex items-center gap-1.5 font-medium">
          <ShieldCheck size={13} className="text-emerald-500" />
          {t("memoryGate.gateTitle", "记忆写入审批门")}
        </div>
        <div className="text-muted-foreground text-[10px] lg:text-xs">
          {t("memoryGate.gateDesc", "默认自动写+规则自审直拦（流水/凭据/编造）；仅涉敏/画像改写/判不确定进人审")}
        </div>
      </div>
      <div className="rounded-lg border border-border p-3 space-y-1">
        <div className="text-muted-foreground text-[10px]">{t("memoryGate.autoWrite", "自动写入")}</div>
        <div className={cn("text-xs lg:text-sm font-medium", autoWrite ? "text-emerald-500" : "text-amber-500")}>
          {autoWrite ? t("memoryGate.on", "开") : t("memoryGate.off", "关（全人工）")}
        </div>
        <div className="text-muted-foreground text-[10px]">{t("memoryGate.pendingTitle", "待审批写入")}</div>
        <div className="text-xs lg:text-sm font-medium">{pendingCount}</div>
      </div>
    </div>
  );
}
