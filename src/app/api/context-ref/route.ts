import { NextRequest, NextResponse } from "next/server";
import { readdir, stat, open } from "fs/promises";
import { resolve as resolvePath, join, dirname, basename } from "path";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { MAX_BLOCK_CHARS, MAX_TOTAL_CHARS, MAX_REFS } from "@/lib/context-ref";

/**
 * /api/context-ref —— @ 上下文引用（Hermes 借鉴清单第 5 件）
 *
 * GET  ?action=search&q=<@查询>       → 补全清单（文件/文件夹/URL/git diff）
 * POST { action:'resolve', refs:[…] } → 发送时真实内容提取（文件内容/目录结构/
 *                                       git diff/网页正文；体积上限+截断标注）
 *
 * 安全口径与 /api/file、/api/dir 同源：只准访问 HOME / /tmp / /var 之下。
 * 提取失败显式写进结果（error 块），禁编造内容兜底。
 */

const HOME = process.env.HOME || "/home";
/** 搜索/浏览宇宙根（路径模式可指向任何允许路径） */
const SEARCH_ROOT = HOME;
/** `@diff` 不带路径时的默认仓库根（可 OPENMATE_CONTEXT_ROOT 覆盖） */
const DIFF_ROOT = process.env.OPENMATE_CONTEXT_ROOT || HOME;

function isAllowedPath(p: string): boolean {
  const resolved = resolvePath(p);
  return resolved.startsWith(HOME) || resolved.startsWith("/tmp") || resolved.startsWith("/var");
}

/** 噪声目录：搜索/目录树都跳过（node_modules 一进就淹） */
const JUNK_DIRS = new Set([
  "node_modules", ".git", ".venv", "venv", "__pycache__", ".cache", ".next",
  ".npm", ".local", ".hermes", "dist", "build", "target", ".gradle", ".cargo",
  ".rustup", ".nvm", ".pyenv", ".Trash",
]);

// ── 搜索（补全清单） ────────────────────────────────────────────────

interface SearchItem {
  kind: "file" | "dir" | "url" | "diff";
  /** 选中后写进消息的 token（@ 后的部分） */
  token: string;
  label: string;
  hint: string;
}

function displayHint(abs: string): string {
  return abs.startsWith(HOME) ? `~${abs.slice(HOME.length)}` : abs;
}

async function searchByPath(q: string): Promise<SearchItem[]> {
  const expanded = q.startsWith("~") ? join(HOME, q.slice(1)) : q;
  const slash = expanded.lastIndexOf("/");
  const dirPart = slash <= 0 ? "/" : expanded.slice(0, slash);
  const base = slash < 0 ? "" : expanded.slice(slash + 1);
  const dirAbs = resolvePath(dirPart || "/");
  if (!isAllowedPath(dirAbs)) return [];
  try {
    const entries = await readdir(dirAbs, { withFileTypes: true });
    const baseLower = base.toLowerCase();
    const dirs: SearchItem[] = [];
    const files: SearchItem[] = [];
    for (const e of entries) {
      if (!e.name.toLowerCase().startsWith(baseLower)) continue;
      const abs = join(dirAbs, e.name);
      const item: SearchItem = {
        kind: e.isDirectory() ? "dir" : "file",
        token: abs,
        label: e.isDirectory() ? `${e.name}/` : e.name,
        hint: displayHint(dirAbs),
      };
      (e.isDirectory() ? dirs : files).push(item);
    }
    return [...dirs, ...files].slice(0, 8);
  } catch {
    return [];
  }
}

