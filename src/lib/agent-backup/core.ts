// 智能体备份与迁移 · 核心引擎（单文件，Node 可直跑做真机验证）。
//
// 数据面（2026-12-10 实地查清，行数为当日实测）：
//   会话历史  ~/opensoul/data/opensoul.db            agent_sessions / agent_messages / session_tags
//             ~/.hermes/soulmate/agent-state/checkpoints.db  checkpoints（会话检查点）
//   记忆      ~/.hermes/soulmate/memory/memory.db    memories（按 session_id）
//             ~/.hermes/soulmate/memory/experiences.db      experiences（source_session 关联）
//             ~/.hermes/soulmate/memory/MEMORY.md            长期记忆文档
//             ~/opensoul/data/opensoul.db            user_memory
//   配置      ~/.hermes/soulmate/config/config.db    config_versions / config_changes
//             ~/.hermes/soulmate/preferences/preferences.db  preferences
//             ~/.hermes/soulmate/prompts/templates.db        prompt_templates
//
// 契约：
//   - 出=单文件 .json（manifest+payload，带逐件 sha256 与 payload_sha256）。
//   - 恢复链幂等：overwrite=删作用域再插（重放同结果）；skip=INSERT OR IGNORE。
//   - 坏文件显式报错（BackupError），禁吞；校验：format/version/payload_sha256 三道。
//   - 恢复前自动快照（kind=snapshot，full-table 语义），一键回滚；回滚前同样自动快照。
//   - 生成文件名=年月日时分秒可读时间戳（backup_id = agent-backup_YYYYMMDD_HHMMSS）。
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, renameSync,
  readdirSync, statSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { join, resolve, basename } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

// ── 径真源（~ 展开） ────────────────────────────────────────────────
const HOME = homedir();
const expand = (p: string): string => (p.startsWith("~") ? join(HOME, p.slice(1)) : resolve(p));

export const SOURCES = {
  opensoulDb: "~/opensoul/data/opensoul.db",
  checkpointsDb: "~/.hermes/soulmate/agent-state/checkpoints.db",
  memoryDb: "~/.hermes/soulmate/memory/memory.db",
  experiencesDb: "~/.hermes/soulmate/memory/experiences.db",
  preferencesDb: "~/.hermes/soulmate/preferences/preferences.db",
  configDb: "~/.hermes/soulmate/config/config.db",
  templatesDb: "~/.hermes/soulmate/prompts/templates.db",
  memoryMd: "~/.hermes/soulmate/memory/MEMORY.md",
} as const;

export const BACKUP_ROOT = "~/.openmate/agent-backups";
const BUNDLES_DIR = () => expand(join(BACKUP_ROOT, "bundles"));
const SNAPSHOTS_DIR = () => expand(join(BACKUP_ROOT, "snapshots"));
const TMP_DIR = () => expand(join(BACKUP_ROOT, "tmp"));

// 复用既有上传链（desktop/publish-update.sh 同款 scp 通道 + 回读核验，见 openmate-desktop-release 能）
// 通道目录=openmate-releases（发版机 ubuntu 账号可写；相邻新目录无 root 不了，实测 2026-12-10）。
export const REMOTE_HOST = "ubuntu@49.232.220.234";
export const REMOTE_DIR = "/var/www/html/wordpress/openmate-releases";
export const PUBLIC_BASE = "https://climbing.top/openmate-releases";

type ScopeKind = "session-col" | "link-col" | "global";

interface TableSource {
  key: string;          // manifest 组件键：<dbLabel>:<table>
  dbLabel: string;      // 示名
  dbPath: string;       // 原始 ~ 形
  table: string;
  scope: ScopeKind;
  scopeColumn: string;  // session-col / link-col 的关联列
}

