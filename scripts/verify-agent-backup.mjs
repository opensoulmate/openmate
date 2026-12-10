#!/usr/bin/env node
// 真机验证：导出→改点东西→导入回滚→数据完整一致（DB/文件级 diff 断言）。
//
// 真数据面：~/opensoul/data/opensoul.db（会话/消息/标签）、~/.hermes/soulmate/**（检查点/记忆/体验/偏好/配置/MEMORY.md）。
// 测试残留：专用测试会话行/消息/检查点/体验/记忆测后全删；迁移链测后清云端文件。
// 运行：node scripts/verify-agent-backup.mjs   （node ≥ 23.6 直跑 TS）
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  buildBundle, exportBundle, parseBundle, previewConflicts, restoreBundle,
  snapshotTables, pushBundle, fetchBundleFromUrl, issueToken, consumeToken, BackupError,
  listSnapshotFiles, SOURCES,
} from "../src/lib/agent-backup/core.ts";

const HOME = homedir();
const expand = (p) => (p.startsWith("~") ? join(HOME, p.slice(1)) : p);
const TEST_SID = `test-agent-backup-${Date.now()}`;
const results = [];
let failed = 0;

function ok(name, detail) {
  results.push({ name, pass: true, detail: String(detail).slice(0, 400) });
  console.log(`  ✅ ${name} — ${String(detail).slice(0, 200)}`);
}
function bad(name, detail) {
  failed += 1;
  results.push({ name, pass: false, detail: String(detail).slice(0, 400) });
  console.log(`  ❌ ${name} — ${String(detail).slice(0, 200)}`);
}
function assert(name, cond, detail) { cond ? ok(name, detail) : bad(name, detail); }

const dbOpen = (p) => {
  const db = new DatabaseSync(expand(p));
  db.exec("PRAGMA busy_timeout=8000");
  return db;
};
const q = (p, sql, args = []) => {
  const db = dbOpen(p);
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
};
const run = (p, sql, args = []) => {
  const db = dbOpen(p);
  try { return db.prepare(sql).run(...args); } finally { db.close(); }
};

// ── 状态摘要（DB/文件级 diff 的比对真值） ─────────────────────────────
function stateDigest(sid) {
  return {
    session: q(SOURCES.opensoulDb, "SELECT * FROM agent_sessions WHERE id=?", [sid]),
    messages: q(SOURCES.opensoulDb, "SELECT * FROM agent_messages WHERE session_id=? ORDER BY id", [sid]),
    tags: q(SOURCES.opensoulDb, "SELECT * FROM session_tags WHERE session_id=? ORDER BY tag_name", [sid]),
    checkpoints: q(SOURCES.checkpointsDb, "SELECT * FROM checkpoints WHERE session_id=? ORDER BY step_number", [sid]),
    memories: q(SOURCES.memoryDb, "SELECT * FROM memories WHERE session_id=? ORDER BY memory_id", [sid]),
    experiences: q(SOURCES.experiencesDb, "SELECT * FROM experiences WHERE source_session=? ORDER BY id", [sid]),
    memoryMd: existsSync(expand(SOURCES.memoryMd)) ? readFileSync(expand(SOURCES.memoryMd), "utf8") : null,
  };
}
const j = (x) => JSON.stringify(x);

console.log("== 智能体备份与迁移 · 真机验证 ==");

// ── 0. 造真实测试行（专用测试会话 A=被测对象，B=作用域外旁观者；测后全删） ──
const TEST_SID_B = `${TEST_SID}-bystander`;
run(SOURCES.opensoulDb,
  "INSERT INTO agent_sessions (id, agent_id, title, created_at, last_activity_at, message_count, user_id) VALUES (?,?,?,?,?,?,NULL)",
  [TEST_SID, "soulmate", "备份验证测试会话", 1796000000, 1796000000, 1]);
run(SOURCES.opensoulDb,
  "INSERT INTO agent_messages (session_id, role, content, timestamp) VALUES (?,?,?,?)",
  [TEST_SID, "user", "真机验证测试消息", 1796000000]);
run(SOURCES.opensoulDb,
  "INSERT INTO session_tags (session_id, tag_name) VALUES (?,?)", [TEST_SID, "agent:soulmate"]);
run(SOURCES.checkpointsDb,
  "INSERT INTO checkpoints (checkpoint_id, session_id, step_number, timestamp, state_json, metadata_json) VALUES (?,?,?,?,?,?)",
  [`ckpt-${TEST_SID}`, TEST_SID, 1, 1796000000, "{\"k\":\"v\"}", "{}"]);
