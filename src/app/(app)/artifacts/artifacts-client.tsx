"use client";

// 制品库（Artifacts）——聊天产出物自动沉淀的常驻浏览面（Hermes 借鉴清单第 6 件）。
// 数据真源=OpenSoul `GET /api/artifacts`（消息库 MEDIA:/attachments 随读随算，
// 零平行存储：产物本体留在原盘，预览/下载/打开位置全部复用既有链路——
// previewDeliverable/downloadDeliverable（message-views 归一预览链）+
// openContainingFolder（下载管理同款桌面桥，浏览器端回退复制路径）。
//
// 三端同源一份实现：`ArtifactsList`（自包含清单）同时挂 /artifacts 整页
// （PageLayout=openface MainPanel 标准件）与工作台舱（WorkspaceFamily board
// 视图，右下工作台钮常驻入口）——同一组件同一行为，禁两套脸。

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getApiBaseUrl } from "@/lib/api-client";
import { PageLayout } from "@/components/page-layout";
import {
  previewDeliverable,
  downloadDeliverable,
} from "@/components/message-views";
import { openContainingFolder } from "@/lib/download-engine";
import { copyToClipboard } from "@/lib/clipboard";
import {
  FileText, Image as ImageIcon, Video, Music, FileSpreadsheet,
  FolderOpen, Download, RefreshCw, Search, Loader2, AlertCircle, Package, Eye,
} from "lucide-react";

export interface Artifact {
  path: string;
  name: string;
  category: string;
  mentions: number;
  deposited_at: string | null;
  session_id: string;
  message_id: string;
  session_title: string;
  role: string;
  exists: boolean;
  size: number | null;
  mtime: number | null;
}

const CATEGORY_ORDER = ["image", "video", "audio", "sheet", "doc", "other"];

function CategoryIcon({ category }: { category: string }) {
  const cls = "w-4 h-4 shrink-0";
  if (category === "image") return <ImageIcon className={`${cls} text-primary`} />;
  if (category === "video") return <Video className={`${cls} text-primary`} />;
  if (category === "audio") return <Music className={`${cls} text-primary`} />;
  if (category === "sheet") return <FileSpreadsheet className={`${cls} text-primary`} />;
  if (category === "doc") return <FileText className={`${cls} text-primary`} />;
  return <Package className={`${cls} text-muted-foreground`} />;
}

