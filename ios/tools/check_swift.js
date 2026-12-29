#!/usr/bin/env node
/**
 * AI Farm Monitor · iOS 工程静态自检（Windows 上无 Xcode 时尽可能提前发现问题）
 * 检查项：
 *   A. Swift 源文件括号 / 引号配对（跳过注释与字符串内容，支持 \( ) 插值嵌套）
 *   B. 多语句 body / 计算属性缺少显式 return 的常见模式
 *   C. 类型名重复定义
 *   D. 代码中引用的资源名（AvatarXxx / StatusXxx / LaunchLogo / AppIcon / AccentColor）是否存在于 Assets.xcassets
 *   E. imageset Contents.json 引用的图片文件是否存在
 *   F. project.pbxproj 引用完整性：24 位 ID 均已定义、无重复定义、大括号配对、所有 Swift 文件进入 Sources 阶段、scheme 中目标 ID 一致
 * 用法：node ios/tools/check_swift.js
 * 说明：这是语法层的粗检，不能替代 Mac 上的 xcodebuild 编译。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const IOS_DIR = path.dirname(path.dirname(path.resolve(__filename)));
const PROJ_DIR = path.join(IOS_DIR, 'AIFarmMonitor');
const SRC_DIR = path.join(PROJ_DIR, 'AIFarmMonitor');
const ASSETS = path.join(SRC_DIR, 'Resources', 'Assets.xcassets');
const PBX = path.join(PROJ_DIR, 'AIFarmMonitor.xcodeproj', 'project.pbxproj');
const SCHEME = path.join(PROJ_DIR, 'AIFarmMonitor.xcodeproj', 'xcshareddata', 'xcschemes', 'AIFarmMonitor.xcscheme');

let errors = 0;
let warnings = 0;
function err(msg) { errors++; console.log('  [错误] ' + msg); }
function warn(msg) { warnings++; console.log('  [警告] ' + msg); }

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// ---------- Swift 词法：去掉注释与字符串内容，保留插值表达式 ----------
function stripSwift(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  const stack = []; // 'code' | 'string' | 'multistring'
  function top() { return stack.length ? stack[stack.length - 1] : 'code'; }
  while (i < n) {
    const c = src[i];
    const c2 = src.substr(i, 2);
    const c3 = src.substr(i, 3);
    const c4 = src.substr(i, 4);
    if (top() === 'code') {
      if (c2 === '//') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c2 === '/*') {
        let depth = 1; i += 2;
        while (i < n && depth > 0) {
          if (src.substr(i, 2) === '/*') { depth++; i += 2; }
          else if (src.substr(i, 2) === '*/') { depth--; i += 2; }
          else { if (src[i] === '\n') out += '\n'; i++; }
        }
        continue;
      }
      if (c3 === '"""') { stack.push('multistring'); i += 3; out += '""'; continue; }
      if (c === '"') { stack.push('string'); i++; out += '"'; continue; }
      out += c;
      i++;
    } else if (top() === 'string') {
      if (c === '\\') {
        if (src.substr(i, 2) === '\\(') {
          // 插值开始：压入 code 帧，遇到配对的 ) 返回字符串
          stack.push({ kind: 'interp', paren: 0 });
          out += '(';
          i += 2;
          continue;
        }
        i += 2;
        continue;
      }
      if (c === '"') { stack.pop(); out += '"'; i++; continue; }
      if (c === '\n') { // 未闭合的单行字符串
        stack.pop();
        out += '\n';
        i++;
        continue;
      }
      i++;
    } else if (top() === 'multistring') {
      if (c === '\\') { i += 2; continue; }
      if (c3 === '"""') { stack.pop(); out += '"""'; i += 3; continue; }
      if (c === '\n') out += '\n';
      i++;
    } else if (top().kind === 'interp') {
      const f = stack[stack.length - 1];
      if (c === '(') { f.paren++; out += c; i++; continue; }
      if (c === ')') {
        if (f.paren === 0) { stack.pop(); out += ')'; i++; continue; }
        f.paren--; out += c; i++; continue;
      }
      if (c2 === '//') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '"') { stack.push('string'); i++; out += '"'; continue; }
      out += c;
      i++;
    } else {
      out += c; i++;
    }
  }
  return out;
}

