"use client";
// 工作区=当前工作目录查看器（2026-11-21 用户拍板定义）：cwd + 文件树 + 文件预览。
// 目录/文件树部分与 /workspace/[id] 详情页共用同一 FileTreeNode（相同 UI 共用同一组件）；
// 文件读写走 tauri-bridge 同一通道（listDir/readFile）。
import { useState, useEffect, useCallback } from "react";
import { cn } from "@/lib/utils";
import type { FileNode } from "@/stores/app-store";
import { listDir, readFile, executeCommand } from "@/lib/tauri-bridge";
import { FolderOpen, File, ChevronRight, ChevronDown, RefreshCw, Loader2 } from "lucide-react";

/** 文件树节点（/workspace/[id] 详情页与右列工作目录查看器共用本体） */
export function FileTreeNode({
  node,
  depth,
  onSelect,
  selected,
}: {
  node: FileNode;
  depth: number;
  onSelect: (path: string) => void;
  selected: string | null;
}) {
  const [expanded, setExpanded] = useState(depth < 2);

  if (node.type === "directory") {
    return (
      <div>
        <button
          onClick={() => setExpanded(!expanded)}
          className={cn(
            "flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors hover:bg-accent",
          )}
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
        >
          {expanded ? (
            <ChevronDown size={12} className="shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight size={12} className="shrink-0 text-muted-foreground" />
          )}
          <FolderOpen size={14} className="shrink-0 text-amber-400" />
          <span className="truncate text-foreground">{node.name}</span>
        </button>
        {expanded &&
          node.children?.map((child) => (
            <FileTreeNode
              key={child.path}
              node={child}
              depth={depth + 1}
              onSelect={onSelect}
              selected={selected}
            />
          ))}
      </div>
    );
  }

  return (
    <button
      onClick={() => onSelect(node.path)}
      className={cn(
        "flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors hover:bg-accent",
        selected === node.path && "bg-[rgba(124,58,237,0.12)] text-[#7c3aed]",
      )}
      style={{ paddingLeft: `${depth * 12 + 24}px` }}
    >
      <File size={14} className="shrink-0 text-muted-foreground" />
      <span className="truncate">{node.name}</span>
    </button>
  );
}

/** 由目录项清单构建两层文件树（workspace-detail 同法；并发拉取+单目录 4s 超时，防单项拖死整树） */
export async function buildFileTree(root: string): Promise<FileNode[]> {
  const withTimeout = (p: Promise<string[]>) =>
    Promise.race([p, new Promise<string[]>((_, rej) => setTimeout(() => rej(new Error("timeout")), 4000))]);
  const entries = (await withTimeout(listDir(root))).filter((e) => !e.startsWith("."));
  const nodes = await Promise.all(
    entries.map(async (entry): Promise<FileNode> => {
      const fullPath = `${root}/${entry}`;
      try {
        const children = await withTimeout(listDir(fullPath));
        return {
          name: entry,
          path: fullPath,
          type: "directory",
          children: children
            .filter((c) => !c.startsWith("."))
            .map((c) => ({ name: c, path: `${fullPath}/${c}`, type: "file" as const })),
        };
      } catch {
        return { name: entry, path: fullPath, type: "file" };
      }
    }),
  );
  return nodes;
}

/**
 * 工作目录查看器（右列「工作区」面板本体）：cwd 行 + 文件树 + 文件预览。
 * cwd=当前工作目录（缺省 ~）；点文件→预览；刷新钮重读目录。
 */
export function WorkingDirViewer({ cwd = "~" }: { cwd?: string }) {
  const [tree, setTree] = useState<FileNode[]>([]);
  const [root, setRoot] = useState(cwd);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string>("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // 当前工作目录=服务端真实 pwd（~ 只作兜底显示，杜绝字面量）
      let dir = cwd;
      if (dir === "~") {
        try {
          dir = (await executeCommand("pwd")).trim() || dir;
        } catch { /* 解析失败保留 ~ */ }
      }
      setRoot(dir);
      setTree(await buildFileTree(dir));
    } catch {
      setTree([]);
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!selectedFile) return;
    setFileContent("读取中…");
    readFile(selectedFile)
      .then(({ content }) => setFileContent(content))
      .catch(() => setFileContent("// 文件读取失败"));
  }, [selectedFile]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* cwd 行：当前工作目录 */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-1.5">
        <FolderOpen size={12} className="shrink-0 text-amber-400" />
        <span className="truncate font-mono text-[10px] text-muted-foreground">{root}</span>
        <button
          onClick={load}
          aria-label="刷新目录"
          title="刷新目录"
          className="ml-auto flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {loading ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
        </button>
      </div>
      {/* 文件树 */}
      <div className="max-h-[45%] shrink-0 overflow-y-auto p-1.5">
        {tree.length === 0 ? (
          <p className="px-2 py-3 text-[10px] text-muted-foreground">{loading ? "目录读取中…" : "目录为空或不可读"}</p>
        ) : (
          tree.map((node) => (
            <FileTreeNode key={node.path} node={node} depth={0} onSelect={setSelectedFile} selected={selectedFile} />
          ))
        )}
      </div>
      {/* 文件预览 */}
      <div className="min-h-0 flex-1 overflow-auto border-t border-border">
        {selectedFile ? (
          <pre className="whitespace-pre-wrap break-all p-2 font-mono text-[10px] leading-relaxed text-foreground">{fileContent}</pre>
        ) : (
          <p className="p-3 text-[10px] text-muted-foreground">点击文件预览内容</p>
        )}
      </div>
    </div>
  );
}
