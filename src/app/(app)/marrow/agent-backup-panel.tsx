"use client";
// 智能体备份与迁移 · 髓工作台面板（2026-12-10）。
//
// 局=openface 三栏标准：左分类（工作台 LeftPanel 挂）/ 主内容 / 右摘要字段表。
// 数据链全走 OpenMate 自有 /api/agent-backup/*（真实库：opensoul.db + ~/.hermes/soulmate）。
// 恢复=两段式（览签发一次性 confirm_token → execute 认票），同名冲突先提示再定策略；
// 恢复前自动快照，误操作一键回滚（快照=整表复原，幂等）。坏文件报错显式展示，禁静默吞。
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DatabaseBackup, Download, Upload, CloudUpload, Link2, RotateCcw, Loader2,
  CheckCircle2, XCircle, FileJson, Save, AlertTriangle,
} from "lucide-react";
import { useTranslation } from "react-i18next";

interface Manifest {
  format: string;
  version: number;
  kind: "export" | "snapshot";
  restore_mode: "scope" | "full-table";
  backup_id: string;
  created_at: string;
  created_at_epoch: number;
  scope: { type: "agent" | "session"; agent_id?: string; session_id?: string };
  counts: Record<string, number>;
  components: Array<{ key: string; kind: string; rows: number; bytes: number; sha256: string; source_missing?: boolean }>;
  payload_sha256: string;
  source: { host: string; opensoul_db: string };
  undo_of?: string;
}

interface BundleSummary { name: string; size: number; mtime: number; manifest: Manifest }
interface ConflictItem {
  session_id: string; bundle_title: string; conflict: "same-id" | "same-title";
  local_session_id: string; local_title: string;
}
interface PreviewResult {
  manifest: Manifest; conflicts: ConflictItem[]; session_ids: string[];
  confirm_token: string; name: string;
}

type Msg = { type: "ok" | "err"; text: string } | null;

async function api(path: string, init?: RequestInit): Promise<any> {
  const r = await fetch(path, init);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.detail || `${r.status}`);
  return data;
}