function searchByName(q: string): Promise<SearchItem[]> {
  // 名搜索=两条腿并行（2026-12-17 生产实证：HOME depth5 约 50 万条目，冷缓存首查
  // 单 find/单 rg 都要 5s+——首查死线 10s+查询 LRU 缓存+首查后台预热遍历（真实
  // 文件系统元数据预热，非假数据）；热缓存 0.3~1.4s。深匹配扫到尾才出线，掐早=空清单。
  //   rg --files 并行遍历找文件 + find -type d 浅层找目录（≤depth3，深层精确查找走路径模式）。
  // rg 不在 PATH 就回退单 find 双类型。
  const cacheKey = q.toLowerCase();
  const cached = nameSearchCache.get(cacheKey);
  if (cached) return Promise.resolve(cached.map((i: SearchItem) => ({ ...i })));
  warmupFsCache();
  const escapeGlob = (s: string) => s.replace(/([\\*?[\]])/g, "\\$1");
  const pattern = `*${escapeGlob(q)}*`;
  const files: SearchItem[] = [];
  const dirs: SearchItem[] = [];
  let pending = 2;
  let done = false;
  return new Promise((resolvePromise) => {
    let rgChild: ChildProcessWithoutNullStreams | null = null;
    let findChild: ChildProcessWithoutNullStreams | null = null;
    const finishOne = () => {
      pending--;
      if (pending <= 0) finish();
    };
    const finish = () => {
      if (done) return;
      done = true;
      try { rgChild?.kill("SIGKILL"); } catch { /* 已退出 */ }
      try { findChild?.kill("SIGKILL"); } catch { /* 已退出 */ }
      const byLen = (a: SearchItem, b: SearchItem) => a.token.length - b.token.length;
      const merged = [...dirs.sort(byLen), ...files.sort(byLen)].slice(0, 8);
      if (nameSearchCache.size > 50) nameSearchCache.clear();
      nameSearchCache.set(cacheKey, merged);
      resolvePromise(merged.map((i) => ({ ...i })));
    };
    const collect = (buf: string, isDir: boolean) => {
      for (const line of buf.split("\n")) {
        if (!line.trim()) continue;
        const abs = line.trim();
        if (abs === SEARCH_ROOT) continue;
        const item: SearchItem = {
          kind: isDir ? "dir" : "file",
          token: abs,
          label: isDir ? `${basename(abs)}/` : basename(abs),
          hint: displayHint(dirname(abs)),
        };
        (isDir ? dirs : files).push(item);
      }
    };
    // ① 文件：rg 并行遍历（隐藏目录仅点开头查询进；噪声目录 globs 排除）
    const rgGlobs: string[] = [];
    for (const j of JUNK_DIRS) rgGlobs.push("-g", `!${j}`);
    if (!q.startsWith(".")) rgGlobs.push("--no-hidden"); else rgGlobs.push("--hidden");
    try {
      rgChild = spawn("rg", ["--files", SEARCH_ROOT, "--iglob", pattern, "--max-depth", "5", ...rgGlobs]);
      let rgBuf = "";
      rgChild.stdout.on("data", (d: Buffer) => { rgBuf += String(d); });
      rgChild.on("close", () => { collect(rgBuf, false); finishOne(); });
      rgChild.on("error", () => {
        // rg 不可用→回退 find 找文件（不装有，回退如实跑）
        const fb = spawn("find", [SEARCH_ROOT, "-maxdepth", "5", "(", "-name", "node_modules", "-o", "-name", ".git", "-o", "-name", ".venv", ")", "-prune", "-o", "(", "-type", "f", "-iname", pattern, "-print", ")"]);
        let fbBuf = "";
        fb.stdout.on("data", (d: Buffer) => { fbBuf += String(d); });
        fb.on("close", () => { collect(fbBuf, false); finishOne(); });
        fb.on("error", () => finishOne());
        setTimeout(() => { try { fb.kill("SIGKILL"); } catch { /* 已退出 */ } }, 5000);
      });
    } catch {
      finishOne();
    }
    // ② 目录：find 浅层（目录名匹配，深层精确查找交给路径模式 @a/b/）
    const pruneNames = [...JUNK_DIRS];
    if (!q.startsWith(".")) pruneNames.push(".*");
    try {
      findChild = spawn("find", [
        SEARCH_ROOT, "-maxdepth", "3",
        "(", "-name", pruneNames[0], ...pruneNames.slice(1).flatMap((n) => ["-o", "-name", n]), ")",
        "-prune", "-o",
        "(", "-type", "d", "-iname", pattern, "-printf", "%p\n", ")",
      ]);
      let fBuf = "";
      findChild.stdout.on("data", (d: Buffer) => { fBuf += String(d); });
      findChild.on("close", () => { collect(fBuf, true); finishOne(); });
      findChild.on("error", () => finishOne());
    } catch {
      finishOne();
    }
    setTimeout(finish, 10000);
  });
}