const TABLES: TableSource[] = [
  { key: "opensoul.db:agent_sessions", dbLabel: "opensoul.db", dbPath: SOURCES.opensoulDb, table: "agent_sessions", scope: "session-col", scopeColumn: "id" },
  { key: "opensoul.db:agent_messages", dbLabel: "opensoul.db", dbPath: SOURCES.opensoulDb, table: "agent_messages", scope: "session-col", scopeColumn: "session_id" },
  { key: "opensoul.db:session_tags", dbLabel: "opensoul.db", dbPath: SOURCES.opensoulDb, table: "session_tags", scope: "session-col", scopeColumn: "session_id" },
  { key: "opensoul.db:user_memory", dbLabel: "opensoul.db", dbPath: SOURCES.opensoulDb, table: "user_memory", scope: "global", scopeColumn: "" },
  { key: "checkpoints.db:checkpoints", dbLabel: "checkpoints.db", dbPath: SOURCES.checkpointsDb, table: "checkpoints", scope: "session-col", scopeColumn: "session_id" },
  { key: "memory.db:memories", dbLabel: "memory.db", dbPath: SOURCES.memoryDb, table: "memories", scope: "session-col", scopeColumn: "session_id" },
  { key: "experiences.db:experiences", dbLabel: "experiences.db", dbPath: SOURCES.experiencesDb, table: "experiences", scope: "link-col", scopeColumn: "source_session" },
  { key: "config.db:config_versions", dbLabel: "config.db", dbPath: SOURCES.configDb, table: "config_versions", scope: "global", scopeColumn: "" },
  { key: "config.db:config_changes", dbLabel: "config.db", dbPath: SOURCES.configDb, table: "config_changes", scope: "global", scopeColumn: "" },
  { key: "preferences.db:preferences", dbLabel: "preferences.db", dbPath: SOURCES.preferencesDb, table: "preferences", scope: "global", scopeColumn: "" },
  { key: "templates.db:prompt_templates", dbLabel: "templates.db", dbPath: SOURCES.templatesDb, table: "prompt_templates", scope: "global", scopeColumn: "" },
];

const FILES: string[] = [SOURCES.memoryMd];

// ── 类型 ─────────────────────────────────────────────────────────────
export type Row = Record<string, string | number | null>;

export interface BundleComponent {
  key: string;
  kind: "table" | "file";
  rows: number;
  bytes: number;
  sha256: string;
  columns?: string[];
  pk?: string[];
  create_sql?: string;
  source_path?: string;
  source_missing?: boolean;
}

export interface RestoreRegion {
  session_ids: string[];
  table_pks: Record<string, string[]>;
}

export interface BundleManifest {
  format: "openmate-agent-backup";
  version: number;
  kind: "export" | "snapshot";
  restore_mode: "scope" | "full-table";
  backup_id: string;
  created_at: string;
  created_at_epoch: number;
  scope: { type: "agent" | "session"; agent_id?: string; session_id?: string };
  counts: Record<string, number>;
  components: BundleComponent[];
  payload_sha256: string;
  source: { host: string; opensoul_db: string };
  undo_of?: string;
  restore_region?: RestoreRegion;
}

export interface Bundle {
  manifest: BundleManifest;
  payload: { tables: Record<string, Row[]>; files: Record<string, string> };
}

export interface ConflictItem {
  session_id: string;
  bundle_title: string;
  conflict: "same-id" | "same-title";
  local_session_id: string;
  local_title: string;
}

export class BackupError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 422, code = "backup_error") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ── 工具 ─────────────────────────────────────────────────────────────
const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

function nowStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function nowReadable(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function normalizeValue(v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") {
    return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
  }
  if (typeof v === "number" || typeof v === "string") return v;
  if (v instanceof Uint8Array) return Buffer.from(v).toString("base64");
  return String(v);
}

function normalizeRow(r: Record<string, unknown>): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(r)) out[k] = normalizeValue(v);
  return out;
}

// backup_id 唯一化（秒级时间戳会撞名覆盖快照——实测 2026-12-10 坑）：同秒多包加序号后缀。
function uniqueBackupId(): string {
  const base = `agent-backup_${nowStamp()}`;
  const dirs = [BUNDLES_DIR(), SNAPSHOTS_DIR()];
  let id = base;
  let n = 0;
  while (dirs.some((d) => existsSync(join(d, `${id}.json`)))) {
    n += 1;
    id = `${base}_${n}`;
  }
  return id;
}

// 恢复/回滚的作用域=包内会话集 + 各表主键集（撤销只动作用域内，别处新数据不受伤）
export function computeRegion(tables: Record<string, Row[]>, pksByKey: Record<string, string[]>): RestoreRegion {
  const sessionIds = (tables["opensoul.db:agent_sessions"] || []).map((r) => String(r.id));
  const table_pks: Record<string, string[]> = {};
  for (const [key, rows] of Object.entries(tables)) {
    const pks = pksByKey[key] || [];
    if (pks.length === 1) table_pks[key] = rows.map((r) => String(r[pks[0]]));
  }
  return { session_ids: sessionIds, table_pks };
}