function checkBalance(file, stripped) {
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const closes = { '}': '{', ')': '(', ']': '[' };
  const st = [];
  const lines = stripped.split('\n');
  let line = 1;
  for (let i = 0; i < stripped.length; i++) {
    const c = stripped[i];
    if (c === '\n') { line++; continue; }
    if (pairs[c]) st.push({ c, line });
    else if (closes[c]) {
      const t = st.pop();
      if (!t || t.c !== closes[c]) {
        err(`${file}:${line} 括号不匹配（遇到 ${c}${t ? '，期望闭合 ' + t.c + '（第 ' + t.line + ' 行）' : '，栈为空'}）`);
        return false;
      }
    }
  }
  if (st.length) {
    const t = st[st.length - 1];
    err(`${file}:${t.line} 括号未闭合：${t.c}`);
    return false;
  }
  return true;
}

// 检查「多语句函数 / 属性体缺少 return」的常见模式
function checkImplicitReturn(file, stripped) {
  const lines = stripped.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(?:private\s+|fileprivate\s+|internal\s+|public\s+)?(?:static\s+)?(?:var\s+\w+\s*:\s*[^{=]+|func\s+\w+\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?:async\s*)?(?:throws\s*)?(?:->\s*[^{]+)?)\{\s*$/.exec(lines[i]);
    if (!m) continue;
    const decl = lines[i].trim();
    if (/^(init|deinit)\b/.test(decl)) continue;
    // 只检查有返回值声明的函数 / 计算属性（无返回值的 void 函数不需要 return）
    const isTypedProp = /^(?:(?:private|fileprivate|internal|public)\s+)?(?:static\s+)?var\s+\w+\s*:\s*[^{=]+\{$/.test(decl);
    const hasArrow = /->\s*[^{]+\{$/.test(decl);
    if (!isTypedProp && !hasArrow) continue;
    // 找到函数体第一行
    let j = i + 1;
    while (j < lines.length && lines[j].trim() === '') j++;
    if (j >= lines.length) continue;
    const first = lines[j].trim();
    // 仅当第一行是 let/var 声明，且后续在同一层级没有 return 时提示
    if (!/^(let|var)\s+\w+/.test(first)) continue;
    // 扫描函数体全文（含嵌套块）判断是否存在 return
    let depth = 0;
    let bodyText = '';
    let hasReturn = false;
    let stmtCount = 0;
    for (let k = i; k < lines.length; k++) {
      const l = lines[k];
      const opens = (l.match(/\{/g) || []).length;
      const closes = (l.match(/\}/g) || []).length;
      if (k > i) {
        bodyText += l + '\n';
        if (depth === 1) {
          if (depth === 1 && /^\s*(?:[A-Z][\w.]*|\.?[a-z][\w]*)\s*[\(\{]/.test(l) && !/^(let|var|if|for|while|switch|guard|return|case|default)\b/.test(l.trim())) {
            stmtCount++;
          }
        }
      }
      depth += opens - closes;
      if (k > i && depth <= 0) break;
    }
    hasReturn = /\breturn\b/.test(bodyText);
    if (!hasReturn && stmtCount > 0) {
      warn(`${file}:${i + 1} 函数体以 let/var 开头且未发现显式 return：${decl.slice(0, 70)}`);
    }
  }
}

// ---------- G. 类型级编译风险审计（可导出供单元测试复用） ----------
function stripCommentsAndStringsPreserveLines(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  let inMl = false;
  while (i < n) {
    const c = src[i];
    const c2 = src.substr(i, 2);
    if (inMl) {
      if (c2 === '*/') { inMl = false; out += '  '; i += 2; }
      else { out += (c === '\n' ? '\n' : ' '); i++; }
    } else if (c2 === '/*') {
      inMl = true; out += '  '; i += 2;
    } else if (c2 === '//') {
      while (i < n && src[i] !== '\n') { out += ' '; i++; }
    } else if (c === '"') {
      out += '"'; i++;
      while (i < n && src[i] !== '"' && src[i] !== '\n') {
        if (src[i] === '\\' && i + 1 < n) { out += '  '; i += 2; }
        else { out += ' '; i++; }
      }
      if (i < n && src[i] === '"') { out += '"'; i++; }
    } else {
      out += c; i++;
    }
  }
  return out;
}

/**
 * 审计一组 Swift 文件 [{ rel, src }]，返回 { errors: string[], typesCount: number }
 *   G1: 同一 struct/class/actor 内重复 stored property
 *   G2: 自定义 init(...)（非 init(from:)）漏初始化无默认值的 let 或非可选 var
 *   G3: Codable 类型无自定义 init(from:) 时 CodingKeys 与 stored property 不匹配
 *   G4: [K: V?] 字典在 if let / guard let 中未用 `?? nil` 解包双层 Optional
 *   G5: if let / guard let 绑定全部已知声明均为非可选的属性
 */
function auditSwiftSources(fileEntries) {
  const foundErrors = [];
  const types = new Map();
  const parsedFiles = fileEntries.map(entry => {
    const clean = stripCommentsAndStringsPreserveLines(entry.src);
    return { rel: entry.rel, src: entry.src, clean, cleanLines: clean.split('\n'), rawLines: entry.src.split('\n') };
  });

  for (const pf of parsedFiles) {
    const lines = pf.cleanLines;
    for (let i = 0; i < lines.length; i++) {
      const m = /^\s*(?:public\s+|internal\s+|private\s+|fileprivate\s+)?(?:final\s+)?(struct|class|actor)\s+([A-Za-z_]\w*)(?:\s*:\s*([^{]+))?\s*\{/.exec(lines[i]);
      if (!m) continue;
      const tname = m[2];
      const protos = (m[3] || '').trim();
      let depth = 0;
      let end = i;
      for (let j = i; j < lines.length; j++) {
        const opens = (lines[j].match(/\{/g) || []).length;
        const closes = (lines[j].match(/\}/g) || []).length;
        depth += opens - closes;
        if (depth === 0) { end = j; break; }
      }
      const stored = new Map();
      let codingKeys = null;
      let hasCustomDecode = false;
      const customInits = [];
      let d = 0;
      for (let k = i; k <= end; k++) {
        const line = lines[k];
        const prevD = d;
        const opens = (line.match(/\{/g) || []).length;
        const closes = (line.match(/\}/g) || []).length;
        d += opens - closes;
        if (k > i && prevD === 1) {
          const cleanTrim = line.trim();
          // G1 / stored property（基于去注释后的 clean 行判断类型是否含 `?`）
          const mp = /^(?:@[\w().:\s]+\s+)*(?:private(?:\(set\))?\s+|fileprivate\s+|internal\s+|public\s+)?(let|var)\s+([A-Za-z_]\w*)\s*:\s*([^={]+?)(?:\s*=\s*(.+))?$/.exec(cleanTrim);
          if (mp && !cleanTrim.startsWith('static ') && !line.includes('{')) {
            const isLet = mp[1] === 'let';
            const pname = mp[2];
            const ptype = mp[3].trim();
            const hasDef = mp[4] !== undefined;
            if (stored.has(pname)) {
              foundErrors.push(`${pf.rel}:${k + 1} [G1] ${tname}.${pname} 重复声明（首次声明于第 ${stored.get(pname).line} 行）`);
            } else {
              stored.set(pname, { type: ptype, isLet, hasDef, line: k + 1 });
            }
          }
          // CodingKeys
          if (/^enum\s+CodingKeys\b/.test(cleanTrim)) {
            codingKeys = new Set();
            let ckD = opens - closes;
            let ckI = k + 1;
            while (ckI <= end && ckD > 0) {
              const ckL = lines[ckI].trim();
              if (ckL.startsWith('case ')) {
                for (const part of ckL.slice(5).split(',')) {
                  const cname = part.split('=')[0].trim();
                  if (cname) codingKeys.add(cname);
                }
              }
              ckD += (lines[ckI].match(/\{/g) || []).length - (lines[ckI].match(/\}/g) || []).length;
              ckI++;
            }
          }
          // Custom init
          if (/^(?:public\s+|internal\s+|private\s+|fileprivate\s+)?init\s*\(/.test(cleanTrim)) {
            if (/from\s+decoder\b/.test(cleanTrim)) {
              hasCustomDecode = true;
            } else {
              let inD = opens - closes;
              let inJ = k + 1;
              const buf = [line];
              while (inJ <= end && inD > 0) {
                buf.push(lines[inJ]);
                inD += (lines[inJ].match(/\{/g) || []).length - (lines[inJ].match(/\}/g) || []).length;
                inJ++;
              }
              customInits.push({ line: k + 1, body: buf.join('\n') });
            }
          }
        }
      }
      types.set(tname, { rel: pf.rel, line: i + 1, protos, stored, codingKeys, hasCustomDecode, customInits });
    }
  }

  const propOptMap = new Map();
  for (const [tname, info] of types.entries()) {
    // G2: custom init 漏初始化 let 或非可选 var
    for (const ci of info.customInits) {
      for (const [pname, p] of info.stored.entries()) {
        if (p.hasDef) continue;
        if (p.isLet || !p.type.endsWith('?')) {
          const assignRe = new RegExp(`\\b(?:self\\.)?${pname}\\s*=`);
          if (!assignRe.test(ci.body)) {
            foundErrors.push(`${info.rel}:${ci.line} [G2] ${tname}.init 缺少对 \`${p.isLet ? 'let' : 'var'} ${pname}: ${p.type}\` 的初始化（声明于第 ${p.line} 行）`);
          }
        }
      }
    }
    // G3: CodingKeys 完整性
    if (info.codingKeys && !info.hasCustomDecode) {
      for (const pname of info.stored.keys()) {
        if (!info.codingKeys.has(pname)) {
          foundErrors.push(`${info.rel}:${info.line} [G3] ${tname} 属性 \`${pname}\` 未包含在 CodingKeys 中`);
        }
      }
    }
    // Collect prop optionality for G5
    for (const [pname, p] of info.stored.entries()) {
      if (!propOptMap.has(pname)) propOptMap.set(pname, []);
      propOptMap.get(pname).push({ tname, isOpt: p.type.endsWith('?') });
    }
  }

  // G4 & G5
  for (const pf of parsedFiles) {
    const optDictVars = new Set();
    const dictRe = /\b([A-Za-z_]\w*)\s*:\s*\[[^\]\n]+:\s*[^\]\n]+\?\]/g;
    let dm;
    while ((dm = dictRe.exec(pf.clean)) !== null) optDictVars.add(dm[1]);

    for (let i = 0; i < pf.cleanLines.length; i++) {
      const line = pf.cleanLines[i];
      // G4: [K: V?] 字典 if let / guard let 未解包双层 Optional
      for (const v of optDictVars) {
        const g4Re = new RegExp(`\\b(?:if|guard)\\s+let\\s+\\w+\\s*=\\s*${v}\\[[^\\]]+\\]\\s*(?:,|\\{)`);
        if (g4Re.test(line) && !line.includes('?? nil')) {
          foundErrors.push(`${pf.rel}:${i + 1} [G4] 字典 \`${v}\` 值为 Optional，直接 \`if let / guard let\` 产生双层 Optional（请使用 \`?? nil\`）`);
        }
      }
      // G5: if let / guard let 绑定非 Optional 属性
      const g5Re = /\b(?:if|guard)\s+let\s+\w+\s*=\s*([A-Za-z_][\w.]*)\.([A-Za-z_]\w*)\b(?!\s*(?:as\?|\(|\[|\?))/g;
      let gm;
      while ((gm = g5Re.exec(line)) !== null) {
        const recv = gm[1];
        const prop = gm[2];
        if (recv.includes('?')) continue;
        const entries = propOptMap.get(prop);
        if (entries && entries.length > 0 && entries.every(e => !e.isOpt)) {
          foundErrors.push(`${pf.rel}:${i + 1} [G5] \`${gm[0]}\` 绑定的属性 \`${prop}\` 在所有已知类型中均为非 Optional`);
        }
      }
    }
  }

  return { errors: foundErrors, typesCount: types.size };
}

function main() {
  console.log('== A/B/C. Swift 源文件检查 ==');
  const files = walk(SRC_DIR, []).filter(f => f.endsWith('.swift')).sort();
  const decls = new Map();
  const fileEntries = [];
  for (const f of files) {
    const rel = path.relative(SRC_DIR, f);
    const src = fs.readFileSync(f, 'utf8');
    fileEntries.push({ rel, src });
    const stripped = stripSwift(src);
    checkBalance(rel, stripped);
    checkImplicitReturn(rel, stripped);
    // 类型声明收集
    const re = /^(?:public\s+|internal\s+|private\s+|fileprivate\s+)?(?:final\s+)?(struct|class|enum|protocol|actor)\s+([A-Za-z_]\w*)/gm;
    let m;
    while ((m = re.exec(stripped)) !== null) {
      const name = m[2];
      if (!decls.has(name)) decls.set(name, []);
      decls.get(name).push(rel);
    }
    // 重复 import / 明显占位
    if (/\bTODO\b|\bFIXME\b/.test(src)) warn(rel + ' 含有 TODO / FIXME 标记');
  }
  for (const [name, where] of decls) {
    if (where.length > 1) {
      // 允许不同类型同名（如嵌套类型）？本工程要求顶层不重名
      err(`类型名重复定义：${name} → ${where.join(', ')}`);
    }
  }
  console.log(`  已检查 ${files.length} 个 Swift 文件，${decls.size} 个类型声明`);

  console.log('== D/E. 资源检查 ==');
  const assetDirs = fs.readdirSync(ASSETS).filter(n => n.endsWith('.imageset') || n.endsWith('.appiconset') || n.endsWith('.colorset'));
  const assetNames = new Set(assetDirs.map(n => n.replace(/\.(imageset|appiconset|colorset)$/, '')));
  const referenced = new Set();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/"((?:Avatar|Status)[A-Za-z]+|LaunchLogo|AppIcon|AccentColor)"/g)) referenced.add(m[1]);
  }
  for (const r of referenced) {
    if (!assetNames.has(r)) err(`代码引用了不存在的资源：${r}`);
  }
  // 代码中构造的资源名（StatusStyle 等）枚举
  const expectedStatus = ['StatusIdle', 'StatusWorking', 'StatusWaiting', 'StatusApproval', 'StatusError', 'StatusOffline', 'StatusSuccess', 'StatusConnecting', 'StatusCelebration'];
  const expectedAvatar = ['AvatarGpt', 'AvatarWorkbuddy', 'AvatarGemini', 'AvatarAntigravity', 'AvatarDoubao', 'AvatarMetaMuse'];
  for (const n of expectedStatus.concat(expectedAvatar)) {
    if (!assetNames.has(n)) err(`缺少资源目录：${n}`);
  }
  for (const d of assetDirs) {
    const cj = path.join(ASSETS, d, 'Contents.json');
    if (!fs.existsSync(cj)) { err(`缺少 ${d}/Contents.json`); continue; }
    let obj;
    try { obj = JSON.parse(fs.readFileSync(cj, 'utf8')); } catch (e) { err(`${d}/Contents.json 不是合法 JSON`); continue; }
    for (const img of obj.images || []) {
      if (img.filename) {
        const p = path.join(ASSETS, d, img.filename);
        if (!fs.existsSync(p)) err(`${d} 引用的图片不存在：${img.filename}`);
      }
    }
  }
  console.log(`  资源目录 ${assetDirs.length} 个，代码引用 ${referenced.size} 个名称，全部校验`);

  console.log('== F. project.pbxproj 检查 ==');
  const pbx = fs.readFileSync(PBX, 'utf8');
  // 括号配对（pbxproj 字符串内不检查）
  {
    let depth = 0;
    for (const ch of pbx) {
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      if (depth < 0) break;
    }
    if (depth !== 0) err('project.pbxproj 大括号不配对，差值 ' + depth);
  }
  const defRe = /^\t\t([0-9A-F]{24})(?:\s*\/\*[^*]*\*\/)?\s*=\s*\{/gm;
  const defs = new Map();
  let dm;
  while ((dm = defRe.exec(pbx)) !== null) {
    const id = dm[1];
    if (defs.has(id)) err('project.pbxproj 中 ID 重复定义：' + id);
    defs.set(id, true);
  }
  const refRe = /\b([0-9A-F]{24})\b/g;
  const refs = new Set();
  let rm;
  while ((rm = refRe.exec(pbx)) !== null) refs.add(rm[1]);
  for (const r of refs) {
    if (!defs.has(r)) err('project.pbxproj 引用了未定义的 ID：' + r);
  }
  // 每个 Swift 文件都应出现在 PBXBuildFile 与 PBXSourcesBuildPhase 中
  const srcPhase = /Begin PBXSourcesBuildPhase section([\s\S]*?)End PBXSourcesBuildPhase section/.exec(pbx);
  const sourcesBody = srcPhase ? srcPhase[1] : '';
  const swiftFiles = files.map(f => path.basename(f));
  for (const name of swiftFiles) {
    if (!sourcesBody.includes(name + ' in Sources')) err('Sources 构建阶段缺少：' + name);
  }
  const resPhase = /Begin PBXResourcesBuildPhase section([\s\S]*?)End PBXResourcesBuildPhase section/.exec(pbx);
  if (!resPhase || !resPhase[1].includes('Assets.xcassets in Resources')) err('Resources 构建阶段缺少 Assets.xcassets');
  // 文件引用路径存在性
  const fileRefSection = /Begin PBXFileReference section([\s\S]*?)End PBXFileReference section/.exec(pbx);
  if (fileRefSection) {
    const lines = fileRefSection[1].split('\n');
    const groups = {};
    // 简化：逐个检查已知文件
    const expect = ['Info.plist', 'Assets.xcassets', 'Debug.xcconfig', 'Release.xcconfig', 'Shared.xcconfig'].concat(swiftFiles);
    for (const e of expect) {
      if (!fileRefSection[1].includes('/* ' + e + ' */')) err('PBXFileReference 缺少：' + e);
    }
  }
  // scheme
  const scheme = fs.readFileSync(SCHEME, 'utf8');
  const targetIdMatch = /\/\* Begin PBXNativeTarget section \*\/\s*([0-9A-F]{24})/.exec(pbx);
  if (!targetIdMatch) err('无法找到 PBXNativeTarget ID');
  else if (!scheme.includes(targetIdMatch[1])) err('scheme 中的 BlueprintIdentifier 与目标 ID 不一致');
  console.log(`  pbxproj 定义对象 ${defs.size} 个，引用 ${refs.size} 个，Sources 含 ${swiftFiles.length} 个 Swift 文件`);

  console.log('== G. 类型级编译风险审计（G1–G5）==');
  const audit = auditSwiftSources(fileEntries);
  for (const msg of audit.errors) err(msg);
  console.log(`  已审计 ${audit.typesCount} 个 struct/class/actor，检出 ${audit.errors.length} 个类型级错误`);

  console.log('');
  if (errors === 0) {
    console.log(`静态自检完成：0 个错误，${warnings} 个警告`);
    process.exit(0);
  } else {
    console.log(`静态自检发现 ${errors} 个错误，${warnings} 个警告`);
    process.exit(1);
  }
}

module.exports = { auditSwiftSources };

if (require.main === module) {
  main();
}
