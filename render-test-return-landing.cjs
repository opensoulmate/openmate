// 回归钉：回来落点 / 未读直达 / Pi 恢复 / 「历史会话」拆除（B1 B2 B3 C1 C2 拆除令）
// 编译：tsc transpileModule → require 真实调用（render-test-user-message.cjs 同款纪律）。
// 覆盖：①store 回来落点（lastSessionByAgent 记录/恢复目标）②setActiveAgentId 不清会话
//       ③未读直达目标 ④chat-entry-filter 动态判定（Pi 在列、无硬名单）
//       ⑤接线钉（toggleAgent 恢复/迁移乐观上树/未读徽标直达/拆除零残留）
const ts = require('typescript');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = __dirname;
const outDir = fs.mkdtempSync(path.join(ROOT, '.return-landing-'));
process.on('exit', () => { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} });

// node 环境 stub（theme/app-store 浏览器全局）
global.localStorage = global.localStorage || { getItem: () => null, setItem: () => {}, removeItem: () => {} };
global.window = global.window || { location: { hostname: 'localhost', pathname: '/chat' } };
global.document = global.document || { documentElement: { classList: { add() {}, remove() {} }, setAttribute() {}, style: { setProperty() {} } }, addEventListener() {}, removeEventListener() {} };

function compile(relSrc, relOut) {
  const src = fs.readFileSync(path.join(ROOT, relSrc), 'utf8');
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: relSrc,
  });
  const outFile = path.join(outDir, relOut);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, outputText);
  return outFile;
}

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (typeof request === 'string' && request.startsWith('@/')) {
    request = path.join(outDir, request.slice(2)) + '.js';
  }
  return origResolve.call(this, request, ...args);
};

let failed = 0;
function assert(cond, name) {
  if (cond) { console.log('PASS:', name); }
  else { failed++; console.log('FAIL:', name); }
}

// ── ④ chat-entry-filter 动态判定（Pi 恢复，无硬名单） ──
const { chatEntryAllowed } = require(compile('src/lib/chat-entry-filter.ts', 'lib/chat-entry-filter.js'));
assert(chatEntryAllowed('pi', { id: 'pi-agent', acp_id: 'pi', kind: 'agent', available: true, support_tier: 'e2e-ok' }) === true,
  '④Pi 在对话入口（动态判定：装+mimo 脑/凭据+可用）');
assert(chatEntryAllowed('pi-agent', { id: 'pi-agent', acp_id: 'pi', kind: 'agent', available: true, support_tier: 'e2e-ok' }) === true,
  '④pi-agent 目录 id 同样在列');
assert(chatEntryAllowed('gemini', { id: 'gemini', kind: 'agent', available: true, support_tier: 'needs-credentials' }) === false,
  '④缺凭据不进（动态条件，非硬名单）');
assert(chatEntryAllowed('x', { id: 'x', kind: 'model-direct', available: true, support_tier: 'e2e-ok' }) === false,
  '④非 agent（裸模型）不进');
assert(chatEntryAllowed('x', { id: 'x', kind: 'agent', available: false, support_tier: 'e2e-ok' }) === false,
  '④不可用不进');