run(SOURCES.memoryDb,
  "INSERT INTO memories (memory_id, memory_type, content, session_id, created_at, last_accessed) VALUES (?,?,?,?,?,?)",
  [`mem-${TEST_SID}`, "episodic", "真机验证测试记忆", TEST_SID, 1796000000, 1796000000]);
run(SOURCES.experiencesDb,
  "INSERT INTO experiences (fingerprint, content, source_session, first_seen, last_seen) VALUES (?,?,?,?,?)",
  [`fp-${TEST_SID}`, "真机验证测试体验", TEST_SID, 1796000000, 1796000000]);
run(SOURCES.opensoulDb,
  "INSERT INTO agent_sessions (id, agent_id, title, created_at, last_activity_at, message_count, user_id) VALUES (?,?,?,?,?,?,NULL)",
  [TEST_SID_B, "soulmate", "旁观者会话", 1796000000, 1796000000, 1]);
run(SOURCES.opensoulDb,
  "INSERT INTO agent_messages (session_id, role, content, timestamp) VALUES (?,?,?,?)",
  [TEST_SID_B, "user", "旁观者消息（作用域外，恢复/回滚都不该碰）", 1796000001]);

const baseline = stateDigest(TEST_SID);
assert("测试行落库", baseline.session.length === 1 && baseline.messages.length === 1 && baseline.checkpoints.length === 1, `session=${baseline.session.length} msg=${baseline.messages.length} ckpt=${baseline.checkpoints.length}`);

// ── 1. 导出（真实会话+记忆+配置 → 单文件） ────────────────────────────
const { bundle: bundleA, file: fileA } = exportBundle({ type: "session", session_id: TEST_SID });
ok("导出单文件", `${fileA.name} size=${fileA.size}`);
assert("文件名=可读时间戳", /^agent-backup_\d{8}_\d{6}\.json$/.test(fileA.name), fileA.name);
assert("manifest 含逐件校验", bundleA.manifest.components.every((c) => c.sha256 && c.sha256.length === 64), `${bundleA.manifest.components.length} 个组件`);
assert("导出计数=真实行数", bundleA.manifest.counts.messages === 1 && bundleA.manifest.counts.sessions === 1 && bundleA.manifest.counts.checkpoints === 1, j(bundleA.manifest.counts));

// DB 级 diff：导出内容 == 库里行（禁假数据，逐值比对）
const expRows = bundleA.payload.tables["opensoul.db:agent_messages"];
const dbRows = baseline.messages;
assert("DB级diff：消息行逐值一致", j(expRows) === j(dbRows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v])))), `${expRows.length} 行`);
// 文件级 diff：MEMORY.md 原文进包
const mdInBundle = bundleA.payload.files[SOURCES.memoryMd] === baseline.memoryMd;
assert("文件级diff：MEMORY.md 原文进包", mdInBundle || (baseline.memoryMd === null && bundleA.payload.files[SOURCES.memoryMd] === ""), `len=${(bundleA.payload.files[SOURCES.memoryMd] || "").length}`);

// 实存量会话导出（只读）+ 同名冲突预检实证
const realSession = q(SOURCES.opensoulDb, "SELECT id FROM agent_sessions WHERE agent_id='soulmate' AND id!=? ORDER BY last_activity_at DESC LIMIT 1", [TEST_SID])[0];
if (realSession) {
  const { bundle: bundleR } = exportBundle({ type: "session", session_id: realSession.id });
  const dbSess = q(SOURCES.opensoulDb, "SELECT * FROM agent_sessions WHERE id=?", [realSession.id])[0];
  const norm = Object.fromEntries(Object.entries(dbSess).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]));
  assert("真实存量会话导出逐值一致", j(bundleR.payload.tables["opensoul.db:agent_sessions"][0]) === j(norm), realSession.id);
  const cf = previewConflicts(bundleR);
  assert("同名冲突预检命中（same-id）", cf.conflicts.some((c) => c.conflict === "same-id"), `${cf.conflicts.length} 冲突`);
}