/** 名搜索结果缓存（同一查询短时直接回缓存；上限 50 条防膨胀） */
const nameSearchCache = new Map<string, SearchItem[]>();
/** 预热标记：首查触发一次后台真实遍历灌文件系统元数据缓存（fire-and-forget，不阻塞） */
let warmupStarted = false;
function warmupFsCache(): void {
  if (warmupStarted) return;
  warmupStarted = true;
  try {
    const w = spawn("find", [SEARCH_ROOT, "-maxdepth", "3", "-type", "d", "-print"]);
    w.stdout.on("data", () => { /* 只为灌缓存，输出丢弃 */ });
    w.on("error", () => { /* 预热失败不影响功能 */ });
    setTimeout(() => { try { w.kill("SIGKILL"); } catch { /* 已退出 */ } }, 20000);
  } catch { /* 预热失败不影响功能 */ }
}

async function search(qRaw: string): Promise<SearchItem[]> {
  const q = qRaw.trim();
  // URL → 抓取网页项
  if (/^https?:\/\//i.test(q) || /^www\./i.test(q)) {
    const url = /^www\./i.test(q) ? `https://${q}` : q;
    let host = q;
    try { host = new URL(url).host; } catch { /* 保底显示原文 */ }
    return [{ kind: "url", token: url, label: "抓取网页内容", hint: host }];
  }
  // 裸 @：默认根顶层目录 + diff（列表可选）——必须在 diff 前缀判定之前
  //（"" 是 "diff" 的前缀，先判会把空查询截胡成只剩 diff 项）
  if (q === "") {
    const items: SearchItem[] = [
      { kind: "diff", token: "diff", label: "git diff（工作区改动）", hint: `仓库根 ${displayHint(DIFF_ROOT)}` },
    ];
    try {
      const entries = await readdir(SEARCH_ROOT, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith(".")) continue;
        items.push({ kind: "dir", token: join(SEARCH_ROOT, e.name), label: `${e.name}/`, hint: displayHint(SEARCH_ROOT) });
        if (items.length >= 7) break;
      }
    } catch { /* 根读不出就只给 diff 项 */ }
    return items;
  }
  // diff → git diff 项（裸 @diff 用默认根；diff:<路径> 指定仓库）。
  // diff:<路径> 是显式指令只给 diff 项；d/di/dif/diff 与文件名匹配合并展示
  const qLower = q.toLowerCase();
  const diffItem: SearchItem = { kind: "diff", token: "diff", label: "git diff（工作区改动）", hint: `仓库根 ${displayHint(DIFF_ROOT)}` };
  if (qLower.startsWith("diff:")) {
    const repo = q.slice("diff:".length).trim();
    return [{ kind: "diff", token: repo ? `diff:${repo}` : "diff", label: "git diff（工作区改动）", hint: `仓库根 ${displayHint(repo || DIFF_ROOT)}` }];
  }
  const nameItems = q.includes("/") ? await searchByPath(q) : await searchByName(q);
  if ("diff".startsWith(qLower)) return [diffItem, ...nameItems].slice(0, 8);
  return nameItems;
}

// ── 真实内容提取（发送时） ─────────────────────────────────────────

interface ResolveResult {
  kind: string;
  ref: string;
  summary: string;
  content: string;
  totalChars: number;
  truncated: boolean;
  error?: string;
}

function truncNote(total: number, kept: number): string {
  return `（已截断：全文共 ${total} 字符，超出 ${MAX_BLOCK_CHARS} 上限，仅注入前 ${kept}）`;
}