function rowInRegion(src: TableSource, row: Row, region: RestoreRegion, pk: string[]): boolean {
  if ((src.scope === "session-col" || src.scope === "link-col") && region.session_ids.includes(String(row[src.scopeColumn]))) return true;
  if (pk.length === 1 && (region.table_pks[src.key] || []).includes(String(row[pk[0]]))) return true;
  return false;
}

function openDb(pathRaw: string, readOnly = false): DatabaseSync {
  const path = expand(pathRaw);
  mkdirSync(resolve(path, ".."), { recursive: true });
  // 注意：DatabaseSync 第二参不能传 undefined（ERR_INVALID_ARG_TYPE）
  const db = readOnly ? new DatabaseSync(path, { readOnly: true }) : new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout=8000");
  // 恢复引擎要跨表删/插（父表会话行被子表消息行外键牵制）——恢复连接一律关 FK 校验，
  // 束一致性由导出包本身保证（包内行集=源库一致快照）。
  if (!readOnly) db.exec("PRAGMA foreign_keys=OFF");
  return db;
}

function tableMeta(dbPath: string, table: string, readOnly: boolean): { create_sql: string; pk: string[]; columns: string[] } {
  const db = openDb(dbPath, readOnly);
  try {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table) as { sql?: string } | undefined;
    const info = db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{ name: string; pk: number }>;
    return {
      create_sql: row?.sql || "",
      pk: info.filter((c) => c.pk > 0).map((c) => c.name),
      columns: info.map((c) => c.name),
    };
  } finally {
    db.close();
  }
}

// ── 会话/智能体清单（导出范围来源=真实库） ─────────────────────────────
export function listAgents(): Array<{ agent_id: string; sessions: number; messages: number }> {
  const db = openDb(SOURCES.opensoulDb, true);
  try {
    const rows = db.prepare(
      "SELECT s.agent_id AS agent_id, COUNT(*) AS sessions, COALESCE(SUM(s.message_count),0) AS messages " +
      "FROM agent_sessions s GROUP BY s.agent_id ORDER BY sessions DESC"
    ).all() as Array<{ agent_id: string; sessions: number; messages: number }>;
    return rows.map((r) => ({ agent_id: r.agent_id, sessions: Number(r.sessions), messages: Number(r.messages) }));
  } catch (e) {
    throw new BackupError(`读取会话清单失败: ${e instanceof Error ? e.message : String(e)}`, 500, "read_failed");
  } finally {
    db.close();
  }
}

export function listSessions(agentId?: string): Array<{ id: string; agent_id: string; title: string; created_at: number; message_count: number }> {
  const db = openDb(SOURCES.opensoulDb, true);
  try {
    const sql = agentId
      ? "SELECT id, agent_id, title, created_at, message_count FROM agent_sessions WHERE agent_id=? ORDER BY last_activity_at DESC"
      : "SELECT id, agent_id, title, created_at, message_count FROM agent_sessions ORDER BY last_activity_at DESC";
    const rows = (agentId ? db.prepare(sql).all(agentId) : db.prepare(sql).all()) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      agent_id: String(r.agent_id),
      title: String(r.title ?? ""),
      created_at: Number(r.created_at ?? 0),
      message_count: Number(r.message_count ?? 0),
    }));
  } finally {
    db.close();
  }
}

// ─ 导出（打包单文件） ────────────────────────────────────────────────
function scopeSessionIds(scope: BundleManifest["scope"]): string[] {
  const db = openDb(SOURCES.opensoulDb, true);
  try {
    const rows = scope.type === "session"
      ? db.prepare("SELECT id FROM agent_sessions WHERE id=?").all(scope.session_id ?? "")
      : db.prepare("SELECT id FROM agent_sessions WHERE agent_id=?").all(scope.agent_id ?? "");
    return rows.map((r) => String((r as Record<string, unknown>).id));
  } finally {
    db.close();
  }
}

