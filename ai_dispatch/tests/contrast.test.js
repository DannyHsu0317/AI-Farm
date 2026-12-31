'use strict';

// AI Farm V2.1 PR #86 颜色对比度自动化测试（WCAG 2.1 AA >= 4.5:1）
// 直接解析 styles.css 与 iOS Theme.swift 中的真实颜色值，并按 Alpha 合成计算实际渲染对比度。

const fs = require('fs');
const path = require('path');

const APP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(APP_ROOT, '..');
const CSS_PATH = path.join(APP_ROOT, 'src', 'renderer', 'styles.css');
const THEME_SWIFT_PATH = path.join(REPO_ROOT, 'ios', 'AIFarmMonitor', 'AIFarmMonitor', 'App', 'Theme.swift');
const IOS_DIR = path.join(REPO_ROOT, 'ios', 'AIFarmMonitor', 'AIFarmMonitor');

const AA_THRESHOLD = 4.5;

let pass = 0;
let fail = 0;
const reportRows = [];

function ok(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('  [PASS] ' + name);
  } else {
    fail += 1;
    console.error('  [FAIL] ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''));
  }
}

function parseColor(raw) {
  if (!raw) throw new Error('Empty color value');
  const s = raw.trim();
  if (s.startsWith('#')) {
    const h = s.slice(1);
    if (h.length === 3) {
      return {
        r: parseInt(h[0] + h[0], 16),
        g: parseInt(h[1] + h[1], 16),
        b: parseInt(h[2] + h[2], 16),
        a: 1
      };
    }
    if (h.length === 6) {
      return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
        a: 1
      };
    }
  }
  const rgbaMatch = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4])
    };
  }
  if (s === 'white' || s === 'Color.white') return { r: 255, g: 255, b: 255, a: 1 };
  if (s === 'black' || s === 'Color.black') return { r: 0, g: 0, b: 0, a: 1 };
  throw new Error('Unsupported color format: ' + raw);
}

function blend(fg, bg) {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1
  };
}

function withAlpha(color, alpha) {
  return { r: color.r, g: color.g, b: color.b, a: alpha };
}

function relLuminance(c) {
  const chan = v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * chan(c.r) + 0.7152 * chan(c.g) + 0.0722 * chan(c.b);
}

function contrastRatio(fg, bg) {
  const f = fg.a < 1 ? blend(fg, bg) : fg;
  const l1 = relLuminance(f);
  const l2 = relLuminance(bg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function rgbHex(c) {
  const h = v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0').toUpperCase();
  return '#' + h(c.r) + h(c.g) + h(c.b);
}

function extractCssBlockVars(css, headerPattern) {
  const idx = css.search(headerPattern);
  if (idx < 0) throw new Error('CSS block not found: ' + headerPattern);
  const openIdx = css.indexOf('{', idx);
  let depth = 0;
  let endIdx = -1;
  for (let i = openIdx; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) { endIdx = i; break; }
    }
  }
  const body = css.slice(openIdx + 1, endIdx);
  const vars = {};
  const re = /(--[a-z0-9-]+)\s*:\s*([^;}\n]+)/gi;
  let m;
  while ((m = re.exec(body)) !== null) {
    vars[m[1]] = m[2].trim();
  }
  return vars;
}

function parseSwiftThemeColors(swiftSrc) {
  const light = {};
  const dark = {};
  const rawDefs = {};
  const lines = swiftSrc.split(/\r?\n/);
  for (const line of lines) {
    const mPair = line.match(/static\s+let\s+(\w+)\s*=\s*Color\(\s*light:\s*0x([0-9A-Fa-f]{6})\s*,\s*dark:\s*0x([0-9A-Fa-f]{6})\s*\)/);
    if (mPair) {
      light[mPair[1]] = parseColor('#' + mPair[2]);
      dark[mPair[1]] = parseColor('#' + mPair[3]);
      continue;
    }
    const mAlias = line.match(/static\s+let\s+(\w+)\s*=\s*(\w+)\s*$/);
    if (mAlias) {
      rawDefs[mAlias[1]] = mAlias[2];
    }
  }
  // Resolve aliases iteratively (accent = info, brand = accentFill, etc.)
  for (let passIdx = 0; passIdx < 5; passIdx++) {
    for (const [k, target] of Object.entries(rawDefs)) {
      if (!light[k] && light[target]) light[k] = light[target];
      if (!dark[k] && dark[target]) dark[k] = dark[target];
    }
  }
  return { light, dark };
}

