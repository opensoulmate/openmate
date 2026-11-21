// 回归钉：历史加载提速面（A3 合并去重线性化 / A5 性能 mark / 渐进渲染）
// 编译：tsc transpileModule → require 真实调用（render-test-user-message.cjs 同款纪律）。
// 覆盖：①extractViewData 去重/分类语义+线性化 ②parseFileChanges 快路径+Set 去重
//       ③perf-marks 打点唯一+报表 ④unread-jump/progressive-render 纯函数
//       ⑤接线钉（chat-client/splash-gate/conversation-tree/use-visibility-poll/opensoul 读路径）
const ts = require('typescript');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = __dirname;
const outDir = fs.mkdtempSync(path.join(ROOT, '.perf-hist-'));
process.on('exit', () => { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} });

// node 环境 stub（theme/app-store 只读 localStorage/document）
global.localStorage = global.localStorage || { getItem: () => null, setItem: () => {}, removeItem: () => {} };
global.window = global.window || { location: { hostname: 'localhost' } };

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

// ── 纯函数面 ──
const { firstUnreadIndex } = require(compile('src/lib/unread-jump.ts', 'lib/unread-jump.js'));
assert(firstUnreadIndex(10, 3) === 7, '④firstUnreadIndex 未读3条→跳第7条');
assert(firstUnreadIndex(10, 0) === 9, '④count<1 兜底跳最后一条');
assert(firstUnreadIndex(2, 99) === 0, '④越界夹紧到 0');

const { perfMark, perfReport } = require(compile('src/lib/perf-marks.ts', 'lib/perf-marks.js'));
perfMark('tree-visible');
perfMark('tree-visible'); // 二次打点必须忽略
const rep = perfReport();
assert(rep.entries.filter(e => e.name === 'tree-visible').length === 1, '③perfMark 唯一（重复打点忽略）');
assert(rep.navToMessages === null, '③messages 未见=报表 null（不谎报）');
perfMark('messages-visible');
assert(perfReport().navToMessages !== null, '③messages 可见后报表有数');

const { bumpHistoryEpoch, getHistoryEpoch, deriveWindow } = require(compile('src/app/(app)/chat/progressive-render.ts', 'chat/progressive-render.js'));
const e0 = getHistoryEpoch();
bumpHistoryEpoch();
assert(getHistoryEpoch() === e0 + 1, '④bumpHistoryEpoch 单调+1（整表替换重置信号）');
// 首帧即窗口（2026-11-21 真机实测教训：effect 重置=首帧仍全量渲染，渐进失效）：
// resetKey 变化的同一次派生就必须返回窗口下标，不许先全量再缩窗
const w1 = deriveWindow({ key: '', total: 0, hidden: 0 }, 's1:1', 400);
assert(w1.hidden === 340, '④首帧即窗口：整表 400 条 → 首帧只渲染尾部 60 条');
const w2 = deriveWindow(w1, 's1:1', 401);
assert(w2.hidden === 340, '④流式追加 +1 条：已渲染头部保持（不重置回全量）');
const w3 = deriveWindow({ key: '', total: 0, hidden: 0 }, 's1:1', 400);
const w4 = deriveWindow(w3, 's1:2', 400);
assert(w4.hidden === 340, '④epoch 变化（整表替换）：窗口重置到新尾部');
const w5 = deriveWindow({ key: 's', total: 400, hidden: 340 }, 's', 20);
assert(w5.hidden === 0, '④总数缩水：hidden 夹紧到 0');