export function buildBundle(scope: BundleManifest["scope"], kind: "export" | "snapshot" = "export", undoOf?: string): Bundle {
  if (scope.type === "session" && !scope.session_id) throw new BackupError("缺少 session_id", 400, "bad_scope");
  if (scope.type === "agent" && !scope.agent_id) throw new BackupError("缺少 agent_id", 400, "bad_scope");
  const sessionIds = scopeSessionIds(scope);
  if (sessionIds.length === 0) {
    throw new BackupError(
      scope.type === "session" ? `会话不存在: ${scope.session_id}` : `智能体没有会话记录: ${scope.agent_id}`,
      404, "scope_not_found"
    );
  }
  const idSet = new Set(sessionIds);
  const tables: Record<string, Row[]> = {};
  const files: Record<string, string> = {};
  const components: BundleComponent[] = [];
  const counts: Record<string, number> = { sessions: sessionIds.length, messages: 0, checkpoints: 0, memories: 0, experiences: 0, preferences: 0, config: 0 };

  for (const t of TABLES) {
    let rows: Row[] = [];
    let meta = { create_sql: "", pk: [] as string[], columns: [] as string[] };
    const dbFile = expand(t.dbPath);
    if (existsSync(dbFile)) {
      meta = tableMeta(t.dbPath, t.table, true);
      const db = openDb(t.dbPath, true);
      try {
        const hasTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t.table);
        if (hasTable) {
          const all = db.prepare(`SELECT * FROM ${JSON.stringify(t.table)}`).all() as Array<Record<string, unknown>>;
          rows = all.map(normalizeRow);
          if (t.scope === "session-col") {
            rows = rows.filter((r) => idSet.has(String(r[t.scopeColumn])));
          } else if (t.scope === "link-col") {
            rows = rows.filter((r) => !r[t.scopeColumn] || idSet.has(String(r[t.scopeColumn])));
          }
        }
      } finally {
        db.close();
      }
    }
    tables[t.key] = rows;
    const rowsJson = JSON.stringify(rows);
    components.push({
      key: t.key, kind: "table", rows: rows.length, bytes: rowsJson.length,
      sha256: sha256(rowsJson), columns: meta.columns, pk: meta.pk, create_sql: meta.create_sql,
      source_path: t.dbPath, source_missing: !existsSync(dbFile),
    });
    if (t.key.endsWith(":agent_messages")) counts.messages = rows.length;
    if (t.key.endsWith(":checkpoints")) counts.checkpoints = rows.length;
    if (t.key.endsWith(":memories")) counts.memories = rows.length;
    if (t.key.endsWith(":experiences")) counts.experiences = rows.length;
    if (t.key.endsWith(":preferences")) counts.preferences = rows.length;
    if (t.key.startsWith("config.db:")) counts.config += rows.length;
  }

  for (const f of FILES) {
    const abs = expand(f);
    const content = existsSync(abs) ? readFileSync(abs, "utf8") : "";
    files[f] = content;
    components.push({
      key: `file:${f}`, kind: "file", rows: 0, bytes: Buffer.byteLength(content),
      sha256: sha256(content), source_path: f, source_missing: !existsSync(abs),
    });
  }

  const payload: Bundle["payload"] = { tables, files };
  const payloadSha = sha256(JSON.stringify(payload));
  const pksByKey: Record<string, string[]> = {};
  for (const c of components) if (c.kind === "table") pksByKey[c.key] = c.pk || [];
  const manifest: BundleManifest = {
    format: "openmate-agent-backup",
    version: 1,
    kind,
    restore_mode: "scope",
    backup_id: uniqueBackupId(),
    created_at: nowReadable(),
    created_at_epoch: Date.now(),
    scope: { ...scope },
    counts,
    components,
    payload_sha256: payloadSha,
    source: { host: hostname(), opensoul_db: SOURCES.opensoulDb },
    ...(undoOf ? { undo_of: undoOf } : {}),
    restore_region: computeRegion(tables, pksByKey),
  };
  return { manifest, payload };
}

export function writeBundle(bundle: Bundle, dir = BUNDLES_DIR()): { path: string; name: string; size: number } {
  mkdirSync(dir, { recursive: true });
  const name = `${bundle.manifest.backup_id}.json`;
  const path = join(dir, name);
  const data = JSON.stringify(bundle);
  // 先写临时文件再改名：中断不产生半截文件
  const tmp = `${path}.part`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
  return { path, name, size: Buffer.byteLength(data) };
}

export function exportBundle(scope: BundleManifest["scope"]): { bundle: Bundle; file: { path: string; name: string; size: number } } {
  const bundle = buildBundle(scope, "export");
  const file = writeBundle(bundle, BUNDLES_DIR());
  return { bundle, file };
}

// ── 解析与校验（损坏文件显式报错，禁吞） ───────────────────────────────
export function parseBundle(raw: string | Buffer): Bundle {
  const text = typeof raw === "string" ? raw : raw.toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new BackupError(`备份文件已损坏（JSON 解析失败）: ${e instanceof Error ? e.message : String(e)}`, 422, "corrupt_json");
  }
  return validateBundle(parsed);
}

