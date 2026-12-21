// 设置面板「应用级偏好 + 隐私模式」真组件渲染测试（openSkydive Top3-③，borrow-list #8/#7 UI 面）
// 编译：tsc transpileModule（settings-client.tsx 导入闭包真编译）→ react-dom/server 真渲染
// 桩只限框架管道（next/navigation 路由上下文、next/dynamic 动态壳）；被验面全部真实：
// openface SettingCard/Toggle/TextInput + i18next 真词条 + 本任务新增两张 SettingCard。
// 覆盖：①隐私模式卡（开关+白名单输入+保存钮）②应用偏好卡（列表/空态+增删入口）
//       ③不改确认语义文案在场（偏好≠免确认）④既有三模式/每步必问卡不回归。
const ts = require('typescript');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = __dirname;
const SRC = path.join(ROOT, 'src');
const outDir = fs.mkdtempSync(path.join(ROOT, '.scoped-prefs-'));
process.on('exit', () => { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} });

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`✅ ${name} :: ${detail.slice(0, 120)}`); }
  else { fail++; console.log(`❌ ${name} :: ${detail.slice(0, 200)}`); }
}

// ── 导入闭包编译（相对/@ 别名真源递归；JSON 原样；node_modules 直通）────────
const compiled = new Map();   // realSrc -> outFile
const jsonFiles = new Set();

function srcFor(spec, fromSrc) {
  let base;
  if (spec.startsWith('@/')) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith('.')) {
    const from = fromSrc && !fromSrc.endsWith('.json') ? fromSrc : path.join(SRC, '_');
    base = path.resolve(path.dirname(from), spec);
  } else return null;
  for (const cand of [base, base + '.ts', base + '.tsx', base + '.json',
                      path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
  }
  return null;
}

function walk(src) {
  if (compiled.has(src) || jsonFiles.has(src)) return;
  if (src.endsWith('.json')) { jsonFiles.add(src); return; }
  const text = fs.readFileSync(src, 'utf8');
  const outRel = path.relative(SRC, src).replace(/\.tsx?$/, '.js');
  const outFile = path.join(outDir, outRel);
  const { outputText } = ts.transpileModule(text, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020, esModuleInterop: true,
    }, fileName: src,
  });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, outputText);
  compiled.set(src, outFile);
  const specs = [...text.matchAll(/(?:from\s*|import\s*\(\s*|require\(\s*)['"]([^'"]+)['"]/g)]
    .map((m) => m[1]);
  for (const spec of specs) {
    const dep = srcFor(spec, src);
    if (dep) walk(dep);
  }
}

walk(path.join(SRC, 'app/(app)/settings/settings-client.tsx'));
console.log(`compiled closure: ${compiled.size} modules + ${jsonFiles.size} json`);

// ── 框架管道桩（被验面不桩）────────────────────────────────────────
const stubNav = path.join(outDir, '_stub_next_navigation.js');
fs.writeFileSync(stubNav, 'module.exports = { useRouter: () => ({ push() {}, back() {}, replace() {}, prefetch() {} }), usePathname: () => "/settings", useSearchParams: () => new URLSearchParams() };');
const stubDyn = path.join(outDir, '_stub_next_dynamic.js');
fs.writeFileSync(stubDyn, `const React = require('react');
module.exports = function dynamic(_fn, opts) {
  const C = function DynamicStub() { return opts && opts.ssr === false ? null : React.createElement('div', { 'data-dynamic': '1' }); };
  return C;
};`);

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request === 'next/navigation') return stubNav;
  if (request === 'next/dynamic') return stubDyn;
  if (typeof request === 'string') {
    const parentFile = (args[0] && args[0].filename) || '';
    const outFileToSrc = new Map([...compiled.entries()].map(([s, o]) => [o, s]));
    const fromSrc = outFileToSrc.get(parentFile) || '';
    let real = null;
    if (request.startsWith('@/')) real = srcFor(request, '');
    else if (request.startsWith('.')) real = srcFor(request, fromSrc);
    if (real && jsonFiles.has(real)) return real;
    if (real && compiled.has(real)) return compiled.get(real);
  }
  return origResolve.call(this, request, ...args);
};

// ── 窗口/存储桩（SSR 渲染 + active=tools 分区）────────────────────────
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.window = {
  location: { hash: '#tools', hostname: 'localhost', href: 'http://localhost:3000/settings' },
  localStorage: globalThis.localStorage,
  innerWidth: 1440,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  addEventListener() {}, removeEventListener() {},
};
globalThis.document = {
  title: '',
  documentElement: { lang: '', style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' }, classList: { add() {}, remove() {}, toggle() {}, contains: () => false } },
  addEventListener() {}, removeEventListener() {},
  body: { style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' }, classList: { add() {}, remove() {}, toggle() {} } },
  head: { appendChild() {}, removeChild() {} },
  createElement: () => ({ style: {}, setAttribute() {}, removeAttribute() {} }),
};
try { globalThis.navigator = { language: "zh-CN", userAgent: "render-test" }; } catch (_) {}
globalThis.getComputedStyle = () => ({ fontSize: '16px', getPropertyValue: () => '' });

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

let markup = '';
try {
  const settingsFile = compiled.get(path.join(SRC, 'app/(app)/settings/settings-client.tsx'));
  const mod = require(settingsFile);
  const Comp = mod.SettingsClient || mod.default;
  markup = renderToStaticMarkup(React.createElement(Comp));
} catch (e) {
  // SidebarProvider/toast 上下文缺失（pitfall 0b）→ 用真 Provider 包一层重试
  console.log('render attempt 1 failed:', String(e).slice(0, 200), (e.stack||'').split('\n').slice(0,5).join(' | '));
  try {
    const settingsFile = compiled.get(path.join(SRC, 'app/(app)/settings/settings-client.tsx'));
    const mod = require(settingsFile);
    const Comp = mod.SettingsClient || mod.default;
    const sidebarMod = require(compiled.get(path.join(SRC, 'components/ui/sidebar.tsx')));
    const toastMod = compiled.get(path.join(SRC, 'components/toast-provider.tsx'));
    const ToastProvider = toastMod ? require(toastMod).ToastProvider : null;
    let tree = React.createElement(Comp);
    if (ToastProvider) tree = React.createElement(ToastProvider, {}, tree);
    if (sidebarMod.SidebarProvider) tree = React.createElement(sidebarMod.SidebarProvider, {}, tree);
    markup = renderToStaticMarkup(tree);
  } catch (e2) {
    console.log('render failed:', String(e2).slice(0, 200), (e2.stack||'').split('\n').slice(0,6).join(' | '));
  }
}

// ── 断言（被验元素：本任务两张卡 + 既有卡不回归）────────────────────────
check('隐私模式卡片真渲染（标题在场）', markup.includes('隐私模式（单应用可见性）'));
check('白名单输入提示真渲染', markup.includes('可见应用白名单'));
check('白名单保存钮真渲染', markup.includes('保存白名单'));
check('隐私模式说明含「不是沙箱」如实声明', markup.includes('不是沙箱'));
check('应用偏好卡片真渲染（标题在场）', markup.includes('应用级偏好（按应用作用域）'));
check('偏好空态真渲染（列表入口可见）', markup.includes('暂无应用偏好'));
check('偏好新增入口真渲染（记一条）', markup.includes('记一条'));
check('偏好不改确认语义文案在场', markup.includes('偏好不改变任何安全确认'));
check('既有三模式卡不回归', markup.includes('任务默认模式'));
check('既有每步必问卡不回归', markup.includes('每步必问'));

console.log(`\n${fail === 0 ? '✅ ALL PASS' : '❌ FAIL'} ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