export function AgentBackupPanel() {
  const { t } = useTranslation();
  const [bundles, setBundles] = useState<BundleSummary[]>([]);
  const [snapshots, setSnapshots] = useState<BundleSummary[]>([]);
  const [agents, setAgents] = useState<Array<{ agent_id: string; sessions: number; messages: number }>>([]);
  const [sessions, setSessions] = useState<Array<{ id: string; title: string; message_count: number }>>([]);
  const [scopeType, setScopeType] = useState<"agent" | "session">("agent");
  const [agentId, setAgentId] = useState<string>("");
  const [sessionId, setSessionId] = useState<string>("");
  const [selected, setSelected] = useState<Manifest | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [policy, setPolicy] = useState<"skip" | "overwrite">("skip");
  const [pullUrl, setPullUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  const showMsg = useCallback((type: "ok" | "err", text: string) => {
    setMsg({ type, text });
    setTimeout(() => setMsg(null), 6000);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const d = await api("/api/agent-backup");
      setBundles(d.bundles || []);
      setSnapshots(d.snapshots || []);
      setAgents(d.agents || []);
      if (!agentId && (d.agents || []).length > 0) setAgentId(d.agents[0].agent_id);
    } catch (e) {
      showMsg("err", e instanceof Error ? e.message : String(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    if (scopeType !== "session" || !agentId) { setSessions([]); return; }
    let alive = true;
    (async () => {
      try {
        const d = await api(`/api/agent-backup?agent_id=${encodeURIComponent(agentId)}`, { method: "PUT" });
        if (alive) {
          setSessions(d.sessions || []);
          setSessionId((d.sessions || [])[0]?.id || "");
        }
      } catch { if (alive) setSessions([]); }
    })();
    return () => { alive = false; };
  }, [scopeType, agentId]);

  const handleExport = useCallback(async () => {
    setBusy("export");
    try {
      const body = scopeType === "session"
        ? { scope_type: "session", session_id: sessionId }
        : { scope_type: "agent", agent_id: agentId };
      const d = await api("/api/agent-backup", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      showMsg("ok", `${t("agentBackup.exportDone", "导出完成")}: ${d.file.name}（${t("agentBackup.sessions", "会话")} ${d.manifest.counts.sessions} / ${t("agentBackup.messages", "消息")} ${d.manifest.counts.messages}）`);
      await refresh();
      setSelected(d.manifest);
    } catch (e) {
      showMsg("err", `${t("agentBackup.exportFailed", "导出失败")}: ${e instanceof Error ? e.message : String(e)}`);
    }
    setBusy(null);
  }, [scopeType, sessionId, agentId, refresh, showMsg, t]);

  const ingestFile = useCallback(async (file: File) => {
    setBusy("preview");
    try {
      const content = await file.text();
      const d = await api("/api/agent-backup/import/preview", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content, name: file.name }),
      });
      setPreview(d as PreviewResult);
      setSelected(d.manifest);
      showMsg("ok", `${t("agentBackup.previewReady", "已读取备份文件，请确认恢复范围与同名冲突")}`);
    } catch (e) {
      setPreview(null);
      showMsg("err", `${t("agentBackup.previewFailed", "备份文件读取失败")}: ${e instanceof Error ? e.message : String(e)}`);
    }
    setBusy(null);
  }, [showMsg, t]);

  const handlePull = useCallback(async () => {
    if (!pullUrl.trim()) return;
    setBusy("pull");
    try {
      const d = await api("/api/agent-backup/import/preview", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: pullUrl.trim() }),
      });
      setPreview(d as PreviewResult);
      setSelected(d.manifest);
      showMsg("ok", t("agentBackup.pullReady", "已从 URL 拉取备份文件，请确认后恢复"));
    } catch (e) {
      setPreview(null);
      showMsg("err", `${t("agentBackup.pullFailed", "拉取失败")}: ${e instanceof Error ? e.message : String(e)}`);
    }
    setBusy(null);
  }, [pullUrl, showMsg, t]);

  const handleRestore = useCallback(async () => {
    if (!preview?.confirm_token) return;
    setBusy("restore");
    try {
      const d = await api("/api/agent-backup/import/execute", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm_token: preview.confirm_token, conflict_policy: policy }),
      });
      showMsg("ok", `${t("agentBackup.restoreDone", "恢复完成")}（${t("agentBackup.snapshotSaved", "已自动快照，可一键撤销")}: ${d.result.snapshot_id}）`);
      setPreview(null);
      await refresh();
    } catch (e) {
      showMsg("err", `${t("agentBackup.restoreFailed", "恢复失败")}: ${e instanceof Error ? e.message : String(e)}`);
    }
    setBusy(null);
  }, [preview, policy, refresh, showMsg, t]);

  const handlePush = useCallback(async (name: string) => {
    setBusy(`push:${name}`);
    try {
      const d = await api("/api/agent-backup/push", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
      });
      showMsg("ok", `${t("agentBackup.pushDone", "已上传 climbing.top")}: ${d.url}`);
    } catch (e) {
      showMsg("err", `${t("agentBackup.pushFailed", "上传失败")}: ${e instanceof Error ? e.message : String(e)}`);
    }
    setBusy(null);
  }, [showMsg, t]);

  const handleRollback = useCallback(async (snapshotId: string) => {
    if (!window.confirm(`${t("agentBackup.rollbackConfirm", "确认回滚到恢复前的快照")}「${snapshotId}」？`)) return;
    setBusy("rollback");
    try {
      const p = await api("/api/agent-backup/rollback/preview", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ snapshot_id: snapshotId }),
      });
      await api("/api/agent-backup/rollback/execute", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm_token: p.confirm_token }),
      });
      showMsg("ok", t("agentBackup.rollbackDone", "已回滚到恢复前状态"));
      await refresh();
    } catch (e) {
      showMsg("err", `${t("agentBackup.rollbackFailed", "回滚失败")}: ${e instanceof Error ? e.message : String(e)}`);
    }
    setBusy(null);
  }, [refresh, showMsg, t]);

  const latestSnapshot = snapshots[0] || null;

  const summaryRows = useMemo<Array<{ label: string; value: string }>>(() => {
    if (!selected) return [];
    const scope = selected.scope.type === "session"
      ? `${t("agentBackup.session", "会话")} ${selected.scope.session_id || ""}`
      : `${t("agentBackup.agent", "智能体")} ${selected.scope.agent_id || ""}`;
    return [
      { label: t("agentBackup.fieldName", "名称"), value: `${selected.backup_id}.json` },
      { label: t("agentBackup.fieldKind", "类型"), value: selected.kind === "snapshot" ? t("agentBackup.kindSnapshot", "恢复前快照") : t("agentBackup.kindExport", "导出备份") },
      { label: t("agentBackup.fieldScope", "范围"), value: scope },
      { label: t("agentBackup.fieldCreatedAt", "创建时间"), value: selected.created_at },
      { label: t("agentBackup.fieldSessions", "会话数"), value: String(selected.counts.sessions ?? 0) },
      { label: t("agentBackup.fieldMessages", "消息数"), value: String(selected.counts.messages ?? 0) },
      { label: t("agentBackup.fieldCheckpoints", "检查点"), value: String(selected.counts.checkpoints ?? 0) },
      { label: t("agentBackup.fieldMemories", "记忆"), value: String(selected.counts.memories ?? 0) },
      { label: t("agentBackup.fieldExperiences", "体验"), value: String(selected.counts.experiences ?? 0) },
      { label: t("agentBackup.fieldPreferences", "偏好"), value: String(selected.counts.preferences ?? 0) },
      { label: t("agentBackup.fieldConfig", "配置版本"), value: String(selected.counts.config ?? 0) },
      { label: t("agentBackup.fieldComponents", "组件数"), value: String(selected.components.length) },
      { label: t("agentBackup.fieldChecksum", "payload 校验"), value: selected.payload_sha256.slice(0, 16) + "…" },
      { label: t("agentBackup.fieldSource", "数据源"), value: `${selected.source.host} · ${selected.source.opensoul_db}` },
      ...(selected.undo_of ? [{ label: t("agentBackup.fieldUndoOf", "撤销对象"), value: selected.undo_of }] : []),
    ];
  }, [selected, t]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_20rem] gap-3 lg:gap-4">
      {/* 主内容 */}
      <div className="min-w-0 space-y-3 lg:space-y-4">
        {msg && (
          <div className={msg.type === "ok"
            ? "flex items-center gap-2 p-3 rounded-lg border border-green-500/30 bg-green-500/10 text-green-400 text-xs lg:text-sm"
            : "flex items-center gap-2 p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-red-400 text-xs lg:text-sm"}>
            {msg.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <XCircle className="w-4 h-4 shrink-0" />}
            <span className="break-all">{msg.text}</span>
          </div>
        )}

        {/* ① 导出 */}
        <div className="p-3 lg:p-4 rounded-xl border border-border bg-card space-y-3">
          <div className="flex items-center gap-2">
            <DatabaseBackup className="w-4 h-4 text-primary" />
            <h3 className="text-xs lg:text-sm font-semibold text-foreground">{t("agentBackup.exportTitle", "导出智能体 / 会话")}</h3>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("agentBackup.exportDesc", "把一个智能体或会话的 SoulMate 会话历史 + 记忆 + 配置打成单文件（.json 带 manifest 与逐件校验）")}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 lg:gap-3">
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">{t("agentBackup.scopeType", "范围类型")}</label>
              <select value={scopeType} onChange={(e) => setScopeType(e.target.value as "agent" | "session")}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs lg:text-sm">
                <option value="agent">{t("agentBackup.agent", "智能体")}</option>
                <option value="session">{t("agentBackup.session", "会话")}</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">{t("agentBackup.agent", "智能体")}</label>
              <select value={agentId} onChange={(e) => setAgentId(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs lg:text-sm">
                {agents.map((a) => (
                  <option key={a.agent_id} value={a.agent_id}>{a.agent_id}（{t("agentBackup.sessions", "会话")} {a.sessions} · {t("agentBackup.messages", "消息")} {a.messages}）</option>
                ))}
              </select>
            </div>
            {scopeType === "session" && (
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">{t("agentBackup.session", "会话")}</label>
                <select value={sessionId} onChange={(e) => setSessionId(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs lg:text-sm">
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>{s.title || s.id}（{s.message_count}）</option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <button onClick={handleExport} disabled={busy !== null || (scopeType === "session" && !sessionId) || (scopeType === "agent" && !agentId)}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs lg:text-sm font-medium hover:opacity-90 disabled:opacity-40">
            {busy === "export" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            {t("agentBackup.exportBtn", "导出备份")}
          </button>
        </div>

        {/* ② 份文件（持久化产物必有浏览入口） */}
        <div className="p-3 lg:p-4 rounded-xl border border-border bg-card space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs lg:text-sm font-semibold text-foreground">{t("agentBackup.bundleList", "备份文件")}</h3>
            <button onClick={refresh} className="p-1.5 rounded-md hover:bg-accent text-muted-foreground hover:text-foreground" title={t("common.refresh", "刷新")}>
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
          {bundles.length === 0 && (
            <div className="text-center py-6 text-muted-foreground text-xs lg:text-sm">{t("agentBackup.noBundles", "暂无备份文件")}</div>
          )}
          {bundles.map((b) => (
            <div key={b.name}
              onClick={() => setSelected(b.manifest)}
              className={`p-3 rounded-lg border cursor-pointer transition-colors ${selected?.backup_id === b.manifest.backup_id ? "border-primary/50 bg-accent/40" : "border-border hover:border-primary/30"}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <FileJson className="w-4 h-4 text-purple-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-xs lg:text-sm font-medium text-foreground truncate">{b.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {b.manifest.created_at} · {b.manifest.counts.sessions ?? 0} {t("agentBackup.sessions", "会话")} · {b.manifest.counts.messages ?? 0} {t("agentBackup.messages", "消息")}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <a href={`/api/agent-backup/download?name=${encodeURIComponent(b.name)}`}
                    className="flex items-center gap-1 px-2 py-1 rounded-md text-xs bg-blue-500/10 text-blue-400 hover:bg-blue-500/20">
                    <Download className="w-3 h-3" />{t("common.download", "下载")}
                  </a>
                  <button onClick={() => handlePush(b.name)} disabled={busy !== null}
                    className="flex items-center gap-1 px-2 py-1 rounded-md text-xs bg-cyan-500/10 text-cyan-400 hover:bg-cyan-500/20 disabled:opacity-40">
                    {busy === `push:${b.name}` ? <Loader2 className="w-3 h-3 animate-spin" /> : <CloudUpload className="w-3 h-3" />}
                    {t("agentBackup.pushBtn", "上传 climbing.top")}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* ③ 导入 / 恢复（上传 或 从 URL 拉取 → 冲突提示 → 两段式恢复） */}
        <div className="p-3 lg:p-4 rounded-xl border border-border bg-card space-y-3">
          <div className="flex items-center gap-2">
            <Upload className="w-4 h-4 text-green-400" />
            <h3 className="text-xs lg:text-sm font-semibold text-foreground">{t("agentBackup.importTitle", "导入 / 恢复")}</h3>
          </div>
          <div className="flex flex-wrap items-center gap-2 lg:gap-3">
            <label className="flex items-center gap-2 px-4 py-2 rounded-lg bg-green-500/10 text-green-400 text-xs lg:text-sm hover:bg-green-500/20 cursor-pointer">
              <Upload className="w-4 h-4" />
              {busy === "preview" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : t("agentBackup.selectFile", "选择备份文件")}
              <input type="file" accept=".json" className="hidden" disabled={busy !== null}
                onChange={(e) => { const f = e.target.files?.[0]; if (f) ingestFile(f); e.target.value = ""; }} />
            </label>
            <div className="flex items-center gap-2 flex-1 min-w-[240px]">
              <Link2 className="w-4 h-4 text-muted-foreground shrink-0" />
              <input value={pullUrl} onChange={(e) => setPullUrl(e.target.value)}
                placeholder={t("agentBackup.urlPlaceholder", "https://climbing.top/openmate-backups/xxx.json")}
                className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-xs lg:text-sm font-mono" />
              <button onClick={handlePull} disabled={busy !== null || !pullUrl.trim()}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border text-xs lg:text-sm text-foreground hover:bg-muted disabled:opacity-40">
                {busy === "pull" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                {t("agentBackup.pullBtn", "从 URL ")}
              </button>
            </div>
          </div>

          {preview && (
            <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/5 space-y-2">
              <div className="flex items-center gap-2 text-xs lg:text-sm text-amber-400">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{t("agentBackup.conflictTitle", "同名冲突提示")}：{t("agentBackup.conflictCount", "备份内会话")} {preview.session_ids.length} · {t("agentBackup.conflicts", "冲突")} {preview.conflicts.length}</span>
              </div>
              {preview.conflicts.length > 0 && (
                <div className="space-y-1 max-h-32 overflow-y-auto">
                  {preview.conflicts.map((c) => (
                    <div key={`${c.session_id}-${c.local_session_id}`} className="text-xs text-muted-foreground font-mono">
                      {c.conflict === "same-id" ? t("agentBackup.sameId", "同 ID") : t("agentBackup.sameTitle", "同名")}：
                      {c.bundle_title || c.session_id} → 本机「{c.local_title || c.local_session_id}」
                    </div>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3 text-xs lg:text-sm">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="radio" checked={policy === "skip"} onChange={() => setPolicy("skip")} />
                  {t("agentBackup.policySkip", "跳过同名（保留本机）")}
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="radio" checked={policy === "overwrite"} onChange={() => setPolicy("overwrite")} />
                  {t("agentBackup.policyOverwrite", "覆盖同名（以备份为准）")}
                </label>
              </div>
              <div className="flex gap-2 justify-end">
                <button onClick={() => setPreview(null)}
                  className="px-3 py-1.5 rounded-lg border border-border text-xs lg:text-sm text-muted-foreground hover:text-foreground">
                  {t("common.cancel", "取消")}
                </button>
                <button onClick={handleRestore} disabled={busy !== null}
                  className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs lg:text-sm font-medium hover:opacity-90 disabled:opacity-40">
                  {busy === "restore" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                  {t("agentBackup.restoreBtn", "确认恢复")}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* ④ 撤销（恢复前自动快照 → 一键回滚） */}
        <div className="p-3 lg:p-4 rounded-xl border border-border bg-card space-y-2">
          <div className="flex items-center gap-2">
            <RotateCcw className="w-4 h-4 text-amber-400" />
            <h3 className="text-xs lg:text-sm font-semibold text-foreground">{t("agentBackup.undoTitle", "撤销 / 回滚")}</h3>
          </div>
          {latestSnapshot ? (
            <div className="flex items-center justify-between gap-2 p-3 rounded-lg border border-border">
              <div className="min-w-0">
                <div className="text-xs lg:text-sm text-foreground truncate">{latestSnapshot.manifest.backup_id}</div>
                <div className="text-xs text-muted-foreground">
                  {latestSnapshot.manifest.created_at}
                  {latestSnapshot.manifest.undo_of ? ` · ${t("agentBackup.undoOf", "撤销对象")}: ${latestSnapshot.manifest.undo_of}` : ""}
                </div>
              </div>
              <button onClick={() => handleRollback(latestSnapshot.manifest.backup_id)} disabled={busy !== null}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/10 text-amber-400 text-xs lg:text-sm hover:bg-amber-500/20 disabled:opacity-40">
                {busy === "rollback" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                {t("agentBackup.rollbackBtn", "一键回滚")}
              </button>
            </div>
          ) : (
            <div className="text-center py-4 text-muted-foreground text-xs lg:text-sm">
              {t("agentBackup.noSnapshot", "暂无可撤销的恢复记录（恢复前会自动快照）")}
            </div>
          )}
        </div>
      </div>

      {/* 右摘要字段表 */}
      <aside className="lg:sticky lg:top-0 self-start w-full">
        <div className="p-3 lg:p-4 rounded-xl border border-border bg-card">
          <h3 className="text-xs lg:text-sm font-semibold text-foreground mb-2">{t("agentBackup.summaryTitle", "摘要字段")}</h3>
          {selected ? (
            <dl className="divide-y divide-border">
              {summaryRows.map((r) => (
                <div key={r.label} className="flex items-start justify-between gap-3 py-1.5">
                  <dt className="text-xs text-muted-foreground shrink-0">{r.label}</dt>
                  <dd className="text-xs text-foreground text-right font-mono break-all">{r.value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <div className="text-xs text-muted-foreground py-4 text-center">
              {t("agentBackup.summaryEmpty", "选择一个备份文件查看摘要")}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}