export function validateBundle(parsed: unknown): Bundle {
  if (!parsed || typeof parsed !== "object") throw new BackupError("备份文件已损坏（不是 JSON 对象）", 422, "corrupt_shape");
  const b = parsed as Partial<Bundle>;
  const m = b.manifest as BundleManifest | undefined;
  if (!m || typeof m !== "object") throw new BackupError("不是有效的智能体备份文件（缺 manifest）", 422, "no_manifest");
  if (m.format !== "openmate-agent-backup") throw new BackupError(`不是有效的智能体备份文件（format=${String(m.format)}）`, 422, "bad_format");
  if (m.version !== 1) throw new BackupError(`不支持的备份格式版本: ${m.version}（当前支持 1）`, 422, "bad_version");
  if (!b.payload || typeof b.payload !== "object" || !b.payload.tables || typeof b.payload.tables !== "object") {
    throw new BackupError("备份文件已损坏（缺 payload.tables）", 422, "corrupt_payload");
  }
  const payloadSha = sha256(JSON.stringify(b.payload));
  if (payloadSha !== m.payload_sha256) {
    throw new BackupError("备份文件已损坏（payload 验失败，sha256 不匹配）", 422, "corrupt_checksum");
  }
  for (const c of m.components || []) {
    if (c.kind === "table") {
      const rows = b.payload.tables[c.key];
      if (!Array.isArray(rows)) throw new BackupError(`备份文件已损坏（缺组件 ${c.key}）`, 422, "corrupt_component");
      if (rows.length !== c.rows) throw new BackupError(`备份文件已损坏（组件 ${c.key} 行数不符）`, 422, "corrupt_component");
    }
  }
  return b as Bundle;
}

// ── 冲突预检（同名冲突提示） ─────────────────────────────────────────
export function previewConflicts(bundle: Bundle): { conflicts: ConflictItem[]; session_ids: string[] } {
  const sessionRows = bundle.payload.tables["opensoul.db:agent_sessions"] || [];
  const db = openDb(SOURCES.opensoulDb, true);
  const conflicts: ConflictItem[] = [];
  try {
    for (const r of sessionRows) {
      const id = String(r.id);
      const title = String(r.title ?? "");
      const sameId = db.prepare("SELECT id, title FROM agent_sessions WHERE id=?").get(id) as { id: string; title: string } | undefined;
      if (sameId) {
        conflicts.push({ session_id: id, bundle_title: title, conflict: "same-id", local_session_id: sameId.id, local_title: sameId.title ?? "" });
        continue;
      }
      const sameTitle = db.prepare("SELECT id, title FROM agent_sessions WHERE title=? LIMIT 1").get(title) as { id: string; title: string } | undefined;
      if (sameTitle && title) {
        conflicts.push({ session_id: id, bundle_title: title, conflict: "same-title", local_session_id: sameTitle.id, local_title: sameTitle.title ?? "" });
      }
    }
    return { conflicts, session_ids: sessionRows.map((r) => String(r.id)) };
  } finally {
    db.close();
  }
}