function clip(text: string): { content: string; truncated: boolean } {
  if (text.length <= MAX_BLOCK_CHARS) return { content: text, truncated: false };
  return { content: text.slice(0, MAX_BLOCK_CHARS), truncated: true };
}

const BINARY_EXTS = new Set([
  "dwg", "dxf", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
  "png", "jpg", "jpeg", "gif", "bmp", "webp", "ico", "tiff",
  "mp3", "mp4", "wav", "ogg", "flac", "avi", "mkv", "mov", "webm",
  "zip", "tar", "gz", "bz2", "7z", "rar",
  "woff", "woff2", "ttf", "otf", "eot",
  "wasm", "bin", "exe", "dll", "so", "dylib",
  "sqlite", "db", "parquet", "psd", "sketch",
]);

async function resolvePathRef(token: string): Promise<ResolveResult> {
  const base: ResolveResult = { kind: "file", ref: token, summary: "", content: "", totalChars: 0, truncated: false };
  const expanded = token.startsWith("~") ? join(HOME, token.slice(1)) : token;
  const abs = resolvePath(expanded);
  if (!isAllowedPath(abs)) {
    return { ...base, kind: "error", summary: "提取失败：路径不允许（仅限 HOME /tmp /var 之下）", error: "path-not-allowed" };
  }
  let s;
  try {
    s = await stat(abs);
  } catch (err) {
    return { ...base, kind: "error", summary: `提取失败：${(err as Error).message}`, error: "stat-failed" };
  }
  if (s.isDirectory()) {
    return resolveDirRef(abs, token);
  }
  // 二进制：扩展名 + 头部 NUL 嗅探（不注入正文只给元信息，禁把乱码塞进上下文）
  const ext = abs.split(".").pop()?.toLowerCase() || "";
  let binary = BINARY_EXTS.has(ext);
  if (!binary) {
    try {
      const fh = await open(abs, "r");
      try {
        const buf = Buffer.alloc(4096);
        const { bytesRead } = await fh.read(buf, 0, 4096, 0);
        binary = buf.subarray(0, bytesRead).includes(0);
      } finally {
        await fh.close();
      }
    } catch {
      binary = true;
    }
  }
  if (binary) {
    return {
      ...base,
      kind: "file",
      summary: `二进制文件 · ${(s.size / 1024).toFixed(1)}KB · 未注入正文（仅元信息）`,
      content: `（二进制文件，未注入正文）大小 ${s.size} 字节，修改时间 ${s.mtime.toISOString()}`,
      totalChars: 0,
    };
  }
  // 文本：≤2MB 全读；更大只读前 512KB 并如实标注
  const hardCap = 2 * 1024 * 1024;
  let text: string;
  let totalChars: number;
  let sizeCapped = false;
  try {
    if (s.size <= hardCap) {
      const fh = await open(abs, "r");
      try {
        const buf = Buffer.alloc(s.size);
        await fh.read(buf, 0, s.size, 0);
        text = buf.toString("utf-8");
      } finally {
        await fh.close();
      }
      totalChars = text.length;
    } else {
      const fh = await open(abs, "r");
      try {
        const buf = Buffer.alloc(512 * 1024);
        const { bytesRead } = await fh.read(buf, 0, 512 * 1024, 0);
        text = buf.subarray(0, bytesRead).toString("utf-8");
      } finally {
        await fh.close();
      }
      totalChars = s.size;
      sizeCapped = true;
    }
  } catch (err) {
    return { ...base, kind: "error", summary: `提取失败：${(err as Error).message}`, error: "read-failed" };
  }
  const { content, truncated } = clip(text);
  const sizeNote = sizeCapped ? " · 文件过大仅读取前 512KB" : "";
  return {
    ...base,
    kind: "file",
    summary: `文件 · 共 ${totalChars} 字符${sizeNote}${truncated ? ` · 已截断（上限 ${MAX_BLOCK_CHARS} 字符）` : ""}`,
    content: truncated ? `${content}\n${truncNote(totalChars, content.length)}` : content,
    totalChars,
    truncated: truncated || sizeCapped,
  };
}