function checkPair(group, label, fg, bg, threshold = AA_THRESHOLD) {
  const actualFg = fg.a < 1 ? blend(fg, bg) : fg;
  const ratio = contrastRatio(actualFg, bg);
  const rounded = Number(ratio.toFixed(2));
  const passed = ratio >= threshold;
  reportRows.push({ group, label, fg: rgbHex(actualFg), bg: rgbHex(bg), ratio: rounded, passed });
  ok(`${group} · ${label} (${rgbHex(actualFg)} on ${rgbHex(bg)} = ${rounded.toFixed(2)}:1 >= ${threshold}:1)`, passed);
}

function walkSwiftFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkSwiftFiles(full, out);
    else if (entry.name.endsWith('.swift')) out.push(full);
  }
  return out;
}

function main() {
  const css = fs.readFileSync(CSS_PATH, 'utf8');
  const rootVars = extractCssBlockVars(css, /:root\s*\{/);
  const mediaDarkRaw = css.match(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*(:root:not\(\[data-force="light"\]\)\s*\{[^}]+\})/);
  ok('styles.css 包含 prefers-color-scheme:dark 令牌块', Boolean(mediaDarkRaw));
  const mediaDarkVars = extractCssBlockVars(mediaDarkRaw[1], /:root:not\(\[data-force="light"\]\)\s*\{/);
  const forceDarkVars = extractCssBlockVars(css, /html\[data-force="dark"\]\s*\{/);

  const mediaKeys = Object.keys(mediaDarkVars).sort();
  const forceKeys = Object.keys(forceDarkVars).sort();
  const diffs = mediaKeys.filter(k => mediaDarkVars[k] !== forceDarkVars[k]);
  ok('prefers-color-scheme:dark 与 html[data-force="dark"] 令牌完全一致',
    mediaKeys.length === forceKeys.length && diffs.length === 0, { diffs });

  const deskLight = Object.assign({}, rootVars);
  const deskDark = Object.assign({}, rootVars, forceDarkVars);

  function verifyDesktopPalette(group, v) {
    const card = parseColor(v['--card-bg']);
    const content = parseColor(v['--content-bg']);
    const sidebar = parseColor(v['--sidebar-bg']);
    const subtle = parseColor(v['--surface-subtle']);
    const hover = parseColor(v['--hover']);
    const accentFg = parseColor(v['--accent-fg']);
    const accentFill = parseColor(v['--accent-fill']);
    const accentHover = parseColor(v['--accent-hover']);
    const accentText = parseColor(v['--accent-text']);
    const accentSoft = parseColor(v['--accent-soft']);
    const greenText = parseColor(v['--green-text']);
    const greenSoft = parseColor(v['--green-soft']);
    const orangeText = parseColor(v['--orange-text']);
    const orangeSoft = parseColor(v['--orange-soft']);
    const purpleText = parseColor(v['--purple-text']);
    const purpleSoft = parseColor(v['--purple-soft']);
    const redFill = parseColor(v['--red-fill']);
    const redFg = parseColor(v['--red-fg']);
    const redText = parseColor(v['--red-text']);
    const redSoft = parseColor(v['--red-soft']);
    const yellowFg = parseColor(v['--yellow-fg']);
    const yellowBg = parseColor(v['--yellow-bg']);
    const sub = parseColor(v['--sub']);
    const text = parseColor(v['--text']);

    checkPair(group, '主按钮 (.btn.primary)', accentFg, accentFill);
    checkPair(group, '主按钮悬停 (.btn.primary:hover)', accentFg, accentHover);
    checkPair(group, '选中导航 (.nav-item.active)', accentText, blend(accentSoft, sidebar));
    checkPair(group, '选中导航徽标 (.nav-item.active .badge)', accentFg, accentFill);
    checkPair(group, '告警徽标 (.nav-item .badge.alert)', redFg, redFill);
    checkPair(group, '蓝色标签/card (.tag.blue)', accentText, blend(accentSoft, card));
    checkPair(group, '蓝色标签/content (.tag.blue)', accentText, blend(accentSoft, content));
    checkPair(group, '绿色标签/card (.tag.green)', greenText, blend(greenSoft, card));
    checkPair(group, '绿色标签/content (.tag.green)', greenText, blend(greenSoft, content));
    checkPair(group, '橙色标签/card (.tag.orange)', orangeText, blend(orangeSoft, card));
    checkPair(group, '橙色标签/content (.tag.orange)', orangeText, blend(orangeSoft, content));
    checkPair(group, '黄色标签/card (.tag.yellow)', yellowFg, blend(yellowBg, card));
    checkPair(group, '黄色标签/content (.tag.yellow)', yellowFg, blend(yellowBg, content));
    checkPair(group, '紫色标签/card (.tag.purple)', purpleText, blend(purpleSoft, card));
    checkPair(group, '紫色标签/content (.tag.purple)', purpleText, blend(purpleSoft, content));
    checkPair(group, '红色标签/card (.tag.red)', redText, blend(redSoft, card));
    checkPair(group, '红色标签/content (.tag.red)', redText, blend(redSoft, content));
    checkPair(group, '三维状态键 (.dim-unmeasured .dim-k)', text, blend(yellowBg, card));
    checkPair(group, '危险按钮 (.btn.danger)', redText, card);
    checkPair(group, '危险按钮悬停 (.btn.danger:hover)', redText, blend(redSoft, card));
    checkPair(group, '辅助文字/card (--sub)', sub, card);
    checkPair(group, '辅助文字/content (--sub)', sub, content);
    checkPair(group, '辅助文字/sidebar (--sub)', sub, sidebar);
    checkPair(group, '辅助文字/subtle (--sub)', sub, subtle);
    checkPair(group, '灰色标签/card (.tag.gray)', sub, blend(hover, card));
    checkPair(group, '灰色标签/content (.tag.gray)', sub, blend(hover, content));
  }

  console.log('\n--- 1. Desktop 浅色 / 深色对比度（styles.css 真实解析 + Alpha 合成）---');
  verifyDesktopPalette('Desktop Light', deskLight);
  verifyDesktopPalette('Desktop Dark', deskDark);

  console.log('\n--- 2. iOS 浅色 / 深色对比度（Theme.swift 真实解析 + Alpha 合成）---');
  const themeSrc = fs.readFileSync(THEME_SWIFT_PATH, 'utf8');
  const ios = parseSwiftThemeColors(themeSrc);

  for (const [mode, t] of [['iOS Light', ios.light], ['iOS Dark', ios.dark]]) {
    checkPair(mode, '批准派发按钮 (onOk / okFill)', t.onOk, t.okFill);
    checkPair(mode, '主操作按钮 (onAccent / accentFill)', t.onAccent, t.accentFill);
    checkPair(mode, '画面历史选中副文案 (onAccentSecondary / accentFill)', t.onAccentSecondary, t.accentFill);
    checkPair(mode, '实心危险按钮 (onBad / badFill)', t.onBad, t.badFill);
    checkPair(mode, '实心警告按钮 (onWarn / warnFill)', t.onWarn, t.warnFill);
    checkPair(mode, '拒绝取消按钮 (bad / bad@12% over card)', t.bad, blend(withAlpha(t.bad, 0.12), t.card));
    checkPair(mode, '测试连接按钮 (info / info@10% over card)', t.info, blend(withAlpha(t.info, 0.10), t.card));
    checkPair(mode, 'Pill ok / card', t.ok, blend(withAlpha(t.ok, 0.14), t.card));
    checkPair(mode, 'Pill ok / cardSoft', t.ok, blend(withAlpha(t.ok, 0.14), t.cardSoft));
    checkPair(mode, 'Pill bad / card', t.bad, blend(withAlpha(t.bad, 0.14), t.card));
    checkPair(mode, 'Pill bad / cardSoft', t.bad, blend(withAlpha(t.bad, 0.14), t.cardSoft));
    checkPair(mode, 'Pill warn / card', t.warn, blend(withAlpha(t.warn, 0.14), t.card));
    checkPair(mode, 'Pill warn / cardSoft', t.warn, blend(withAlpha(t.warn, 0.14), t.cardSoft));
    checkPair(mode, 'Pill info / card', t.info, blend(withAlpha(t.info, 0.14), t.card));
    checkPair(mode, 'Pill info / cardSoft', t.info, blend(withAlpha(t.info, 0.14), t.cardSoft));
    checkPair(mode, 'Pill purple / card', t.purple, blend(withAlpha(t.purple, 0.14), t.card));
    checkPair(mode, 'Pill purple / cardSoft', t.purple, blend(withAlpha(t.purple, 0.14), t.cardSoft));
    checkPair(mode, 'Pill muted / card', t.muted, blend(withAlpha(t.muted, 0.14), t.card));
    checkPair(mode, 'ErrorBanner info / warn@13% over card', t.info, blend(withAlpha(t.warn, 0.13), t.card));
    checkPair(mode, '辅助文字 subtext / card', t.subtext, t.card);
    checkPair(mode, '辅助文字 subtext / cardSoft', t.subtext, t.cardSoft);
    checkPair(mode, '辅助文字 subtext / bg', t.subtext, t.bg);
    checkPair(mode, '次要说明 faint / card', t.faint, t.card);
    checkPair(mode, '次要说明 faint / cardSoft', t.faint, t.cardSoft);
  }

  console.log('\n--- 3. iOS 语义按钮令牌解耦守卫 ---');
  const detailSwift = fs.readFileSync(path.join(IOS_DIR, 'Views', 'CloudTaskDetailView.swift'), 'utf8');
  const screenSwift = fs.readFileSync(path.join(IOS_DIR, 'Views', 'ScreenMonitorView.swift'), 'utf8');
  ok('CloudTaskDetailView 批准派发使用独立 Theme.onOk + Theme.okFill',
    detailSwift.includes('Theme.onOk') && detailSwift.includes('Theme.okFill'));
  ok('CloudTaskDetailView 复核通过 prominent 按钮使用 Theme.accentFill + Theme.onAccent',
    detailSwift.includes('.tint(Theme.accentFill)') && detailSwift.includes('.foregroundStyle(Theme.onAccent)'));
  ok('ScreenMonitorView 无降低对比度的 onBrand.opacity(',
    !screenSwift.includes('onBrand.opacity(') && screenSwift.includes('Theme.onAccentSecondary'));

  const swiftFiles = walkSwiftFiles(IOS_DIR);
  const badButtonPair = [];
  for (const f of swiftFiles) {
    const src = fs.readFileSync(f, 'utf8');
    const lines = src.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (/Theme\.(onBrand|onAccent)\b/.test(lines[i])) {
        const window = lines.slice(i, i + 6).join(' ');
        if (/\.fill\(\s*Theme\.(ok|bad|warn)\s*\)/.test(window)) {
          badButtonPair.push(path.basename(f) + ':' + (i + 1));
        }
      }
    }
  }
  ok('全部 iOS 视图均未将 onBrand/onAccent 与语义文字色 ok/bad/warn 实心背景混用', badButtonPair.length === 0, badButtonPair);

  // 打印汇总表便于 PR 证据留存
  const minRatio = Math.min(...reportRows.map(r => r.ratio));
  console.log(`\n最小对比度: ${minRatio.toFixed(2)}:1 (共检验 ${reportRows.length} 组前景/背景组合)`);
  console.log(`结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main();