// ── 2. 点东西（会话改名 + 消息改写 + MEMORY.md 加标记） ────────────
const mdPath = expand(SOURCES.memoryMd);
try {
run(SOURCES.opensoulDb, "UPDATE agent_sessions SET title=? WHERE id=?", ["改名后会话标题", TEST_SID]);
run(SOURCES.opensoulDb, "UPDATE agent_messages SET content=? WHERE session_id=?", ["改写后的消息内容", TEST_SID]);
const mdOrig = existsSync(mdPath) ? readFileSync(mdPath, "utf8") : "";
writeFileSync(mdPath, mdOrig + "\n__BACKUP_VERIFY_MARKER__\n");
const mutated = stateDigest(TEST_SID);
assert("改动生效", mutated.session[0].title === "改名后会话标题" && mutated.messages[0].content === "改写后的消息内容" && mutated.memoryMd.includes("__BACKUP_VERIFY_MARKER__"), "title/message/MEMORY.md 三处已改");

// ── 3. 导入恢复（overwrite=精确复原）+ 自动快照 ───────────────────────
const r1 = restoreBundle(bundleA, "overwrite");
ok("恢复完成（自动快照）", `snapshot=${r1.snapshot_id} restored=${j(r1.restored)}`);
const afterRestore = stateDigest(TEST_SID);
assert("DB级diff：恢复后==导出时", j(afterRestore) === j(baseline), "session/messages/tags/checkpoints/memories/experiences 全等");
assert("文件级diff：MEMORY.md 复原", afterRestore.memoryMd === baseline.memoryMd && !afterRestore.memoryMd.includes("__BACKUP_VERIFY_MARKER__"), `len=${(afterRestore.memoryMd || "").length}`);

// ── 4. 等：重复恢复一次，状态不变 ───────────────────────────────────
const r2 = restoreBundle(bundleA, "overwrite");
const afterTwice = stateDigest(TEST_SID);
assert("恢复链幂等（重放同结果）", j(afterTwice) === j(baseline) && r2.restored["opensoul.db:agent_messages"] === 1, `msg行数=${afterTwice.messages.length}（禁重复）`);
assert("快照 ID 唯一（同秒不撞名）", r1.snapshot_id !== r2.snapshot_id, `${r1.snapshot_id} vs ${r2.snapshot_id}`);

// ── 5. skip 策略实证：改动保留（同名冲突=保留本机） ────────────────────
run(SOURCES.opensoulDb, "UPDATE agent_sessions SET title=? WHERE id=?", ["skip策略不覆盖", TEST_SID]);
restoreBundle(bundleA, "skip");
const afterSkip = stateDigest(TEST_SID);
assert("skip 策略不覆盖同名", afterSkip.session[0].title === "skip策略不覆盖", afterSkip.session[0].title);

// ── 6. 一键回滚（快照=整表复原）→ 回到改动后状态（两段式 token 链同款） ──
const snapId = r1.snapshot_id;
function previewRollback(snapshotId) {
  const snap = listSnapshotFiles().find((s) => s.manifest.backup_id === snapshotId);
  if (!snap) throw new Error(`snapshot not found: ${snapshotId}`);
  return { manifest: snap.manifest, entry: { bundle_path: snap.path }, token: issueToken("rollback", snap.path) };
}
const rbPreview = previewRollback(snapId);
const rbEntry = consumeToken(rbPreview.token, "rollback");
const rb = restoreBundle(parseBundle(readFileSync(rbEntry.bundle_path)), "overwrite");
const afterRollback = stateDigest(TEST_SID);
assert("回滚到改动后状态（DB/文件级全等）", j(afterRollback) === j(mutated), `title=${afterRollback.session[0].title} restored=${j(rb.restored)}`);
assert("回滚幂等（重放同结果）", (() => { restoreBundle(parseBundle(readFileSync(rbEntry.bundle_path)), "overwrite"); return j(stateDigest(TEST_SID)) === j(afterRollback); })(), "两次回滚结果全等");
// 作用域铁则：恢复/回滚都不得伤作用域外数据（旁观者会话 B 原样）
assert("作用域外数据不受伤", (() => {
  const bRows = q(SOURCES.opensoulDb, "SELECT content FROM agent_messages WHERE session_id=?", [TEST_SID_B]);
  return bRows.length === 1 && String(bRows[0].content).startsWith("旁观者消息");
})(), "旁观者会话 B 原样");

// ── 7. 回滚后再恢复导出包=回到原始状态（数据完整一致收口） ─────────────
restoreBundle(bundleA, "overwrite");
const finalState = stateDigest(TEST_SID);
assert("终态==原始状态", j(finalState) === j(baseline), "导出→改→恢复→回滚→再恢复 全链一致");

// ── 8. 坏文件显式报错（禁吞） ────────────────────────────────────────
const expectThrow = (name, fn, codeSub) => {
  try { fn(); bad(name, "未抛错（应显式报错）"); }
  catch (e) {
    const isBackupErr = e instanceof BackupError;
    assert(name, isBackupErr && String(e.message).length > 0 && (!codeSub || e.code === codeSub), `${e.code}: ${e.message}`);
  }
};
expectThrow("坏文件报错：非 JSON", () => parseBundle("this is not json {{{"), "corrupt_json");
expectThrow("坏文件报错：截断文件", () => parseBundle(JSON.stringify(bundleA).slice(0, 500)), "corrupt_json");
expectThrow("坏文件报错：payload 篡改", () => {
  const tampered = JSON.parse(JSON.stringify(bundleA));
  tampered.payload.tables["opensoul.db:agent_messages"][0].content = "TAMPERED";
  parseBundle(JSON.stringify(tampered));
}, "corrupt_checksum");
expectThrow("坏文件报错：缺 format", () => parseBundle(JSON.stringify({ manifest: { version: 1 }, payload: { tables: {}, files: {} } })), "bad_format");
expectThrow("坏文件报错：版本不支持", () => parseBundle(JSON.stringify({ manifest: { format: "openmate-agent-backup", version: 99, payload_sha256: "x" }, payload: { tables: {}, files: {} } })), "bad_version");

// ── 9. 一次性 confirm_token 约（used→409 / 假票→404） ────────────────
{
  const tk = issueToken("import", fileA.path);
  consumeToken(tk, "import");
  let used409 = false;
  try { consumeToken(tk, "import"); } catch (e) { used409 = e.status === 409; }
  assert("confirm_token 一次性（used→409）", used409, "二次消费被拒");
  let fake404 = false;
  try { consumeToken("deadbeef", "import"); } catch (e) { fake404 = e.status === 404; }
  assert("假票被拒（→404）", fake404, "无效 token 被拒");
}

// ── 10. 迁移链：上传 climbing.top → 从 URL 拉回（复用既有 scp 上传链） ──
let remoteCleaned = false;
try {
  const pushed = await pushBundle(fileA.name);
  ok("上传 climbing.top", pushed.url);
  const pulled = await fetchBundleFromUrl(pushed.url);
  assert("从 URL 拉回校验（sha256 一致）", pulled.bundle.manifest.payload_sha256 === bundleA.manifest.payload_sha256, pulled.bundle.manifest.payload_sha256);
  execFileSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "ubuntu@49.232.220.234", `rm -f /var/www/html/wordpress/openmate-releases/${fileA.name}`], { timeout: 30000 });
  remoteCleaned = true;
  ok("云端测试文件已清理", fileA.name);
} catch (e) {
  bad("迁移链（上传→拉回）", e instanceof Error ? e.message : String(e));
  if (!remoteCleaned) {
    try { execFileSync("ssh", ["-o", "BatchMode=yes", "ubuntu@49.232.220.234", `rm -f /var/www/html/wordpress/openmate-releases/${fileA.name}`], { timeout: 30000 }); } catch { /* 清理 */ }
  }
}