// ── extractViewData（message-views 编译整文件需 React 依赖，切片真实函数体） ──
const mvSrc = fs.readFileSync(path.join(ROOT, 'src/components/message-views.tsx'), 'utf8').split('\n');
const evStart = mvSrc.findIndex(l => l.startsWith('export function extractViewData'));
const evEnd = mvSrc.findIndex((l, i) => i > evStart && /^(export |function |const |interface |type )/.test(l));
eval(ts.transpileModule(mvSrc.slice(evStart, evEnd).join('\n').replace('export function', 'function'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText);

function mkMsgs(n) {
  const msgs = [];
  for (let i = 0; i < n; i++) {
    msgs.push({
      id: 'm' + i,
      role: i % 2 ? 'agent' : 'user',
      timestamp: new Date(1700000000000 + i * 1000),
      parts: [
        { type: 'text', text: `看 https://example.com/doc/${i % 50} 与 https://dup.example.com/x 与 MEDIA:/tmp/out-${i % 20}.html` },
        { type: 'text', text: '```ts // src/same-file.ts\nconst x = 1;\n```' },
      ],
    });
  }
  return msgs;
}
const small = extractViewData(mkMsgs(400));
// 去重语义：dup 链接全量只留 1 条；MEDIA 路径 20 个互异去重
assert(small.linkItems.filter(l => l.url === 'https://dup.example.com/x').length === 1, '①链接去重（重复 URL 只留1条）');
assert(new Set(small.linkItems.map(l => l.url)).size === small.linkItems.length, '①链接无重复（Set 语义）');
assert(small.fileAttachments.filter(f => f.filePath === '/tmp/out-0.html').length === 1, '①MEDIA 路径去重');
// 分类语义：html=文档类、无归类=其他（与修前 .includes 排除语义等价）
assert(small.docAttachments.length + small.otherAttachments.length + small.imageAttachments.length + small.videoAttachments.length + small.audioAttachments.length >= small.fileAttachments.length, '①分类全覆盖');

// 线性化实测：400 → 4000 条耗时比 < 30×（修前二次去重应 > 60×）
const t0 = process.hrtime.bigint();
extractViewData(mkMsgs(400));
const t1 = process.hrtime.bigint();
extractViewData(mkMsgs(4000));
const t2 = process.hrtime.bigint();
const smallMs = Number(t1 - t0) / 1e6, bigMs = Number(t2 - t1) / 1e6;
const ratio = bigMs / Math.max(smallMs, 0.01);
console.log(`   extractViewData 400条=${smallMs.toFixed(2)}ms 4000条=${bigMs.toFixed(2)}ms 比值=${ratio.toFixed(1)}x`);
assert(ratio < 30, `①合并去重线性化（10× 数据耗时比 ${ratio.toFixed(1)}x < 30x）`);

// ── parseFileChanges（chat-client 切片真实函数体） ──
const ccSrc = fs.readFileSync(path.join(ROOT, 'src/app/(app)/chat/chat-client.tsx'), 'utf8');
const pfStart = ccSrc.indexOf('function parseFileChanges');
const pfEnd = ccSrc.indexOf('\n// Cost calculation', pfStart);
eval(ts.transpileModule(ccSrc.slice(pfStart, pfEnd), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText);
assert(parseFileChanges('普通文本，没有任何 diff 或代码块标记').length === 0, '②快路径：纯文本零正则返回 []');
const fc = parseFileChanges('```ts // src/a.ts\nconst a = 1;\n```\n```ts // src/a.ts\nconst a = 2;\n```');
assert(fc.length === 1 && fc[0].path === 'src/a.ts', '②代码块同名文件 Set 去重只留1条');
const fd = parseFileChanges('--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1 +1 @@\n-x\n+y\n\n```ts // src/b.ts\nconst b = 1;\n```');
assert(fd.filter(f => f.path === 'src/b.ts').length === 1, '②diff 与代码块同名不重复');

// ── 接线钉（源码级：改动拆线即断） ──
assert(ccSrc.includes('historyInflight'), '⑤chat-client 接线：loadHistory 在途合并');
assert(ccSrc.includes('bumpHistoryEpoch()'), '⑤chat-client 接线：整表替换重置渐进窗口');
assert(ccSrc.includes('useProgressiveRenderStart'), '⑤chat-client 接线：渐进渲染窗口');
assert(ccSrc.includes("perfMark('messages-visible')"), '⑤chat-client 接线：消息可见打点');
assert(ccSrc.includes('firstUnreadIndex'), '⑤chat-client 接线：未读直达目标');
const spSrc = fs.readFileSync(path.join(ROOT, 'src/components/splash-gate.tsx'), 'utf8');
assert(spSrc.includes('RELEASE_BUDGET_MS'), '⑤splash-gate 接线：固定预算渐进放行');
assert(spSrc.includes("perfMark('splash-dismiss')"), '⑤splash-gate 接线：放行打点');
assert(spSrc.includes('setPhase(\'fail\')'), '⑤splash-gate 铁律：失败仍显式提示');
const ctSrc = fs.readFileSync(path.join(ROOT, 'src/components/conversation-tree.tsx'), 'utf8');
assert(ctSrc.includes("perfMark('tree-visible')"), '⑤conversation-tree 接线：树可见打点');
const uvSrc = fs.readFileSync(path.join(ROOT, 'src/hooks/use-visibility-poll.ts'), 'utf8');
assert(uvSrc.includes('initialDelayMs'), '⑤use-visibility-poll 接线：统计数字后补');
const hvSrc = fs.readFileSync(path.join(ROOT, 'src/components/health-widget.tsx'), 'utf8');
assert(hvSrc.includes('2500'), '⑤health-widget 接线：首拉延后');
// opensoul 读路径（显示所需字段/行）
const ssSrc = fs.readFileSync('/home/climbing/opensoul/src/api/sessions_api.py', 'utf8');
assert(ssSrc.includes("event_type IN ('user_input', 'llm_call', 'llm_response')"), '⑤轨迹读路径只取显示所需事件行');
assert(ssSrc.includes('\'"kiloMemory"\' not in raw'), '⑤memory marker 子串预检（无 marker 零解析）');

console.log(failed === 0 ? 'ALL PASS' : `FAILED: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