async function resolveDirRef(abs: string, token: string): Promise<ResolveResult> {
  const base: ResolveResult = { kind: "dir", ref: token, summary: "", content: "", totalChars: 0, truncated: false };
  const lines: string[] = [];
  const MAX_ENTRIES = 150;
  let truncated = false;
  const walk = async (dirAbs: string, depth: number, prefix: string) => {
    if (truncated || depth > 2) return;
    let entries;
    try {
      entries = await readdir(dirAbs, { withFileTypes: true });
    } catch {
      lines.push(`${prefix}（无法读取）`);
      return;
    }
    const sorted = entries
      .filter((e) => !JUNK_DIRS.has(e.name))
      .sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    for (const e of sorted) {
      if (lines.length >= MAX_ENTRIES) {
        truncated = true;
        return;
      }
      lines.push(`${prefix}${e.name}${e.isDirectory() ? "/" : ""}`);
      if (e.isDirectory()) await walk(join(dirAbs, e.name), depth + 1, `${prefix}  `);
      if (truncated) return;
    }
  };
  await walk(abs, 1, "");
  const content = lines.join("\n") + (truncated ? `\n（目录条目过多，已截断：仅展示前 ${MAX_ENTRIES} 项）` : "");
  return {
    ...base,
    kind: "dir",
    summary: `目录结构 · 展示 ${lines.length} 项（深度 2${truncated ? "，已截断" : ""}；已跳过 node_modules/.git 等）`,
    content,
    totalChars: content.length,
    truncated,
  };
}

function git(args: string[], cwd: string): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolvePromise) => {
    execFile("git", args, { cwd, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err && typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : err ? 1 : 0;
      resolvePromise({ stdout: String(stdout), stderr: String(stderr), code });
    });
  });
}

async function resolveDiffRef(value: string): Promise<ResolveResult> {
  const token = value ? `diff:${value}` : "diff";
  const repoRaw = value.trim() || DIFF_ROOT;
  const repo = resolvePath(repoRaw.startsWith("~") ? join(HOME, repoRaw.slice(1)) : repoRaw);
  const base: ResolveResult = { kind: "diff", ref: token, summary: "", content: "", totalChars: 0, truncated: false };
  if (!isAllowedPath(repo)) {
    return { ...base, kind: "error", summary: "提取失败：路径不允许（仅限 HOME /tmp /var 之下）", error: "path-not-allowed" };
  }
  const d = await git(["-C", repo, "diff", "HEAD"], repo);
  if (d.code !== 0) {
    return { ...base, kind: "error", summary: `提取失败：git diff 不可用（${(d.stderr || d.stdout).trim().slice(0, 120) || `退出码 ${d.code}`}）`, error: "git-failed" };
  }
  // 未跟踪文件不进 diff——如实计数告知（不编造其内容）
  const st = await git(["-C", repo, "status", "--porcelain"], repo);
  const untracked = st.code === 0 ? st.stdout.split("\n").filter((l) => l.startsWith("??")).length : 0;
  const untrackedNote = untracked > 0 ? ` · 另有未跟踪文件 ${untracked} 个未包含` : "";
  if (!d.stdout.trim()) {
    return {
      ...base,
      summary: `git diff（${displayHint(repo)}）· 无改动${untrackedNote}`,
      content: `（工作区无改动：git diff HEAD 输出为空）`,
    };
  }
  const { content, truncated } = clip(d.stdout);
  return {
    ...base,
    summary: `git diff（${displayHint(repo)}）· 共 ${d.stdout.length} 字符${untrackedNote}${truncated ? ` · 已截断（上限 ${MAX_BLOCK_CHARS} 字符）` : ""}`,
    content: truncated ? `${content}\n${truncNote(d.stdout.length, content.length)}` : content,
    totalChars: d.stdout.length,
    truncated,
  };
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

async function resolveUrlRef(rawUrl: string): Promise<ResolveResult> {
  const url = /^www\./i.test(rawUrl) ? `https://${rawUrl}` : rawUrl;
  const base: ResolveResult = { kind: "url", ref: rawUrl, summary: "", content: "", totalChars: 0, truncated: false };
  let parsed: URL;
  try {
    parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("仅支持 http/https");
  } catch (err) {
    return { ...base, kind: "error", summary: `提取失败：URL 非法（${(err as Error).message}）`, error: "bad-url" };
  }
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: "follow" });
  } catch (err) {
    return { ...base, kind: "error", summary: `提取失败：抓取失败（${(err as Error).message}）`, error: "fetch-failed" };
  }
  if (!res.ok) {
    return { ...base, kind: "error", summary: `提取失败：HTTP ${res.status}`, error: `http-${res.status}` };
  }
  const ctype = res.headers.get("content-type") || "";
  if (!/^text\/|application\/(json|xml|xhtml)/i.test(ctype)) {
    return { ...base, kind: "error", summary: `提取失败：非文本内容（${ctype || "未知类型"}）`, error: "not-text" };
  }
  const html = await res.text();
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? decodeEntities(titleMatch[1]).trim().replace(/\s+/g, " ") : "";
  const text = decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article|pre)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
  const { content, truncated } = clip(text);
  return {
    ...base,
    summary: `网页 · ${title || parsed.host} · 共 ${text.length} 字符${truncated ? ` · 已截断（上限 ${MAX_BLOCK_CHARS} 字符）` : ""}`,
    content: truncated ? `${content}\n${truncNote(text.length, content.length)}` : content,
    totalChars: text.length,
    truncated,
  };
}

