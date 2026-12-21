#!/usr/bin/env node
/* verify_acting_runner_node — 真机实测：browser-task-runner.ts 核验区直驱验证。
 *
 * 操作后核验（Verifying After Acting，openSkydive Top3-②）在应用通道 runner 的真机验收：
 * 编译真源码（npx tsc）→ Node 直驱 TaskRunner.prototype.verifyAfterActing，页面脚本在
 * vm 里真执行（真 document.querySelector/el.value 比对逻辑），只有浏览器本体是桩：
 * - fill 填错格子（读回不符）→ 真抛「× 核验未通过…已停在该步（不自夸完成）」；
 * - fill 正确 → ✓ 核验回执；敏感值零回显（断言消息里无值）；
 * - type+submit → 拉新帧留证（webviewCapture 同通道）；click 拉不到帧=如实⚠未核验；
 * - goto URL 读回比对；非关键步零行为变化。
 * 用法：node validation/verify_acting_runner_node.cjs
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');   // openmate 仓根（src/lib 真源码）
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'brt-verify-'));

let PASS = 0;
let FAIL = 0;
function check(name, cond, detail = '') {
  if (cond) {
    PASS += 1;
    console.log(`  PASS ${name}`);
  } else {
    FAIL += 1;
    console.log(`  FAIL ${name}  ${detail}`);
  }
}

// ── 编译真源码（browser-task-runner.ts + 局部依赖）────────────────────────
try {
  execFileSync('npx', ['tsc', 'src/lib/browser-task-runner.ts', '--outDir', OUT,
    '--module', 'commonjs', '--target', 'es2020', '--moduleResolution', 'node',
    '--esModuleInterop', '--skipLibCheck', '--rootDir', 'src/lib'],
  { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] });
} catch (e) {
  // 已知预存类型错误（vault 区 ResolveResult.reason，非本任务引入）不阻断 emit
  const msg = String(e.stderr || e.message || '');
  if (!fs.existsSync(path.join(OUT, 'browser-task-runner.js'))) {
    console.error('编译失败（无可执行产物）：\n' + msg.slice(0, 800));
    process.exit(1);
  }
  console.log('（tsc 报预存类型错误但已 emit——vault 区 ResolveResult.reason，非本核验区）');
}
const { TaskRunner } = require(path.join(OUT, 'browser-task-runner.js'));
check('真源码已编译并加载（TaskRunner 可直驱）', typeof TaskRunner === 'function');

// ── vm 假页面（document.querySelector 真实取值比对逻辑在 vm 里真执行）─────
function fakeBridge(dom, opts = {}) {
  const ctx = vm.createContext({
    document: {
      querySelector: (sel) => (Object.prototype.hasOwnProperty.call(dom, sel)
        ? { value: dom[sel] } : null),
    },
  });
  return {
    webviewExec: async (tabId, code) => ({ ok: true, result: vm.runInContext(code, ctx) }),
    webviewInput: async () => ({ ok: true }),
    webviewNav: async () => ({ ok: true }),
    webviewCapture: async () => (opts.captureFail
      ? { ok: false, error: 'webview 已关闭' }
      : { ok: true, dataUrl: 'data:image/png;base64,' + Buffer.from('PNG').toString('base64') }),
  };
}

(async () => {
  const runner = Object.create(TaskRunner.prototype);
  const baseResult = { typed_into: '#amount', chars: 3, submitted: false, title: 'T', url: 'u' };

  // A. fill 读回一致 → ✓ 显式回执（note 首行）
  let r = await runner.verifyAfterActing(
    fakeBridge({ '#amount': '300' }), 1, 'fill', { selector: '#amount', text: '300' },
    { ...baseResult });
  check('A fill 正确 → ✓ 核验：读回一致', r.verify === 'passed'
    && String(r.note).startsWith('✓ 核验：读回一致（3 字符）'), JSON.stringify(r));

  // B. fill 填错格子（值被截断/落到别处）→ 真抛 × 核验未通过 + 停步
  let thrown = null;
  try {
    await runner.verifyAfterActing(
      fakeBridge({ '#amount': '30' }), 1, 'fill', { selector: '#amount', text: '300' },
      { ...baseResult });
  } catch (e) {
    thrown = String(e.message || e);
  }
  check('B 填错真拦：× 核验未通过+读回不一致', !!thrown && thrown.includes('× 核验未通过')
    && thrown.includes('读回不一致（预期 3 字符，实际 2 字符）'), thrown);
  check('B 停在该步不自夸完成', !!thrown && thrown.includes('已停在该步（不自夸完成）'), thrown);
  check('B 敏感值零回显（消息只有长度）', !!thrown && !thrown.includes('300') && !thrown.includes('"30"'), thrown);

  // C. fill 目标元素不存在（操作未生效）→ × 停步
  thrown = null;
  try {
    await runner.verifyAfterActing(
      fakeBridge({}), 1, 'fill', { selector: '#gone', text: '1' }, { ...baseResult });
  } catch (e) {
    thrown = String(e.message || e);
  }
  check('C 元素消失 → × 核验未通过（操作未生效）', !!thrown && thrown.includes('目标元素不存在'), thrown);

  // D. type+submit（提交后页面可能跳转）→ 拉新帧留证（webviewCapture 同通道）
  r = await runner.verifyAfterActing(
    fakeBridge({}), 1, 'type', { selector: '#c', text: 'x', submit: true },
    { typed_into: '#c', chars: 1, submitted: true });
  check('D 提交步 → ✓ 新帧留证（不误判停步）', r.verify === 'passed'
    && String(r.note).startsWith('✓ 核验：新帧留证') && !!r.data_url, JSON.stringify({ ...r, data_url: '…' }));

  // E. click 拉不到新帧 → 如实 ⚠ 未核验（动作照算，不装过）
  r = await runner.verifyAfterActing(
    fakeBridge({}, { captureFail: true }), 1, 'click', { selector: '#s' }, { clicked: '#s' });
  check('E 新帧拉取失败 → ⚠ 未核验（如实不装过）', r.verify === 'unverified'
    && String(r.note).startsWith('⚠ 未核验：新帧拉取失败'), JSON.stringify(r));

  // F. goto URL 读回比对（一致 ✓ / 不一致 × 停步）
  r = await runner.verifyAfterActing(
    fakeBridge({}), 1, 'goto', { url: 'https://a.example.com/form' },
    { url: 'https://a.example.com/form', title: 'T' });
  check('F goto URL 读回一致 → ✓', r.verify === 'passed'
    && String(r.note).startsWith('✓ 核验：URL 读回一致'), JSON.stringify(r));
  thrown = null;
  try {
    await runner.verifyAfterActing(
      fakeBridge({}), 1, 'goto', { url: 'https://a.example.com/form' },
      { url: 'https://other.example.com/err', title: 'T' });
  } catch (e) {
    thrown = String(e.message || e);
  }
  check('F goto 跳错页 → × 核验未通过+停步', !!thrown && thrown.includes('URL 读回不一致')
    && thrown.includes('已停在该步'), thrown);

  // G. 非关键步（snapshot）零行为变化
  const snap = { text: 'hi', url: 'u', title: 'T' };
  r = await runner.verifyAfterActing(fakeBridge({}), 1, 'snapshot', {}, { ...snap });
  check('G 非关键步零行为变化（结果原样）', r.verify === undefined
    && r.text === 'hi' && !('note' in r), JSON.stringify(r));

  fs.rmSync(OUT, { recursive: true, force: true });
  console.log(`\n== runner 核验区真机结果: ${PASS} PASS / ${FAIL} FAIL ==`);
  process.exit(FAIL === 0 ? 0 : 1);
})();