// ── 快照（恢复前自动，回滚用） ────────────────────────────────────────
// 作用域语义：只快照将被触碰的作用域行（包内会话集 + 各表主键集）——
// 回滚=只还原作用域内，作用域外的新数据不受伤（2026-12-10：整表复原会误伤窗口内新会话，弃用）。
export function snapshotTables(bundle: Bundle): Bundle {
  const tables: Record<string, Row[]> = {};
  const files: Record<string, string> = {};
  const components: BundleComponent[] = [];
  const pksByKey: Record<string, string[]> = {};
  for (const c of bundle.manifest.components) if (c.kind === "table") pksByKey[c.key] = c.pk || [];
  const region = bundle.manifest.restore_region ?? computeRegion(bundle.payload.tables, pksByKey);
  for (const c of bundle.manifest.components) {
    if (c.kind === "table") {
      const src = TABLES.find((t) => t.key === c.key);
      if (!src) continue;
      let rows: Row[] = [];
      const dbFile = expand(src.dbPath);
      let meta = { create_sql: c.create_sql || "", pk: c.pk || [], columns: c.columns || [] };
      if (existsSync(dbFile)) {
        meta = { ...tableMeta(src.dbPath, src.table, true) };
        const db = openDb(src.dbPath, true);
        try {
          const hasTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(src.table);
          if (hasTable) {
            rows = (db.prepare(`SELECT * FROM ${JSON.stringify(src.table)}`).all() as Array<Record<string, unknown>>)
              .map(normalizeRow)
              .filter((r) => rowInRegion(src, r, region, meta.pk));
          }
        } finally {
          db.close();
        }
      }
      tables[c.key] = rows;
      const rowsJson = JSON.stringify(rows);
      // meta 在真表存在时覆盖（缺表时保住包里的建表 SQL，恢复才有形可建）
      const metaOverride = meta.create_sql ? meta : {};
      components.push({ ...c, rows: rows.length, bytes: rowsJson.length, sha256: sha256(rowsJson), ...metaOverride, source_missing: !existsSync(dbFile) });
    } else {
      const path = c.source_path || c.key.replace(/^file:/, "");
      const content = existsSync(expand(path)) ? readFileSync(expand(path), "utf8") : "";
      files[path] = content;
      components.push({ ...c, bytes: Buffer.byteLength(content), sha256: sha256(content), source_missing: !existsSync(expand(path)) });
    }
  }
  const payload: Bundle["payload"] = { tables, files };
  return {
    manifest: {
      format: "openmate-agent-backup",
      version: 1,
      kind: "snapshot",
      restore_mode: "scope",
      backup_id: uniqueBackupId(),
      created_at: nowReadable(),
      created_at_epoch: Date.now(),
      scope: { ...bundle.manifest.scope },
      counts: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])),
      components,
      payload_sha256: sha256(JSON.stringify(payload)),
      source: { host: hostname(), opensoul_db: SOURCES.opensoulDb },
      undo_of: bundle.manifest.backup_id,
      restore_region: { ...region },
    },
    payload,
  };
}

// ── 恢复引擎（幂等） ─────────────────────────────────────────────────
export interface RestoreResult {
  policy: "skip" | "overwrite";
  restore_mode: "scope" | "full-table";
  restored: Record<string, number>;
  skipped: number;
  snapshot_id: string;
}

function insertRows(
  dbPath: string,
  table: string,
  rows: Row[],
  columns: string[],
  pk: string[],
  policy: "skip" | "overwrite",
  deleteFilter?: { sql: string; params: string[] },
  fullReplace = false,
): { inserted: number; skipped: number } {
  const db = openDb(dbPath, false);
  try {
    const cols = columns.length ? columns : (rows[0] ? Object.keys(rows[0]) : []);
    if (cols.length === 0 && !fullReplace) return { inserted: 0, skipped: 0 };
    // 同一连接+事务：删作用域与插入原子（幂等重放不半截）
    db.exec("BEGIN");
    try {
      if (fullReplace) db.prepare(`DELETE FROM ${JSON.stringify(table)}`).run();
      else if (deleteFilter) db.prepare(`DELETE FROM ${JSON.stringify(table)} WHERE ${deleteFilter.sql}`).run(...deleteFilter.params);
      const verb = policy === "skip" ? "INSERT OR IGNORE" : "INSERT OR REPLACE";
      let inserted = 0;
      let skipped = 0;
      if (cols.length > 0) {
        const stmt = db.prepare(
          `${verb} INTO ${JSON.stringify(table)} (${cols.map((c) => JSON.stringify(c)).join(",")}) VALUES (${cols.map(() => "?").join(",")})`
        );
        for (const r of rows) {
          const res = stmt.run(...cols.map((c) => (r[c] === undefined ? null : (r[c] as string | number | null))));
          if (Number(res.changes) > 0) inserted += 1;
          else skipped += 1;
        }
      }
      db.exec("COMMIT");
      return { inserted, skipped };
    } catch (e) {
      try { db.exec("ROLLBACK"); } catch { /* 套接字已回滚 */ }
      throw e;
    }
  } finally {
    db.close();
  }
}