// ── 11. 测试残留（专用测试会话连同产物行一起删；异常也保证清场） ────────
} catch (e) {
  bad("未捕获异常", e instanceof Error ? `${e.message}\n${e.stack || ""}` : String(e));
} finally {
  run(SOURCES.experiencesDb, "DELETE FROM experiences WHERE source_session=?", [TEST_SID]);
  run(SOURCES.memoryDb, "DELETE FROM memories WHERE session_id=?", [TEST_SID]);
  run(SOURCES.checkpointsDb, "DELETE FROM checkpoints WHERE session_id=?", [TEST_SID]);
  run(SOURCES.opensoulDb, "DELETE FROM session_tags WHERE session_id=?", [TEST_SID]);
  run(SOURCES.opensoulDb, "DELETE FROM agent_messages WHERE session_id=?", [TEST_SID]);
  run(SOURCES.opensoulDb, "DELETE FROM agent_sessions WHERE id=?", [TEST_SID]);
  // 旁观者会话 B 清
  run(SOURCES.opensoulDb, "DELETE FROM agent_messages WHERE session_id=?", [TEST_SID_B]);
  run(SOURCES.opensoulDb, "DELETE FROM agent_sessions WHERE id=?", [TEST_SID_B]);
  // MEMORY.md 测试标记剥除（幂等）
  if (existsSync(mdPath)) {
    writeFileSync(mdPath, readFileSync(mdPath, "utf8").split("\n").filter((l) => l.trim() !== "__BACKUP_VERIFY_MARKER__").join("\n"));
  }
}
const leftover = stateDigest(TEST_SID);
assert("测试残留清零", leftover.session.length === 0 && leftover.messages.length === 0 && leftover.checkpoints.length === 0 && leftover.memories.length === 0 && leftover.experiences.length === 0, "6 表全清");
assert("MEMORY.md 终态=原样", (leftover.memoryMd ?? "") === (baseline.memoryMd ?? ""), `len=${(leftover.memoryMd || "").length}`);

// ── 告落盘 ──────────────────────────────────────────────────────────
const report = { when: new Date().toISOString(), total: results.length, failed, results };
writeFileSync("/home/climbing/.hermes/cache/scratch/agent-backup-verify.json", JSON.stringify(report, null, 2));
console.log(`\n== 结果：${results.length - failed}/${results.length} 通过 ==`);
process.exit(failed === 0 ? 0 : 1);