async function resolveRef(ref: { kind?: string; value?: string; token?: string }): Promise<ResolveResult> {
  const value = String(ref.value || ref.token || "");
  const kind = ref.kind || "";
  if (!value) {
    return { kind: "error", ref: value, summary: "提取失败：引用为空", content: "", totalChars: 0, truncated: false, error: "empty" };
  }
  if (kind === "url" || /^https?:\/\//i.test(value) || /^www\./i.test(value)) return resolveUrlRef(value);
  if (kind === "diff" || value === "diff" || value.startsWith("diff:")) {
    return resolveDiffRef(value === "diff" ? "" : value.replace(/^diff:/, ""));
  }
  return resolvePathRef(value);
}

// ── 路由 ───────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const action = req.nextUrl.searchParams.get("action");
  if (action !== "search") {
    return NextResponse.json({ error: "action=search required" }, { status: 400 });
  }
  const q = req.nextUrl.searchParams.get("q") || "";
  try {
    const items = await search(q);
    return NextResponse.json({ items, root: SEARCH_ROOT, diffRoot: DIFF_ROOT });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  let body: { action?: string; refs?: Array<{ kind?: string; value?: string; token?: string }> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  if (body.action !== "resolve" || !Array.isArray(body.refs)) {
    return NextResponse.json({ error: "action=resolve and refs[] required" }, { status: 400 });
  }
  const refs = body.refs.slice(0, MAX_REFS);
  const extra = Math.max(0, Math.min(body.refs.length, 20) - MAX_REFS);
  try {
    const blocks: ResolveResult[] = [];
    let usedChars = 0;
    for (const ref of refs) {
      const r = await resolveRef(ref);
      // 总量预算：超预算的项只留标注不留正文（如实告知）
      if (usedChars >= MAX_TOTAL_CHARS && r.content) {
        r.content = `（已达上下文总体积上限 ${MAX_TOTAL_CHARS} 字符，此项未附正文）`;
        r.truncated = true;
      }
      usedChars += Math.min(r.content.length, MAX_BLOCK_CHARS);
      blocks.push(r);
    }
    if (extra > 0) {
      blocks.push({
        kind: "error",
        ref: `（另有 ${extra} 个引用超出单条上限 ${MAX_REFS} 个，未提取）`,
        summary: `引用过多：单条消息最多提取 ${MAX_REFS} 个`,
        content: "",
        totalChars: 0,
        truncated: true,
        error: "too-many-refs",
      });
    }
    return NextResponse.json({ blocks });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