export function restoreBundle(bundle: Bundle, policy: "skip" | "overwrite"): RestoreResult {
  // 1. 恢复前自动快照（回滚凭据）
  const snap = snapshotTables(bundle);
  const snapFile = writeBundle(snap, SNAPSHOTS_DIR());

  const restored: Record<string, number> = {};
  let skipped = 0;
  const sessionIds = (bundle.payload.tables["opensoul.db:agent_sessions"] || []).map((r) => String(r.id));

  for (const c of bundle.manifest.components) {
    if (c.kind === "table") {
      const src = TABLES.find((t) => t.key === c.key);
      const rows = bundle.payload.tables[c.key] || [];
      if (!src) continue;
      // 补形：目标库/表缺失则按导出时的建表 SQL 建（只 ADDITIVE）
      const dbFile = expand(src.dbPath);
      if (!existsSync(dbFile) || !tableExists(src.dbPath, src.table)) {
        if (c.create_sql) {
          const db = openDb(src.dbPath, false);
          try { db.exec(c.create_sql); } finally { db.close(); }
        }
      }

      // 作用域式恢复（导出包/快照包同语义，幂等）：
      //   overwrite = 删作用域（包内会话集  各表主键集）再插 = 精确复原，空表也清场；
      //   skip = INSERT OR IGNORE，同名/同键保留本机。
      // 照回滚走同一引擎：作用域=restore_region（被恢复动作碰过的行），作用域外新数据不受伤。
      const region = bundle.manifest.restore_region ?? computeRegion(
        bundle.payload.tables,
        Object.fromEntries(bundle.manifest.components.filter((cc) => cc.kind === "table").map((cc) => [cc.key, cc.pk || []])),
      );
      const isScoped = src.scope === "session-col" || src.scope === "link-col";
      let deleteFilter: { sql: string; params: string[] } | undefined;
      if (policy === "overwrite") {
        const parts: string[] = [];
        const params: string[] = [];
        const scopedIds = region.session_ids.filter((id) => id !== "");
        if (isScoped && scopedIds.length > 0) {
          parts.push(`${JSON.stringify(src.scopeColumn)} IN (${scopedIds.map(() => "?").join(",")})`);
          params.push(...scopedIds);
        }
        const pkVals = c.pk && c.pk.length === 1 ? region.table_pks[c.key] || [] : [];
        if (pkVals.length > 0 && c.pk) {
          parts.push(`${JSON.stringify(c.pk[0])} IN (${pkVals.map(() => "?").join(",")})`);
          params.push(...pkVals);
        }
        if (parts.length > 0) deleteFilter = { sql: parts.join(" OR "), params };
      }
      if (rows.length === 0 && !deleteFilter) { restored[c.key] = 0; continue; }
      const r = insertRows(src.dbPath, src.table, rows, c.columns || [], c.pk || [], policy, deleteFilter);
      restored[c.key] = r.inserted;
      skipped += r.skipped;
    } else {
      // 文件恢复
      const path = c.source_path || c.key.replace(/^file:/, "");
      const abs = expand(path);
      const content = bundle.payload.files[path] ?? "";
      if (policy === "skip" && existsSync(abs) && readFileSync(abs, "utf8") !== content) {
        skipped += 1;
        continue;
      }
      mkdirSync(resolve(abs, ".."), { recursive: true });
      writeFileSync(abs, content);
      restored[c.key] = 1;
    }
  }

  return {
    policy,
    restore_mode: bundle.manifest.restore_mode,
    restored,
    skipped,
    snapshot_id: snap.manifest.backup_id,
  };
}

function tableExists(dbPath: string, table: string): boolean {
  const db = openDb(dbPath, true);
  try {
    return !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table);
  } catch {
    return false;
  } finally {
    db.close();
  }
}

// ── 文件清单（导出包/快照包） ─────────────────────────────────────────
export interface BundleSummary {
  name: string;
  path: string;
  size: number;
  mtime: number;
  manifest: BundleManifest;
}

export function loadSummary(path: string): BundleSummary {
  const raw = readFileSync(path);
  const bundle = parseBundle(raw);
  return {
    name: basename(path),
    path,
    size: raw.length,
    mtime: Math.floor(statSync(path).mtimeMs),
    manifest: bundle.manifest,
  };
}

export function listBundleFiles(): BundleSummary[] {
  const dir = BUNDLES_DIR();
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => join(dir, f))
    .sort()
    .map((p) => {
      try { return loadSummary(p); } catch { return null; }
    })
    .filter((x): x is BundleSummary => x !== null)
    .reverse();
}

export function listSnapshotFiles(): BundleSummary[] {
  const dir = SNAPSHOTS_DIR();
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => join(dir, f))
    .sort()
    .map((p) => {
      try { return loadSummary(p); } catch { return null; }
    })
    .filter((x): x is BundleSummary => x !== null)
    .reverse();
}

// ── 一次性 confirm_token（两段式：preview 签发 → execute 认票） ──────
interface TokenEntry {
  token: string;
  kind: "import" | "rollback";
  bundle_path: string;
  created_at: number;
  expires_at: number;
  used: boolean;
}
const TOKEN_TTL_MS = 30 * 60 * 1000;
const tokenStore = new Map<string, TokenEntry>();