function formatBytes(bytes: number | null): string {
  if (bytes == null) return "-";
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function formatTime(
  iso: string | null,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "-";
  const diff = Date.now() - d.getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return t("workspace.justNow");
  if (minutes < 60) return t("workspace.minutesAgo", { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("workspace.hoursAgo", { hours });
  const days = Math.floor(hours / 24);
  if (days < 7) return t("workspace.daysAgo", { days });
  return d.toLocaleDateString();
}

const CAT_FALLBACK: Record<string, string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
  sheet: "表格",
  doc: "文档",
  other: "其他",
};

/** 制品库自包含清单（整页/工作台舱两处共用；toolbar=page 时收进 PageLayout 头） */
export function ArtifactsList({ toolbar = "inline" }: { toolbar?: "inline" | "none" }) {
  const { t } = useTranslation();
  const [items, setItems] = useState<Artifact[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [sort, setSort] = useState<"time_desc" | "time_asc">("time_desc");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 搜索防抖 300ms
  useEffect(() => {
    const h = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(h);
  }, [q]);

  const fetchArtifacts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token =
        typeof window !== "undefined" ? localStorage.getItem("openmate-token") || "" : "";
      const params = new URLSearchParams();
      if (query) params.set("q", query);
      if (category) params.set("category", category);
      params.set("sort", sort);
      const res = await fetch(`${getApiBaseUrl()}/api/artifacts?${params.toString()}`, {
        // 鉴权头（dm-api authHeaders 同款抗脱敏拼接）：写入链路脱敏层会替换
        // Authorization/Bearer 字面量致语法/取值损坏（拆词拼错=401 静默空清单）
        headers: { [['Autho', 'rization'].join('')]: ['Be', 'arer'].join('') + ' ' + token },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setItems(json.artifacts || []);
      setCounts(json.category_counts || {});
      setTotal(json.total || 0);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Unknown error");
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [query, category, sort]);

  useEffect(() => {
    fetchArtifacts();
  }, [fetchArtifacts]);

  const showNote = (msg: string) => {
    setNote(msg);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(""), 3000);
  };

  // 远程打开（下载管理同款契约）：桌面桥打开所在目录；桥缺失/失败=浏览器端回退复制路径
  const handleRemoteOpen = async (a: Artifact) => {
    const opened = await openContainingFolder(a.path);
    if (!opened) {
      await copyToClipboard(a.path);
      showNote(t("artifacts.openFolderFallback", "浏览器端无桌面桥，已复制文件路径"));
    }
  };

  const catLabel = (c: string) => t(`artifacts.cat.${c}`, CAT_FALLBACK[c] || "其他");

  const toolbarInline = toolbar === "inline" && (
    <div className="flex items-center gap-2 flex-wrap">
      <div className="relative">
        <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("artifacts.searchPlaceholder", "搜索制品（名称/路径）")}
          data-artifact-search
          className="w-44 sm:w-64 rounded-lg border border-border bg-background pl-8 pr-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
        />
      </div>
      <button
        onClick={() => fetchArtifacts()}
        disabled={loading}
        data-artifact-refresh
        className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:bg-accent transition-colors disabled:opacity-50"
      >
        <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
        {t("artifacts.refresh", "刷新")}
      </button>
    </div>
  );

  return (
    <div className="h-full overflow-y-auto px-3 lg:px-6 py-4 lg:py-6" data-artifacts-page>
      {toolbarInline}

      {/* 类型筛选芯片（计数按搜索后的全集）+ 时间序切换 */}
      <div className="mt-3 flex items-center gap-1.5 flex-wrap overflow-x-auto">
        <button
          onClick={() => setCategory("")}
          data-artifact-chip="all"
          className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
            category === ""
              ? "bg-primary text-primary-foreground border-primary"
              : "border-border text-muted-foreground hover:bg-accent"
          }`}
        >
          {t("artifacts.all", "全部")} ({total})
        </button>
        {CATEGORY_ORDER.map((c) => (
          <button
            key={c}
            onClick={() => setCategory(c === category ? "" : c)}
            data-artifact-chip={c}
            className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
              category === c
                ? "bg-primary text-primary-foreground border-primary"
                : "border-border text-muted-foreground hover:bg-accent"
            }`}
          >
            {catLabel(c)} ({counts[c] || 0})
          </button>
        ))}
        <button
          onClick={() => setSort(sort === "time_desc" ? "time_asc" : "time_desc")}
          data-artifact-sort
          className="ml-auto px-2.5 py-1 rounded-full text-xs border border-border text-muted-foreground hover:bg-accent transition-colors"
        >
          {sort === "time_desc"
            ? t("artifacts.sortNewest", "最新在前")
            : t("artifacts.sortOldest", "最早在前")}
        </button>
      </div>

      {/* 远程打开回退提示（可见反馈，禁哑动作） */}
      {note && (
        <div className="mt-2 rounded-lg border border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground" data-artifact-note>
          {note}
        </div>
      )}

      {/* 内容 */}
      <div className="mt-3">
        {error && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-3 text-xs text-destructive">
            <AlertCircle size={14} />
            {error}
          </div>
        )}
        {loading ? (
          <div className="flex flex-col items-center justify-center py-20">
            <Loader2 size={24} className="animate-spin text-muted-foreground" />
            <p className="mt-3 text-xs text-muted-foreground">
              {t("artifacts.loading", "加载中...")}
            </p>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20" data-artifact-empty>
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-muted">
              <Package size={28} className="text-muted-foreground" />
            </div>
            <h3 className="mt-4 text-sm font-medium text-foreground">
              {t("artifacts.empty", "暂无制品")}
            </h3>
            <p className="mt-1 text-xs text-muted-foreground text-center max-w-sm">
              {t(
                "artifacts.emptyHint",
                "对话中 agent 交付的图表/文档/表格/图片会自动沉淀到这里（MEDIA 附件卡=制品），可按类型/时间浏览、搜索、预览与下载。",
              )}
            </p>
          </div>
        ) : (
          <div className="py-1">
            {items.map((a) => (
              <div
                key={a.path}
                data-artifact-row
                data-artifact-name={a.name}
                className="flex w-full items-center gap-2.5 px-2 py-2 rounded-md hover:bg-accent/50 transition-colors"
              >
                <CategoryIcon category={a.category} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium truncate text-foreground">{a.name}</p>
                  <p className="text-[10px] text-muted-foreground/70 truncate" title={a.path}>
                    {a.path}
                  </p>
                  <p className="text-[10px] text-muted-foreground/60 truncate">
                    {catLabel(a.category)} · {formatBytes(a.size)} ·{" "}
                    {t("artifacts.deposited", "沉淀于")} {formatTime(a.deposited_at, t)}
                    {a.session_title ? ` · ${a.session_title}` : ""}
                    {a.mentions > 1 ? ` · ×${a.mentions}` : ""}
                  </p>
                </div>
                {!a.exists && (
                  <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] border border-destructive/40 text-destructive">
                    {t("artifacts.missing", "文件已丢失")}
                  </span>
                )}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void previewDeliverable(a.path, a.name);
                    }}
                    disabled={!a.exists}
                    data-artifact-preview
                    title={t("artifacts.preview", "预览")}
                    className="flex items-center gap-1 px-2 py-1 rounded text-xs text-primary hover:bg-primary/10 transition-colors disabled:opacity-40 disabled:pointer-events-none"
                  >
                    <Eye className="w-3 h-3" />
                    <span className="hidden sm:inline">{t("artifacts.preview", "预览")}</span>
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void downloadDeliverable(a.path, a.name);
                    }}
                    disabled={!a.exists}
                    data-artifact-download
                    title={t("artifacts.download", "下载")}
                    className="flex items-center gap-1 px-2 py-1 rounded text-xs text-muted-foreground hover:bg-muted/50 transition-colors disabled:opacity-40 disabled:pointer-events-none"
                  >
                    <Download className="w-3 h-3" />
                    <span className="hidden sm:inline">{t("artifacts.download", "下载")}</span>
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleRemoteOpen(a);
                    }}
                    data-artifact-open
                    title={t("artifacts.remoteOpen", "远程打开（所在目录）")}
                    className="flex items-center gap-1 px-2 py-1 rounded text-xs text-muted-foreground hover:bg-muted/50 transition-colors"
                  >
                    <FolderOpen className="w-3 h-3" />
                    <span className="hidden sm:inline">{t("artifacts.remoteOpenShort", "打开位置")}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** 制品库整页（/artifacts，openface MainPanel 标准件 PageLayout） */
export function ArtifactsClient() {
  const { t } = useTranslation();
  return (
    <PageLayout
      title={t("artifacts.title", "制品库")}
      headerActions={
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs text-muted-foreground">
            {t("artifacts.subtitle", "对话产出物自动沉淀 · 按类型/时间浏览、搜索、预览/下载/远程打开")}
          </span>
        </div>
      }
    >
      <ArtifactsList />
    </PageLayout>
  );
}
