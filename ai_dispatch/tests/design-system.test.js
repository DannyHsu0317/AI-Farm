'use strict';

// AI Farm V2.1 PR-A 设计系统底座单元测试：
//   1. icons.js 线性 SVG 合法性、无障碍属性、旧文件名映射
//   2. components.js 旧 members/*.png 头像中性回退兼容、自定义 data URL 保留、安全路径防护
//   3. statusTag / emptyBlock / memberCard 不再引用 assets/naiwa/
//   4. styles.css 深浅色令牌一致性、无 [data-theme="dark"] 残留、焦点与高对比度支持
//   5. index.html 主导航数量与悬浮窗保护未破坏
//   6. iOS Theme.swift / Components.swift / RootView.swift 设计令牌与入口契约

const fs = require('fs');
const path = require('path');

const Icons = require('../src/renderer/icons');
const Components = require('../src/renderer/components');

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log('  [PASS] ' + name); }
  else { fail += 1; console.error('  [FAIL] ' + name, detail !== undefined ? JSON.stringify(detail) : ''); }
}

const APP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(APP_ROOT, '..');

function main() {
  console.log('\n--- 1. 统一线性 SVG 图标库（icons.js）---');
  ok('图标库至少包含 25 个线性语义图标', Icons.ICON_NAMES.length >= 25, Icons.ICON_NAMES.length);
  const badSvgs = [];
  for (const name of Icons.ICON_NAMES) {
    const out = Icons.svg(name, { size: 18 });
    const valid = out.startsWith('<svg ') &&
      out.includes('viewBox="0 0 24 24"') &&
      out.includes('stroke="currentColor"') &&
      out.includes('aria-hidden="true"') &&
      out.includes('focusable="false"') &&
      !/<script|javascript:|https?:\/\//i.test(out);
    if (!valid) badSvgs.push(name);
  }
  ok('全部语义图标输出合法线性 SVG 且无脚本或外部 URL', badSvgs.length === 0, badSvgs);

  const labeledSvg = Icons.svg('home', { size: 20, label: '本地任务', className: 'navic' });
  ok('传入 label 时输出 role="img" 与 aria-label 且不含 aria-hidden',
    labeledSvg.includes('role="img"') && labeledSvg.includes('aria-label="本地任务"') &&
    !labeledSvg.includes('aria-hidden=') && labeledSvg.includes('class="ui-icon navic"'), labeledSvg);

  const distinctAlert = Icons.svg('alert-stalled', { size: 13 }) !== Icons.svg('alert-confirm', { size: 13 });
  ok('alert-stalled 与 alert-confirm 图标路径互斥', distinctAlert);

  const legacyKeys = Object.keys(Icons.LEGACY_ICON_MAP);
  const legacyBad = legacyKeys.filter(k => {
    const s = Icons.svg('assets/naiwa/' + k, { size: 16 });
    return !s.startsWith('<svg ') || s.includes('assets/naiwa');
  });
  ok('LEGACY_ICON_MAP 全部 ' + legacyKeys.length + ' 项旧路径映射为线性 SVG 且不含 assets/naiwa',
    legacyKeys.length >= 18 && legacyBad.length === 0, legacyBad);

  console.log('\n--- 2. 旧 members/*.png 头像中性回退与安全边界 ---');
  const defaultMembers = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'config', 'members.default.json'), 'utf8'));
  const memberEntries = Object.keys(defaultMembers).filter(k => !k.startsWith('_')).map(k => defaultMembers[k]);
  ok('读取到全部 6 个内置默认成员（含旧 avatar: members/*.png）',
    memberEntries.length === 6 && memberEntries.every(m => /^members\/.+\.png$/.test(m.avatar)), memberEntries.map(m => m.avatar));

  const legacyLeak = [];
  const metaLost = [];
  for (const m of memberEntries) {
    const resolved = Components.resolveMemberAvatar(m);
    const dataUri = Components.avatarOf(m);
    const html = Components.memberAvatarHtml(m, { size: 48, showStatusDot: true });
    const card = Components.memberCard(Object.assign({}, m, { status: '空闲', conn: '未验证', access: '手动交接' }), true);
    if (resolved.kind !== 'neutral' || !resolved.legacyFallback) legacyLeak.push(m.name + ':kind');
    if (!dataUri.startsWith('data:image/svg+xml;charset=utf-8,') || dataUri.includes('assets/naiwa')) legacyLeak.push(m.name + ':uri');
    if (html.includes('assets/naiwa') || !html.includes('data-avatar-kind="neutral"') || !html.includes('member-av-mono')) legacyLeak.push(m.name + ':html');
    if (card.includes('assets/naiwa') || !card.includes('class="mimg member-avatar"')) legacyLeak.push(m.name + ':card');
    if (!card.includes(m.memberId) || !card.includes(m.name)) metaLost.push(m.name);
  }
  ok('6 个默认成员旧 members/*.png 均回退中性标识且零 assets/naiwa 泄漏', legacyLeak.length === 0, legacyLeak);
  ok('旧头像回退保留成员名与不可变 memberId，不破坏配置', metaLost.length === 0, metaLost);

  const customPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const customRes = Components.resolveMemberAvatar({ name: 'Custom', avatar: customPng });
  const customHtml = Components.memberAvatarHtml({ name: 'Custom', avatar: customPng });
  ok('合法自定义 data:image/png 头像原样保留并渲染 img',
    customRes.kind === 'image' && customRes.src === customPng && customHtml.includes('data-avatar-kind="custom"') && customHtml.includes(customPng));

  const badAvatars = ['../../etc/passwd', '/etc/passwd', 'https://evil.example/a.png', '', 'data:image/png;base64,' + 'A'.repeat(430000)];
  const unsafePassed = badAvatars.filter(av => {
    const r = Components.resolveMemberAvatar({ name: 'SafeTest', avatar: av });
    const u = Components.avatarOf({ name: 'SafeTest', avatar: av });
    return r.kind !== 'neutral' || u.includes('evil.example') || u.includes('assets/naiwa') || u.includes('etc/passwd');
  });
  ok('路径穿越、绝对路径、外链、空值与超大 data URL 均安全回退中性图标', unsafePassed.length === 0, unsafePassed);

  console.log('\n--- 3. statusTag 与 emptyBlock 线性图标契约 ---');
  const stRun = Components.statusTag('运行中');
  const stDu = Components.statusTag('待复核');
  const stVer = Components.statusTag('已复核');
  const stUnm = Components.statusTag('UNMEASURED');
  const emp = Components.emptyBlock('dashboard.png', '暂无任务', '说明');
  ok('statusTag 使用线性 SVG 且不含 assets/naiwa，同时保持待复核/已复核/UNMEASURED 标签兼容',
    stRun.includes('<svg ') && !stRun.includes('assets/naiwa') &&
    stDu.includes('tag yellow">待复核') && stVer.includes('tag green">已复核') && stUnm.includes('tag yellow">UNMEASURED'),
    { stRun, stDu, stVer, stUnm });
  ok('emptyBlock 映射旧图标名为线性 SVG 且不含 assets/naiwa',
    emp.includes('<svg ') && emp.includes('data-icon="home"') && !emp.includes('assets/naiwa'), emp);

  console.log('\n--- 4. styles.css 令牌与选择器修复校验 ---');
  const css = fs.readFileSync(path.join(APP_ROOT, 'src', 'renderer', 'styles.css'), 'utf8');
  ok('styles.css 无残留 [data-theme="dark"] 错误选择器', !css.includes('[data-theme="dark"]'));
  ok('styles.css 同时定义 prefers-color-scheme:dark 与 html[data-force="dark"] 令牌',
    css.includes('@media (prefers-color-scheme:dark)') && css.includes('html[data-force="dark"]') &&
    css.includes('--yellow-bg:') && css.includes('--status-yellow:') && css.includes('--accent-fill:'));
  ok('styles.css 包含 :focus-visible 与 forced-colors 无障碍支持',
    css.includes(':focus-visible') && css.includes('@media (forced-colors:active)'));
  ok('styles.css 无蓝紫渐变装饰', !/linear-gradient\s*\(/i.test(css));

  console.log('\n--- 5. index.html / pages.js / package.json 约束校验 ---');
  const html = fs.readFileSync(path.join(APP_ROOT, 'index.html'), 'utf8');
  const primaryMatches = html.match(/class="nav-item nav-primary/g) || [];
  ok('index.html 保留恰好 5 个一级导航、加载 icons.js、零 assets/naiwa 引用且保留 mascot.js',
    primaryMatches.length === 5 &&
    html.includes('src/renderer/icons.js') &&
    !html.includes('assets/naiwa') &&
    html.includes('src/renderer/mascot.js'), { primaryCount: primaryMatches.length });
  const pagesSrc = fs.readFileSync(path.join(APP_ROOT, 'src', 'renderer', 'pages.js'), 'utf8');
  const pageIconNames = Array.from(new Set(Array.from(pagesSrc.matchAll(/uiIcon\('([^']+)'/g)).map(m => m[1])));
  const badPageIcons = pageIconNames.filter(n => Icons.resolveName(n) === 'status-idle');
  ok('pages.js 无 ${A} 旧奶蛙图片引用、无 avatarOf 直接拼接 img 且全部 uiIcon 名有效解析',
    !pagesSrc.includes('${A}') && !pagesSrc.includes('avatarOf(') && badPageIcons.length === 0, { badPageIcons });

  const pkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'));
  ok('package.json 保留原 appId 且 build.files 纳入 src/renderer/icons.js',
    pkg.build && pkg.build.appId === 'com.wellshin.ai-dispatch' && pkg.build.files.includes('src/renderer/icons.js'));
  ok('PR-A 未提前删除 assets/naiwa 与悬浮窗运行文件',
    fs.existsSync(path.join(APP_ROOT, 'assets', 'naiwa')) &&
    fs.existsSync(path.join(APP_ROOT, 'naiwa-float.html')) &&
    fs.existsSync(path.join(APP_ROOT, 'src', 'core', 'naiwa-float.js')) &&
    fs.existsSync(path.join(REPO_ROOT, 'ios', 'tools', 'build_assets.py')));

  console.log('\n--- 6. iOS Theme / Components / RootView 契约校验 ---');
  const themeSwift = fs.readFileSync(path.join(REPO_ROOT, 'ios', 'AIFarmMonitor', 'AIFarmMonitor', 'App', 'Theme.swift'), 'utf8');
  const compSwift = fs.readFileSync(path.join(REPO_ROOT, 'ios', 'AIFarmMonitor', 'AIFarmMonitor', 'App', 'Components.swift'), 'utf8');
  const rootSwift = fs.readFileSync(path.join(REPO_ROOT, 'ios', 'AIFarmMonitor', 'AIFarmMonitor', 'App', 'RootView.swift'), 'utf8');
  ok('iOS Theme.swift 移除奶蛙色常量并定义系统蓝与 8pt 间距令牌',
    !/frogYellow|frogBelly|frogEye|frogPupil/.test(themeSwift) &&
    themeSwift.includes('static let accent = info') &&
    themeSwift.includes('static let space4: CGFloat = 16'));
  ok('iOS Components.swift 提供 AppSymbolIcon 且 AvatarView/MascotView 使用原生 SF Symbols / 中性首字',
    compSwift.includes('struct AppSymbolIcon') &&
    compSwift.includes('symbolForAsset') &&
    !compSwift.includes('Image(a)'));
  ok('iOS RootView.swift 保持 3 个 AppTab',
    (rootSwift.match(/\.tag\(AppTab\./g) || []).length === 3);

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main();