const cefSrc = fs.readFileSync(path.join(ROOT, 'src/lib/chat-entry-filter.ts'), 'utf8');
const cefMod = require(compile('src/lib/chat-entry-filter.ts', 'lib/chat-entry-filter2.js'));
assert(typeof cefMod.CHAT_ENTRY_UNUSABLE === 'undefined' && !/= new Set\(\[?"pi"/.test(cefSrc), '④硬名单已删（永不 hard-block 任何 agent）');

// ── ① ② store 回来落点（zustand 真实 store；theme 依赖打桩） ──
fs.writeFileSync(path.join(outDir, 'lib/theme.js'), "exports.getStoredTheme = () => 'dark'; exports.applyTheme = () => {};");
const { useAppStore } = require(compile('src/stores/app-store.ts', 'stores/app-store.js'));
const S = useAppStore.getState;
// 发送场景（B3 前半）：在 A 的会话 S1 聊完
S().setActiveSession('S1', 'A', { sessionName: 'S1' });
assert(S().lastSessionByAgent['A'] === 'S1', '①setActiveSession 记录 agent→最近会话');
// 切到 B 的会话 T（切走）
S().setActiveSession('T', 'B', { sessionName: 'T' });
assert(S().lastSessionByAgent['B'] === 'T', '①切换后双方最近会话各自记录');
// 回来落点（B3 后半）：点 A 行=恢复目标必须是 S1（刚聊的会话）
assert(S().lastSessionByAgent['A'] === 'S1', '①切走再回来恢复目标=原会话 S1（B3 回归钉）');
// soulmate（agentId=null）以 'soulmate' 为键
S().setActiveSession('S2', null, {});
assert(S().lastSessionByAgent['soulmate'] === 'S2', '①soulmate 最近会话按 soulmate 键记录');
// setActiveAgentId 不清 activeSessionId（修前 toggleAgent 清空会话=空白页根因）
S().setActiveSession('S3', 'A', {});
S().setActiveAgentId('B');
assert(S().activeSessionId === 'S3', '②setActiveAgentId 不触碰 activeSessionId（不落空白页）');
// 未读直达请求存取
S().setPendingUnreadJump({ sessionId: 'S3', count: 2 });
assert(S().pendingUnreadJump && S().pendingUnreadJump.sessionId === 'S3' && S().pendingUnreadJump.count === 2, '③pendingUnreadJump 存取');
S().setPendingUnreadJump(null);
assert(S().pendingUnreadJump === null, '③pendingUnreadJump 清除');

// ── ③ 未读直达目标 ──
const { firstUnreadIndex } = require(compile('src/lib/unread-jump.ts', 'lib/unread-jump.js'));
assert(firstUnreadIndex(20, 2) === 18, '③未读2条→定位第18条（第一条未读）');

// ── 删除落点（2026-11-21 用户报障：删除后聊天窗不跳转） ──
const { flattenTreeSessions, pickDeleteLanding } = require(compile('src/lib/session-landing.ts', 'lib/session-landing.js'));
const flat = flattenTreeSessions([
  { id: 'A', sessions: [{ id: 's1' }, { id: 's2' }, { id: 's3' }] },
  { id: 'B', sessions: [{ id: 't1' }] },
]);
assert(flat.length === 4 && flat[1].sessionId === 's2' && flat[3].agentId === 'B', '删除①树序展平（agent 序×会话序）');
const l1 = pickDeleteLanding(flat, 's2');
assert(l1 && l1.sessionId === 's3', '删除②删当前（中间）→落下一个 s3');
const l2 = pickDeleteLanding(flat, 's3');
assert(l2 && l2.sessionId === 't1', '删除③删当前（跨 agent 边界）→落下一个 t1');
const l3 = pickDeleteLanding(flat, 't1');
assert(l3 && l3.sessionId === 's3', '删除④删最后一条→落上一个 s3');
assert(pickDeleteLanding([{ sessionId: 'only', agentId: 'A' }], 'only') === null, '删除⑤删唯一会话→null=新建会话空态');
const l5 = pickDeleteLanding(flat, 'ghost-id');
assert(l5 && l5.sessionId === 't1', '删除⑥删不在树的 id→落最后一条');

// ── ⑤ 接线钉（源码级） ──
const shellSrc = fs.readFileSync(path.join(ROOT, 'src/components/app-shell.tsx'), 'utf8');
const tgStart = shellSrc.indexOf('const toggleAgent');
const tgEnd = shellSrc.indexOf('const toggleSourceGroup', tgStart);
const tgSrc = shellSrc.slice(tgStart, tgEnd);
assert(tgSrc.includes('lastSessionByAgent'), '⑤toggleAgent 接线：恢复最近会话');
assert(tgSrc.includes('setActiveAgentId'), '⑤toggleAgent 接线：无会话时只设 agentId');
assert(!tgSrc.replace(/\/\/[^\n]*/g, '').includes('setActiveSession(null'), '⑤toggleAgent 不再清空 activeSessionId（B1 根修）');
assert(shellSrc.includes('onUnreadJump='), '⑤app-shell 接线：未读徽标直达');
assert(shellSrc.includes('setPendingUnreadJump'), '⑤app-shell 接线：直达请求入 store');

const ccSrc2 = fs.readFileSync(path.join(ROOT, 'src/app/(app)/chat/chat-client.tsx'), 'utf8');
const migStart = ccSrc2.indexOf('const handleTempSessionMigration');
const migEnd = ccSrc2.indexOf('Connect a single session', migStart);
const migSrc = ccSrc2.slice(migStart, migEnd);
assert(migSrc.includes('setSidebarAgents'), '⑤迁移乐观上树：刚聊会话立刻树里可见（含 temp 迁移后）');
assert(ccSrc2.includes('pendingUnreadJump'), '⑤chat-client 接线：未读直达定位');

const ctSrc2 = fs.readFileSync(path.join(ROOT, 'src/components/conversation-tree.tsx'), 'utf8');
assert(ctSrc2.includes('onUnreadJump'), '⑤conversation-tree 接线：badge 直达回调');
assert(ctSrc2.includes('跳到未读消息'), '⑤badge 可点击直达（标题可见语义）');

// 删除落点接线钉
assert(shellSrc.includes('pickDeleteLanding'), '删除⑦app-shell 删当前会话→落点跳转接线');
assert(shellSrc.includes('setActiveSession(null, st.activeAgentId, {})'), '删除⑦删唯一会话→新建会话空态接线');
const delStart = ccSrc2.indexOf('const deleteSession');
const delEnd = ccSrc2.indexOf('const loadHistory', delStart);
assert(ccSrc2.slice(delStart, delEnd).includes('pickDeleteLanding'), '删除⑦chat-client 删除回调落点接线');
const lhStart = ccSrc2.indexOf('const loadHistory');
const lhEnd = ccSrc2.indexOf('}, [sessionDataMap]);', lhStart);
const lhSrc = ccSrc2.slice(lhStart, lhEnd);
const lhCode = lhSrc.replace(/\/\/[^\n]*/g, '');
assert(lhCode.includes('r.status === 404'), '删除⑧404=已删→走空态分支');
assert(lhCode.indexOf('updateSessionMessages(sessionId, () => [])') > lhCode.indexOf('r.status === 404'), '删除⑧404 清空已删内容（不许留窗上）');

// ── 拆除钉（用户令 2026-11-21：「历史会话」分组=未授权结构，整组拆除） ──
assert(!shellSrc.includes('HISTORY_GROUP_ID'), '拆除①app-shell 零 HISTORY_GROUP_ID');
assert(!ctSrc2.includes('HISTORY_GROUP_ID'), '拆除①conversation-tree 零 HISTORY_GROUP_ID');
assert(!shellSrc.includes("sidebar.historyGroup"), '拆除①侧栏零「历史会话」分组（i18n 键不接线）');
assert(!ccSrc2.includes('HISTORY_GROUP_ID'), '拆除①chat-client 零 HISTORY_GROUP_ID 引用');
assert(!ctSrc2.includes("kind === 'history'") && !ctSrc2.includes("kind !== 'history'"), '拆除①树渲染零 history 分组特判');
assert(!shellSrc.includes("kind: 'history'"), '拆除②死/被过滤 agent 会话不进侧栏（零归档组）');

console.log(failed === 0 ? 'ALL PASS' : `FAILED: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