export function issueToken(kind: "import" | "rollback", bundlePath: string): string {
  const token = randomBytes(24).toString("hex");
  const now = Date.now();
  tokenStore.set(token, { token, kind, bundle_path: bundlePath, created_at: now, expires_at: now + TOKEN_TTL_MS, used: false });
  return token;
}

export function consumeToken(token: string, kind: "import" | "rollback"): TokenEntry {
  const e = tokenStore.get(token);
  if (!e) throw new BackupError("确认凭据无效或不存在", 404, "token_not_found");
  if (e.kind !== kind) throw new BackupError("确认凭据类型不匹配", 403, "token_kind");
  if (e.used) throw new BackupError("确认凭据已使用（一次性）", 409, "token_used");
  if (Date.now() > e.expires_at) throw new BackupError("确认凭据已过期（30 分钟）", 410, "token_expired");
  e.used = true;
  return e;
}

// ── 迁移：上传 climbing.top / 从 URL （复用既有 scp 上传链） ───────
// 部异步（禁 execFileSync 同步阻塞事件循环——自拉本机 URL 会死锁，实测 2026-12-10）。
export async function pushBundle(name: string): Promise<{ name: string; url: string; size: number }> {
  const safe = basename(name);
  const path = join(BUNDLES_DIR(), safe);
  if (!existsSync(path)) throw new BackupError(`备份文件不存在: ${safe}`, 404, "bundle_not_found");
  try {
    await execFileP("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", REMOTE_HOST, `mkdir -p ${REMOTE_DIR}`], { timeout: 30000 });
    await execFileP("scp", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", path, `${REMOTE_HOST}:${REMOTE_DIR}/`], { timeout: 300000 });
    // 读线上核验（scp 成功≠可拉取）
    const url = `${PUBLIC_BASE}/${safe}`;
    await execFileP("curl", ["-sfI", "-o", "/dev/null", "--max-time", "20", url], { timeout: 30000 });
    return { name: safe, url, size: statSync(path).size };
  } catch (e) {
    throw new BackupError(`上传 climbing.top 失败: ${e instanceof Error ? e.message : String(e)}`, 502, "push_failed");
  }
}

const PULL_MAX_BYTES = 512 * 1024 * 1024;

export async function fetchBundleFromUrl(url: string): Promise<{ bundle: Bundle; temp_path: string; name: string }> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new BackupError(`URL 不合法: ${url}`, 400, "bad_url");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new BackupError(`仅支持 http/https 拉取: ${u.protocol}`, 400, "bad_url_scheme");
  }
  const name = basename(u.pathname) || `pulled_${nowStamp()}.json`;
  mkdirSync(TMP_DIR(), { recursive: true });
  const tempPath = join(TMP_DIR(), `pull_${nowStamp()}_${safeName(name)}`);
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 300_000);
    let res: Response;
    try {
      res = await fetch(url, { signal: ac.signal, redirect: "follow" });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new BackupError(`URL 返回 ${res.status}`, 502, "pull_failed");
    const len = Number(res.headers.get("content-length") || 0);
    if (len > PULL_MAX_BYTES) throw new BackupError(`备份文件过大（${len} 字节）`, 422, "pull_too_large");
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > PULL_MAX_BYTES) throw new BackupError(`备份文件过大（${buf.length} 字节）`, 422, "pull_too_large");
    writeFileSync(tempPath, buf);
    const bundle = parseBundle(buf);
    return { bundle, temp_path: tempPath, name: safeName(name) };
  } catch (e) {
    if (e instanceof BackupError) throw e;
    throw new BackupError(`从 URL 拉取失败: ${e instanceof Error ? e.message : String(e)}`, 502, "pull_failed");
  }
}

function safeName(name: string): string {
  return basename(name).replace(/[^A-Za-z0-9._\-]/g, "_");
}

export function readBundleByName(name: string): Bundle {
  const safe = safeName(name);
  const path = join(BUNDLES_DIR(), safe);
  if (!existsSync(path)) throw new BackupError(`备份文件不存在: ${safe}`, 404, "bundle_not_found");
  return parseBundle(readFileSync(path));
}

// 供 UI 下载：限定 bundles 目录内，禁路径穿越
export function bundleFilePath(name: string): string {
  const safe = safeName(name);
  const path = join(BUNDLES_DIR(), safe);
  if (!existsSync(path)) throw new BackupError(`备份文件不存在: ${safe}`, 404, "bundle_not_found");
  return path;
}