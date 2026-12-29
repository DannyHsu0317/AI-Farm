#!/usr/bin/env node
/**
 * AI Farm Monitor · Swift 静态编译风险审计引擎（G1–G5）
 *
 * 架构说明：
 *   1. 零外部依赖的词法分析器 + 递归下降 Swift 子集 AST 解析器（不依赖 macOS/SwiftSyntax，
 *      可在 Windows 本地与 Windows/macOS CI 中直接通过 `node` 执行）；
 *   2. 按真实类型/嵌套类型/方法/块级词法作用域解析符号与类型别名（禁止全文件变量名或属性名全局汇总）；
 *   3. 基于语句 AST 的控制流必达赋值分析（CFG）校验 initializer；
 *   4. 基于真实协议遵循（含 extension 与 typealias）及 Encoder/Decoder 合成方向校验 CodingKeys；
 *   5. 输出三态结果：PASS / ERROR / UNKNOWN（优先级 ERROR > UNKNOWN > PASS），
 *      不确定的类型、协议或控制流绝不静默判为 PASS。
 *
 * 重要边界声明：
 *   本审计器仅作为辅助静态检查，绝不替代 Swift 编译器（swiftc / xcodebuild）的完整类型检查。
 */
'use strict';

// ============================================================================
// 1. Swift 词法分析器（保留精确行号、列号与 newlineBefore）
// ============================================================================

const MULTI_OPS = ['...', '..<', '->', '??', '?.', '==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/=', '&+', '&-', '&*'];

function isIdentStart(ch) {
  return /[A-Za-z_]/.test(ch);
}

function isIdentPart(ch) {
  return /[A-Za-z0-9_]/.test(ch);
}

function tokenizeSwift(src) {
  const tokens = [];
  const n = src.length;
  let i = 0;
  let line = 1;
  let col = 1;
  let newlineBefore = true;

  function adv(count) {
    for (let k = 0; k < count; k++) {
      if (src[i] === '\n') { line++; col = 1; }
      else { col++; }
      i++;
    }
  }

  function skipString(rawHashes) {
    const isTriple = src.substr(i, 3) === '"""';
    adv(isTriple ? 3 : 1);
    const closeSeq = (isTriple ? '"""' : '"') + '#'.repeat(rawHashes);
    while (i < n) {
      if (src.substr(i, closeSeq.length) === closeSeq) {
        adv(closeSeq.length);
        return;
      }
      if (src[i] === '\\' && rawHashes === 0) {
        if (src.substr(i, 2) === '\\(') {
          adv(2);
          let depth = 1;
          while (i < n && depth > 0) {
            if (src[i] === '"') { skipString(0); continue; }
            if (src[i] === '(') depth++;
            else if (src[i] === ')') depth--;
            adv(1);
          }
          continue;
        }
        adv(Math.min(2, n - i));
        continue;
      }
      if (!isTriple && src[i] === '\n') {
        return;
      }
      adv(1);
    }
  }

  while (i < n) {
    const c = src[i];
    if (c === '\r') { i++; continue; }
    if (c === '\n') { adv(1); newlineBefore = true; continue; }
    if (c === ' ' || c === '\t' || c === '\f' || c === '\v') { adv(1); continue; }

    // 行注释
    if (src.substr(i, 2) === '//') {
      while (i < n && src[i] !== '\n') adv(1);
      continue;
    }
    // 嵌套块注释（Swift 支持嵌套 /* ... /* ... */ ... */）
    if (src.substr(i, 2) === '/*') {
      let depth = 1;
      adv(2);
      while (i < n && depth > 0) {
        if (src.substr(i, 2) === '/*') { depth++; adv(2); }
        else if (src.substr(i, 2) === '*/') { depth--; adv(2); }
        else adv(1);
      }
      continue;
    }

    // 条件编译指令行：跳过 #if / #elseif / #else / #endif 指令本身，保留体内代码供分析
    if (c === '#' && newlineBefore) {
      const mDir = /^#(if|elseif|else|endif|warning|error)\b/.exec(src.slice(i));
      if (mDir) {
        while (i < n && src[i] !== '\n') adv(1);
        continue;
      }
    }

    const startLine = line;
    const startCol = col;
    const nl = newlineBefore;

    // 原始字符串 #"..."# / #"""..."""#
    if (c === '#') {
      let h = 0;
      while (i + h < n && src[i + h] === '#') h++;
      if (i + h < n && src[i + h] === '"') {
        adv(h);
        skipString(h);
        tokens.push({ kind: 'string', value: '""', line: startLine, col: startCol, newlineBefore: nl });
        newlineBefore = false;
        continue;
      }
    }

    // 字符串字面量
    if (c === '"') {
      skipString(0);
      tokens.push({ kind: 'string', value: '""', line: startLine, col: startCol, newlineBefore: nl });
      newlineBefore = false;
      continue;
    }

    // 反引号转义标识符，如 `default` / `protocol`
    if (c === '`') {
      adv(1);
      let name = '';
      while (i < n && src[i] !== '`' && src[i] !== '\n') { name += src[i]; adv(1); }
      if (i < n && src[i] === '`') adv(1);
      tokens.push({ kind: 'ident', value: name, escaped: true, line: startLine, col: startCol, newlineBefore: nl });
      newlineBefore = false;
      continue;
    }

    // 标识符 / 关键字
    if (isIdentStart(c)) {
      let s = '';
      while (i < n && isIdentPart(src[i])) { s += src[i]; adv(1); }
      tokens.push({ kind: 'ident', value: s, escaped: false, line: startLine, col: startCol, newlineBefore: nl });
      newlineBefore = false;
      continue;
    }

    // 数字字面量
    if (/[0-9]/.test(c)) {
      let s = '';
      while (i < n && /[0-9A-Za-z_.]/.test(src[i])) {
        if (src[i] === '.' && (src[i + 1] === '.' || !/[0-9]/.test(src[i + 1] || ''))) break;
        s += src[i];
        adv(1);
      }
      tokens.push({ kind: 'number', value: s, line: startLine, col: startCol, newlineBefore: nl });
      newlineBefore = false;
      continue;
    }

    // 多字符运算符
    let matchedOp = null;
    for (const op of MULTI_OPS) {
      if (src.substr(i, op.length) === op) { matchedOp = op; break; }
    }
    if (matchedOp) {
      adv(matchedOp.length);
      tokens.push({ kind: 'punct', value: matchedOp, line: startLine, col: startCol, newlineBefore: nl });
      newlineBefore = false;
      continue;
    }

    // 单字符标点/运算符
    adv(1);
    tokens.push({ kind: 'punct', value: c, line: startLine, col: startCol, newlineBefore: nl });
    newlineBefore = false;
  }

  return tokens;
}

// ============================================================================
// 2. Token 流辅助工具与 Swift 类型表达式解析
// ============================================================================

class Stream {
  constructor(tokens, start = 0, end = tokens.length) {
    this.tokens = tokens;
    this.pos = start;
    this.end = end;
  }
  eof() { return this.pos >= this.end; }
  peek(offset = 0) {
    const idx = this.pos + offset;
    return idx < this.end ? this.tokens[idx] : null;
  }
  next() { return this.pos < this.end ? this.tokens[this.pos++] : null; }
  is(val, offset = 0) {
    const t = this.peek(offset);
    return t !== null && t.value === val && !t.escaped;
  }
  isKind(kind, offset = 0) {
    const t = this.peek(offset);
    return t !== null && t.kind === kind;
  }
  match(val) {
    if (this.is(val)) { this.pos++; return true; }
    return false;
  }
  readBalanced(openVal, closeVal) {
    if (!this.is(openVal)) return null;
    const startIdx = this.pos;
    let depth = 0;
    while (!this.eof()) {
      const t = this.next();
      if (t.value === openVal) depth++;
      else if (t.value === closeVal) {
        depth--;
        if (depth === 0) return { start: startIdx, end: this.pos, innerStart: startIdx + 1, innerEnd: this.pos - 1 };
      }
    }
    return { start: startIdx, end: this.pos, innerStart: startIdx + 1, innerEnd: this.pos };
  }
}

function skipAttributes(st) {
  const attrs = [];
  while (!st.eof() && st.is('@')) {
    const startLine = st.peek().line;
    st.next(); // '@'
    let name = '';
    while (!st.eof() && st.isKind('ident')) {
      name += (name ? '.' : '') + st.next().value;
      if (!st.match('.')) break;
    }
    if (st.is('(')) st.readBalanced('(', ')');
    attrs.push({ name, line: startLine });
  }
  return attrs;
}

const DECL_MODIFIERS = new Set([
  'public', 'internal', 'private', 'fileprivate', 'open',
  'static', 'class', 'final', 'override', 'required', 'convenience',
  'mutating', 'nonmutating', 'weak', 'unowned', 'lazy', 'nonisolated',
  'indirect', 'consuming', 'borrowing', 'distributed', 'async'
]);

function skipModifiers(st) {
  const mods = new Set();
  while (!st.eof()) {
    if (st.is('@')) { skipAttributes(st); continue; }
    const t = st.peek();
    if (!t || t.kind !== 'ident' || t.escaped || !DECL_MODIFIERS.has(t.value)) break;
    // `class Foo` 是类型声明而非修饰符
    if (t.value === 'class') {
      const nxt = st.peek(1);
      if (nxt && nxt.kind === 'ident' && !['var', 'let', 'func', 'subscript'].includes(nxt.value)) break;
    }
    mods.add(t.value);
    st.next();
    // private(set) / fileprivate(set) / unowned(safe)
    if ((t.value === 'private' || t.value === 'fileprivate' || t.value === 'internal' || t.value === 'public' || t.value === 'unowned') && st.is('(')) {
      st.readBalanced('(', ')');
    }
  }
  return mods;
}

function parseTypeNode(st) {
  if (st.eof()) return null;
  // 跳过类型级属性，如 @escaping / @Sendable / @MainActor / inout
  while (!st.eof()) {
    if (st.is('@')) { skipAttributes(st); continue; }
    if (st.is('inout') || st.is('borrowing') || st.is('consuming')) { st.next(); continue; }
    break;
  }

  let existential = null;
  if (st.is('any') || st.is('some')) {
    existential = st.next().value;
  }

  let node = null;
  if (st.is('[')) {
    st.next(); // '['
    const first = parseTypeNode(st);
    if (st.match(':')) {
      const val = parseTypeNode(st);
      st.match(']');
      node = { kind: 'dict', key: first, value: val };
    } else {
      st.match(']');
      node = { kind: 'array', element: first };
    }
  } else if (st.is('(')) {
    st.next(); // '('
    const elems = [];
    while (!st.eof() && !st.is(')')) {
      // 可选参数标签 label: Type 或 _ label: Type
      let label = null;
      if (st.isKind('ident') && st.is(':', 1)) {
        label = st.next().value;
        st.next(); // ':'
      } else if (st.isKind('ident') && st.isKind('ident', 1) && st.is(':', 2)) {
        label = st.next().value;
        st.next();
        st.next();
      }
      const elemType = parseTypeNode(st);
      if (st.is('...')) st.next();
      elems.push({ label, type: elemType });
      if (!st.match(',')) break;
    }
    st.match(')');
    // 检查函数类型 (...) [async] [throws] -> Ret
    const savePos = st.pos;
    while (!st.eof() && (st.is('async') || st.is('throws') || st.is('rethrows'))) st.next();
    if (st.match('->')) {
      const ret = parseTypeNode(st);
      node = { kind: 'func', params: elems.map(e => e.type), ret };
    } else {
      st.pos = savePos;
      if (elems.length === 1 && !elems[0].label) node = elems[0].type;
      else node = { kind: 'tuple', elements: elems };
    }
  } else if (st.isKind('ident')) {
    const parts = [st.next().value];
    let args = [];
    while (!st.eof()) {
      if (st.is('<')) {
        args = parseGenericArgs(st);
      }
      if (st.match('.')) {
        if (st.isKind('ident')) parts.push(st.next().value);
        else break;
      } else {
        break;
      }
    }
    const baseName = parts[parts.length - 1];
    const fullName = parts.join('.');
    if ((baseName === 'Optional' && (parts.length === 1 || fullName === 'Swift.Optional')) && args.length === 1) {
      node = { kind: 'optional', inner: args[0] };
    } else if ((baseName === 'Dictionary' && (parts.length === 1 || fullName === 'Swift.Dictionary')) && args.length === 2) {
      node = { kind: 'dict', key: args[0], value: args[1] };
    } else if ((baseName === 'Array' && (parts.length === 1 || fullName === 'Swift.Array')) && args.length === 1) {
      node = { kind: 'array', element: args[0] };
    } else {
      node = { kind: 'named', name: baseName, fullName, path: parts, args, existential };
    }
  } else {
    return null;
  }

  // 后缀：? / ! / & Protocol / -> Ret
  while (!st.eof() && node) {
    if (!st.peek().newlineBefore && st.match('?')) {
      node = { kind: 'optional', inner: node };
    } else if (!st.peek().newlineBefore && st.match('!')) {
      node = { kind: 'iuo', inner: node };
    } else if (!st.peek().newlineBefore && st.match('&')) {
      const rhs = parseTypeNode(st);
      node = { kind: 'composition', types: [node, rhs].filter(Boolean) };
    } else if (!st.peek().newlineBefore && (st.is('->') || ((st.is('async') || st.is('throws')) && lookaheadArrow(st)))) {
      while (!st.eof() && (st.is('async') || st.is('throws') || st.is('rethrows'))) st.next();
      if (st.match('->')) {
        const ret = parseTypeNode(st);
        node = { kind: 'func', params: [node], ret };
      } else break;
    } else {
      break;
    }
  }

  return node;
}

function lookaheadArrow(st) {
  let k = 0;
  while (st.peek(k) && (st.peek(k).value === 'async' || st.peek(k).value === 'throws' || st.peek(k).value === 'rethrows')) k++;
  return st.peek(k) && st.peek(k).value === '->';
}

function parseGenericArgs(st) {
  if (!st.match('<')) return [];
  const args = [];
  while (!st.eof() && !st.is('>')) {
    const t = parseTypeNode(st);
    if (t) args.push(t);
    else { st.next(); continue; }
    if (!st.match(',')) break;
  }
  st.match('>');
  return args;
}

function typeToString(node) {
  if (!node) return '<inferred>';
  switch (node.kind) {
    case 'optional': return `${typeToString(node.inner)}?`;
    case 'iuo': return `${typeToString(node.inner)}!`;
    case 'dict': return `[${typeToString(node.key)}: ${typeToString(node.value)}]`;
    case 'array': return `[${typeToString(node.element)}]`;
    case 'tuple': return `(${(node.elements || []).map(e => (e.label ? `${e.label}: ` : '') + typeToString(e.type)).join(', ')})`;
    case 'func': return `(${(node.params || []).map(typeToString).join(', ')}) -> ${typeToString(node.ret)}`;
    case 'composition': return (node.types || []).map(typeToString).join(' & ');
    case 'named': {
      const pre = node.existential ? `${node.existential} ` : '';
      const gen = node.args && node.args.length ? `<${node.args.map(typeToString).join(', ')}>` : '';
      return `${pre}${node.fullName || node.name}${gen}`;
    }
    default: return '?';
  }
}

// ============================================================================
// 3. 参数列表、语句块与条件表达式解析
// ============================================================================

function parseParamList(tokens, innerStart, innerEnd) {
  const st = new Stream(tokens, innerStart, innerEnd);
  const params = [];
  while (!st.eof()) {
    skipAttributes(st);
    if (st.eof()) break;
    // 形式：externalName internalName: Type = default  或  name: Type = default
    const first = st.peek();
    if (!first || first.kind !== 'ident') {
      // 跳过异常 token 到下一个逗号
      while (!st.eof() && !st.is(',')) st.next();
      st.match(',');
      continue;
    }
    let externalLabel = first.value;
    let internalName = first.value;
    st.next();
    if (st.isKind('ident') && !st.is(':')) {
      internalName = st.next().value;
    }
    let typeNode = null;
    if (st.match(':')) {
      typeNode = parseTypeNode(st);
      if (st.is('...')) st.next();
    }
    let hasDefault = false;
    if (st.match('=')) {
      hasDefault = true;
      // 跳过默认值表达式到顶层逗号
      let depthP = 0, depthB = 0, depthC = 0;
      while (!st.eof()) {
        const t = st.peek();
        if (depthP === 0 && depthB === 0 && depthC === 0 && t.value === ',') break;
        if (t.value === '(') depthP++;
        else if (t.value === ')') depthP = Math.max(0, depthP - 1);
        else if (t.value === '[') depthB++;
        else if (t.value === ']') depthB = Math.max(0, depthB - 1);
        else if (t.value === '{') depthC++;
        else if (t.value === '}') depthC = Math.max(0, depthC - 1);
        st.next();
      }
    }
    params.push({ externalLabel, internalName, typeNode, hasDefault });
    st.match(',');
  }
  return params;
}

/**
 * 解析 if / guard / while 的条件列表（按顶层逗号拆分）
 */
function parseConditions(tokens, start, end) {
  const parts = [];
  let curStart = start;
  let dp = 0, db = 0, dc = 0;
  for (let i = start; i < end; i++) {
    const v = tokens[i].value;
    if (v === '(') dp++;
    else if (v === ')') dp = Math.max(0, dp - 1);
    else if (v === '[') db++;
    else if (v === ']') db = Math.max(0, db - 1);
    else if (v === '{') dc++;
    else if (v === '}') dc = Math.max(0, dc - 1);
    else if (v === ',' && dp === 0 && db === 0 && dc === 0) {
      parts.push([curStart, i]);
      curStart = i + 1;
    }
  }
  if (curStart < end) parts.push([curStart, end]);

  const conditions = [];
  for (const [ps, pe] of parts) {
    if (ps >= pe) continue;
    const st = new Stream(tokens, ps, pe);
    const first = st.peek();
    if (!first) continue;
    if (st.is('#') && st.is('available', 1)) {
      conditions.push({ kind: 'avail', line: first.line });
      continue;
    }
    if (st.is('case')) {
      conditions.push({ kind: 'caseBind', line: first.line, tokens: tokens.slice(ps, pe) });
      continue;
    }
    if (st.is('let') || st.is('var')) {
      const kw = st.next().value;
      if (st.isKind('ident')) {
        const nameTok = st.next();
        let typeNode = null;
        if (st.match(':')) {
          typeNode = parseTypeNode(st);
        }
        if (st.match('=')) {
          const exprTokens = tokens.slice(st.pos, pe);
          conditions.push({ kind: 'optBind', kw, name: nameTok.value, typeNode, exprTokens, line: first.line });
          continue;
        } else if (st.eof()) {
          // Swift 5.7 shorthand: `if let foo`
          conditions.push({ kind: 'optBind', kw, name: nameTok.value, typeNode, exprTokens: [nameTok], line: first.line });
          continue;
        }
      }
    }
    conditions.push({ kind: 'boolExpr', line: first.line, exprTokens: tokens.slice(ps, pe) });
  }
  return conditions;
}

/**
 * 读取到某一个顶层终止符（例如 if 的 `{` 或 guard 的 `else`）
 */
function scanUntilTopLevel(st, stopPred) {
  const start = st.pos;
  let dp = 0, db = 0, dc = 0;
  while (!st.eof()) {
    const t = st.peek();
    if (dp === 0 && db === 0 && dc === 0 && stopPred(t, st)) break;
    if (t.value === '(') dp++;
    else if (t.value === ')') dp = Math.max(0, dp - 1);
    else if (t.value === '[') db++;
    else if (t.value === ']') db = Math.max(0, db - 1);
    else if (t.value === '{') dc++;
    else if (t.value === '}') dc = Math.max(0, dc - 1);
    st.next();
  }
  return [start, st.pos];
}

function parseBlockStatements(tokens, start, end) {
  const st = new Stream(tokens, start, end);
  const stmts = [];

  while (!st.eof()) {
    if (st.match(';')) continue;
    const t = st.peek();
    if (!t) break;

    // 跳过局部属性/修饰符前的识别
    const savePos = st.pos;
    const attrs = skipAttributes(st);
    const mods = skipModifiers(st);
    const head = st.peek();
    if (!head) break;

    // 嵌套类型声明（不混入外层语句控制流）
    if ((head.value === 'struct' || head.value === 'class' || head.value === 'actor' || head.value === 'enum' || head.value === 'protocol') && !head.escaped) {
      const td = parseTypeDecl(st, '', null, mods);
      if (td) stmts.push({ kind: 'nestedType', line: head.line, decl: td });
      continue;
    }

    // 嵌套函数声明
    if (head.value === 'func' && !head.escaped) {
      const fn = parseFuncDecl(st, mods);
      if (fn) stmts.push({ kind: 'nestedFunc', line: head.line, decl: fn });
      continue;
    }

    // 局部 typealias
    if (head.value === 'typealias' && !head.escaped) {
      const ta = parseTypeAliasDecl(st);
      if (ta) stmts.push({ kind: 'typealias', line: head.line, decl: ta });
      continue;
    }

    // 局部 let / var 声明
    if ((head.value === 'let' || head.value === 'var') && !head.escaped) {
      const decls = parseVarOrLetBindings(st, mods, false);
      stmts.push({ kind: 'decl', line: head.line, bindings: decls });
      continue;
    }

    // 恢复位置解析控制流语句
    st.pos = savePos;

    if (st.is('if')) {
      stmts.push(parseIfStmt(st));
      continue;
    }
    if (st.is('guard')) {
      stmts.push(parseGuardStmt(st));
      continue;
    }
    if (st.is('switch')) {
      stmts.push(parseSwitchStmt(st));
      continue;
    }
    if (st.is('do')) {
      stmts.push(parseDoStmt(st));
      continue;
    }
    if (st.is('while')) {
      const line = st.next().line;
      const [cs, ce] = scanUntilTopLevel(st, tok => tok.value === '{');
      const conds = parseConditions(tokens, cs, ce);
      const blk = st.readBalanced('{', '}');
      const body = blk ? parseBlockStatements(tokens, blk.innerStart, blk.innerEnd) : [];
      stmts.push({ kind: 'while', line, conditions: conds, body });
      continue;
    }
    if (st.is('repeat')) {
      const line = st.next().line;
      const blk = st.readBalanced('{', '}');
      const body = blk ? parseBlockStatements(tokens, blk.innerStart, blk.innerEnd) : [];
      let condTokens = [];
      if (st.match('while')) {
        const [cs, ce] = scanSimpleStmtEnd(st);
        condTokens = tokens.slice(cs, ce);
      }
      stmts.push({ kind: 'repeat', line, body, condTokens });
      continue;
    }
    if (st.is('for')) {
      const line = st.next().line;
      const [ps, pe] = scanUntilTopLevel(st, tok => tok.value === 'in' && !tok.escaped);
      st.match('in');
      const [is, ie] = scanUntilTopLevel(st, tok => tok.value === '{');
      const blk = st.readBalanced('{', '}');
      const body = blk ? parseBlockStatements(tokens, blk.innerStart, blk.innerEnd) : [];
      stmts.push({
        kind: 'for',
        line,
        patternTokens: tokens.slice(ps, pe),
        iterTokens: tokens.slice(is, ie),
        body
      });
      continue;
    }
    if (st.is('return')) {
      const line = st.next().line;
      if (!st.eof() && !st.peek().newlineBefore && !st.is(';') && !st.is('}')) {
        const [es, ee] = scanSimpleStmtEnd(st);
        stmts.push({ kind: 'return', line, exprTokens: tokens.slice(es, ee) });
      } else {
        stmts.push({ kind: 'return', line, exprTokens: [] });
      }
      continue;
    }
    if (st.is('throw')) {
      const line = st.next().line;
      const [es, ee] = scanSimpleStmtEnd(st);
      stmts.push({ kind: 'throw', line, exprTokens: tokens.slice(es, ee) });
      continue;
    }
    if (st.is('defer')) {
      const line = st.next().line;
      const blk = st.readBalanced('{', '}');
      const body = blk ? parseBlockStatements(tokens, blk.innerStart, blk.innerEnd) : [];
      stmts.push({ kind: 'defer', line, body });
      continue;
    }

    // 普通表达式 / 赋值语句
    const stmtLine = st.peek().line;
    const [es, ee] = scanSimpleStmtEnd(st);
    if (ee > es) {
      stmts.push({ kind: 'expr', line: stmtLine, tokens: tokens.slice(es, ee) });
    } else if (!st.eof()) {
      st.next();
    }
  }
  return stmts;
}

function parseIfStmt(st) {
  const line = st.next().line; // 'if'
  const [cs, ce] = scanUntilTopLevel(st, tok => tok.value === '{');
  const conditions = parseConditions(st.tokens, cs, ce);
  const thenBlk = st.readBalanced('{', '}');
  const thenBlock = thenBlk ? parseBlockStatements(st.tokens, thenBlk.innerStart, thenBlk.innerEnd) : [];
  let elseBranch = null;
  if (st.match('else')) {
    if (st.is('if')) {
      elseBranch = parseIfStmt(st);
    } else if (st.is('{')) {
      const eb = st.readBalanced('{', '}');
      elseBranch = { kind: 'block', stmts: parseBlockStatements(st.tokens, eb.innerStart, eb.innerEnd) };
    }
  }
  return { kind: 'if', line, conditions, thenBlock, elseBranch };
}

function parseGuardStmt(st) {
  const line = st.next().line; // 'guard'
  const [cs, ce] = scanUntilTopLevel(st, tok => tok.value === 'else' && !tok.escaped);
  const conditions = parseConditions(st.tokens, cs, ce);
  st.match('else');
  const eb = st.readBalanced('{', '}');
  const elseBlock = eb ? parseBlockStatements(st.tokens, eb.innerStart, eb.innerEnd) : [];
  return { kind: 'guard', line, conditions, elseBlock };
}

function parseSwitchStmt(st) {
  const line = st.next().line; // 'switch'
  const [ss, se] = scanUntilTopLevel(st, tok => tok.value === '{');
  const subjectTokens = st.tokens.slice(ss, se);
  const blk = st.readBalanced('{', '}');
  const cases = [];
  if (blk) {
    const inner = new Stream(st.tokens, blk.innerStart, blk.innerEnd);
    let curCase = null;
    let bodyStart = inner.pos;

    function flushCase(endPos) {
      if (curCase) {
        curCase.body = parseBlockStatements(st.tokens, bodyStart, endPos);
        cases.push(curCase);
      }
    }

    let dp = 0, db = 0, dc = 0;
    while (!inner.eof()) {
      const tok = inner.peek();
      if (dp === 0 && db === 0 && dc === 0) {
        // `@unknown default:`
        if (tok.value === '@' && inner.peek(1) && inner.peek(1).value === 'unknown' && inner.peek(2) && inner.peek(2).value === 'default') {
          flushCase(inner.pos);
          inner.next(); inner.next(); inner.next();
          inner.match(':');
          curCase = { isDefault: true, patterns: ['default'], body: [] };
          bodyStart = inner.pos;
          continue;
        }
        if (tok.value === 'default' && !tok.escaped && inner.peek(1) && inner.peek(1).value === ':') {
          flushCase(inner.pos);
          inner.next(); inner.next();
          curCase = { isDefault: true, patterns: ['default'], body: [] };
          bodyStart = inner.pos;
          continue;
        }
        if (tok.value === 'case' && !tok.escaped && tok.newlineBefore) {
          flushCase(inner.pos);
          inner.next(); // 'case'
          const [ps, pe] = scanUntilTopLevel(inner, x => x.value === ':');
          inner.match(':');
          const patNames = extractSwitchCaseEnumNames(st.tokens.slice(ps, pe));
          curCase = { isDefault: false, patterns: patNames, body: [] };
          bodyStart = inner.pos;
          continue;
        }
      }
      if (tok.value === '(') dp++;
      else if (tok.value === ')') dp = Math.max(0, dp - 1);
      else if (tok.value === '[') db++;
      else if (tok.value === ']') db = Math.max(0, db - 1);
      else if (tok.value === '{') dc++;
      else if (tok.value === '}') dc = Math.max(0, dc - 1);
      inner.next();
    }
    flushCase(inner.end);
  }
  return { kind: 'switch', line, subjectTokens, cases };
}

function extractSwitchCaseEnumNames(tokens) {
  const names = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].value === '.' && tokens[i + 1] && tokens[i + 1].kind === 'ident') {
      names.push(tokens[i + 1].value);
    }
  }
  return names;
}

function parseDoStmt(st) {
  const line = st.next().line; // 'do'
  const blk = st.readBalanced('{', '}');
  const body = blk ? parseBlockStatements(st.tokens, blk.innerStart, blk.innerEnd) : [];
  const catches = [];
  while (!st.eof() && st.is('catch')) {
    st.next();
    scanUntilTopLevel(st, tok => tok.value === '{');
    const cb = st.readBalanced('{', '}');
    catches.push({ body: cb ? parseBlockStatements(st.tokens, cb.innerStart, cb.innerEnd) : [] });
  }
  return { kind: 'do', line, body, catches };
}

const CONTINUATION_PREV = new Set(['=', ',', '+', '-', '*', '/', '??', '&&', '||', '==', '!=', '<', '>', '<=', '>=', ':', '->', '.', '?.', '?']);
const CONTINUATION_NEXT = new Set(['.', '?.', '??', '&&', '||', '+', '-', '*', '/', '==', '!=', '?']);

function scanSimpleStmtEnd(st) {
  const start = st.pos;
  let dp = 0, db = 0, dc = 0;
  let prev = null;
  while (!st.eof()) {
    const t = st.peek();
    if (dp === 0 && db === 0 && dc === 0) {
      if (t.value === ';') {
        const end = st.pos;
        st.next();
        return [start, end];
      }
      if (st.pos > start && t.newlineBefore) {
        // 如果前一个 token 是续行运算符，或当前 token 是 `.` / `?.` / `??` / `&&` / `||` 等链式续行，继续
        const prevContinues = prev && CONTINUATION_PREV.has(prev.value);
        const nextContinues = CONTINUATION_NEXT.has(t.value);
        const isTrailingClosure = t.value === '{';
        if (!prevContinues && !nextContinues && !isTrailingClosure) {
          break;
        }
      }
    }
    if (t.value === '(') dp++;
    else if (t.value === ')') dp = Math.max(0, dp - 1);
    else if (t.value === '[') db++;
    else if (t.value === ']') db = Math.max(0, db - 1);
    else if (t.value === '{') dc++;
    else if (t.value === '}') dc = Math.max(0, dc - 1);
    prev = st.next();
    // 顶层闭花括号结束后（例如尾随闭包 `Task { ... }`），语句结束，除非同行有后续 `.` 链式调用或 `else`
    if (dp === 0 && db === 0 && dc === 0 && prev.value === '}') {
      const nxt = st.peek();
      if (!nxt || (nxt.newlineBefore && !CONTINUATION_NEXT.has(nxt.value))) {
        break;
      }
    }
  }
  return [start, st.pos];
}

// ============================================================================
// 4. 顶层与类型成员声明解析
// ============================================================================

function parseTypeAliasDecl(st) {
  const line = st.next().line; // 'typealias'
  if (!st.isKind('ident')) return null;
  const name = st.next().value;
  if (st.is('<')) st.readBalanced('<', '>');
  if (!st.match('=')) return null;
  const target = parseTypeNode(st);
  st.match(';');
  return { name, target, line };
}

/**
 * 解析 let / var 声明（支持多行、多绑定、元组绑定、didSet/willSet 与计算属性区分）
 */
function parseVarOrLetBindings(st, mods, isMember) {
  const kwTok = st.next(); // 'let' or 'var'
  const isLet = kwTok.value === 'let';
  const isStatic = mods.has('static') || mods.has('class');
  const isLazy = mods.has('lazy');
  const results = [];

  while (!st.eof()) {
    // 元组模式，如 `let (d, r) = try await ...`
    if (st.is('(')) {
      const tup = st.readBalanced('(', ')');
      const names = [];
      for (let i = tup.innerStart; i < tup.innerEnd; i++) {
        if (st.tokens[i].kind === 'ident' && st.tokens[i].value !== '_') {
          names.push({ name: st.tokens[i].value, line: st.tokens[i].line });
        }
      }
      let tupType = null;
      if (st.match(':')) tupType = parseTypeNode(st);
      let hasDefault = false;
      let initTokens = null;
      if (st.match('=')) {
        hasDefault = true;
        const [es, ee] = scanVarInitExpr(st);
        initTokens = st.tokens.slice(es, ee);
      }
      for (let idx = 0; idx < names.length; idx++) {
        const elemType = (tupType && tupType.kind === 'tuple' && tupType.elements[idx]) ? tupType.elements[idx].type : null;
        results.push({
          name: names[idx].name,
          line: names[idx].line,
          isLet,
          isStatic,
          isLazy,
          isStored: true,
          hasDefault,
          hasObserver: false,
          typeNode: elemType,
          initExprTokens: initTokens,
          accessorStmts: []
        });
      }
      if (!st.match(',')) break;
      continue;
    }

    if (!st.isKind('ident')) break;
    const nameTok = st.next();
    let typeNode = null;
    if (st.match(':')) {
      typeNode = parseTypeNode(st);
    }

    let hasDefault = false;
    let initTokens = null;
    if (st.match('=')) {
      hasDefault = true;
      const [es, ee] = scanVarInitExpr(st);
      initTokens = st.tokens.slice(es, ee);
    }

    let isStored = true;
    let hasObserver = false;
    let accessorStmts = [];

    // 检查是否跟随属性访问器块 `{ ... }`（同表达式内或紧跟在 `: Type` / `= expr` 后）
    if (st.is('{')) {
      const blk = st.readBalanced('{', '}');
      if (blk) {
        const classified = classifyAccessorBlock(st.tokens, blk.innerStart, blk.innerEnd);
        if (classified.isObserver) {
          isStored = true;
          hasObserver = true;
          accessorStmts = classified.stmts;
        } else {
          // 如果既有 `= expr` 又有 `{ ... }`（极罕见），但通常 `{ ... }` 无 didSet/willSet 即为计算属性
          isStored = false;
          accessorStmts = classified.stmts;
        }
      }
    }

    if (nameTok.value !== '_') {
      results.push({
        name: nameTok.value,
        line: nameTok.line,
        isLet,
        isStatic,
        isLazy,
        isStored,
        hasDefault,
        hasObserver,
        typeNode,
        initExprTokens: initTokens,
        accessorStmts
      });
    }

    // 多绑定：`let a: Int, b: Int` / `var x = 1, y = 2`
    if (!st.match(',')) break;
  }
  st.match(';');
  return results;
}

function scanVarInitExpr(st) {
  const start = st.pos;
  let dp = 0, db = 0, dc = 0;
  let prev = null;
  while (!st.eof()) {
    const t = st.peek();
    if (dp === 0 && db === 0 && dc === 0) {
      if (t.value === ',' || t.value === ';') break;
      // 紧跟在默认值后的属性观察器块 `{ didSet ... }` / `{ willSet ... }`
      if (t.value === '{' && looksLikeObserverBlock(st.tokens, st.pos)) {
        break;
      }
      if (st.pos > start && t.newlineBefore) {
        const prevContinues = prev && CONTINUATION_PREV.has(prev.value);
        const nextContinues = CONTINUATION_NEXT.has(t.value);
        if (!prevContinues && !nextContinues) break;
      }
    }
    if (t.value === '(') dp++;
    else if (t.value === ')') dp = Math.max(0, dp - 1);
    else if (t.value === '[') db++;
    else if (t.value === ']') db = Math.max(0, db - 1);
    else if (t.value === '{') dc++;
    else if (t.value === '}') dc = Math.max(0, dc - 1);
    prev = st.next();
  }
  return [start, st.pos];
}

function looksLikeObserverBlock(tokens, bracePos) {
  // 扫描花括号块顶层是否直接出现 willSet / didSet
  let depth = 0;
  for (let i = bracePos; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.value === '{') { depth++; continue; }
    if (t.value === '}') { depth--; if (depth === 0) return false; continue; }
    if (depth === 1 && t.kind === 'ident' && !t.escaped && (t.value === 'didSet' || t.value === 'willSet')) {
      return true;
    }
  }
  return false;
}

function classifyAccessorBlock(tokens, innerStart, innerEnd) {
  let depth = 0;
  let hasObserver = false;
  let hasGetterSetter = false;
  const subStmts = [];
  const inner = new Stream(tokens, innerStart, innerEnd);
  const subBlocks = [];

  for (let i = innerStart; i < innerEnd; i++) {
    const t = tokens[i];
    if (t.value === '{') { depth++; continue; }
    if (t.value === '}') { depth = Math.max(0, depth - 1); continue; }
    if (depth === 0 && t.kind === 'ident' && !t.escaped) {
      if (t.value === 'didSet' || t.value === 'willSet') hasObserver = true;
      else if (t.value === 'get' || t.value === 'set' || t.value === '_read' || t.value === '_modify') hasGetterSetter = true;
    }
  }

  if (hasObserver || hasGetterSetter) {
    while (!inner.eof()) {
      const t = inner.peek();
      if (t.kind === 'ident' && !t.escaped && ['didSet', 'willSet', 'get', 'set', '_read', '_modify'].includes(t.value)) {
        inner.next();
        if (inner.is('(')) inner.readBalanced('(', ')');
        while (!inner.eof() && (inner.is('async') || inner.is('throws'))) inner.next();
        const b = inner.readBalanced('{', '}');
        if (b) subBlocks.push(...parseBlockStatements(tokens, b.innerStart, b.innerEnd));
      } else {
        inner.next();
      }
    }
    return { isObserver: hasObserver, stmts: subBlocks };
  }

  // 隐式只读计算属性体
  return { isObserver: false, stmts: parseBlockStatements(tokens, innerStart, innerEnd) };
}

function isDecoderType(typeNode, scope, env) {
  if (!typeNode) return false;
  const res = (scope || env) ? resolveTypeNode(typeNode, scope, env) : typeNode;
  return Boolean(res && res.kind === 'named' && res.name === 'Decoder');
}

function isEncoderType(typeNode, scope, env) {
  if (!typeNode) return false;
  const res = (scope || env) ? resolveTypeNode(typeNode, scope, env) : typeNode;
  return Boolean(res && res.kind === 'named' && res.name === 'Encoder');
}

function parseInitDecl(st, mods) {
  const initTok = st.next(); // 'init'
  let failable = null;
  if (st.match('?')) failable = '?';
  else if (st.match('!')) failable = '!';
  if (st.is('<')) st.readBalanced('<', '>');
  const pBlk = st.readBalanced('(', ')');
  const params = pBlk ? parseParamList(st.tokens, pBlk.innerStart, pBlk.innerEnd) : [];
  let isThrows = false;
  while (!st.eof() && !st.is('{')) {
    if (st.is('throws') || st.is('rethrows')) isThrows = true;
    if (st.is('where')) { scanUntilTopLevel(st, tok => tok.value === '{'); break; }
    if (st.is('async') || st.is('throws') || st.is('rethrows')) { st.next(); continue; }
    // protocol 中的 init 声明没有函数体
    if (st.peek().newlineBefore) break;
    st.next();
  }
  let body = null;
  if (st.is('{')) {
    const blk = st.readBalanced('{', '}');
    body = blk ? parseBlockStatements(st.tokens, blk.innerStart, blk.innerEnd) : [];
  }
  const isDecoderInit = params.length === 1 && params[0].externalLabel === 'from' && isDecoderType(params[0].typeNode);
  return {
    line: initTok.line,
    modifiers: mods,
    failable,
    params,
    isThrows,
    isDecoderInit,
    body
  };
}

function parseFuncDecl(st, mods) {
  const fnTok = st.next(); // 'func'
  if (st.eof()) return null;
  let name = '';
  if (st.isKind('ident') || st.isKind('punct')) name = st.next().value;
  if (st.is('<')) st.readBalanced('<', '>');
  const pBlk = st.readBalanced('(', ')');
  const params = pBlk ? parseParamList(st.tokens, pBlk.innerStart, pBlk.innerEnd) : [];
  let returnType = null;
  while (!st.eof() && !st.is('{')) {
    if (st.is('async') || st.is('throws') || st.is('rethrows')) { st.next(); continue; }
    if (st.match('->')) {
      returnType = parseTypeNode(st);
      continue;
    }
    if (st.is('where')) {
      scanUntilTopLevel(st, tok => tok.value === '{');
      break;
    }
    if (st.peek().newlineBefore) break;
    st.next();
  }
  let body = null;
  if (st.is('{')) {
    const blk = st.readBalanced('{', '}');
    body = blk ? parseBlockStatements(st.tokens, blk.innerStart, blk.innerEnd) : [];
  }
  const isEncoderMethod = name === 'encode' && params.length === 1 && params[0].externalLabel === 'to' && isEncoderType(params[0].typeNode);
  return {
    name,
    line: fnTok.line,
    modifiers: mods,
    params,
    returnType,
    isEncoderMethod,
    body
  };
}

function parseInheritanceList(st) {
  const list = [];
  if (!st.match(':')) return list;
  while (!st.eof() && !st.is('{') && !st.is('where')) {
    const tn = parseTypeNode(st);
    if (tn) list.push(tn);
    else st.next();
    if (!st.match(',')) break;
  }
  if (st.is('where')) {
    scanUntilTopLevel(st, tok => tok.value === '{');
  }
  return list;
}

function parseCodingKeysBody(tokens, innerStart, innerEnd, line, inheritances) {
  const st = new Stream(tokens, innerStart, innerEnd);
  const cases = [];
  while (!st.eof()) {
    if (st.is('case')) {
      st.next(); // 'case'
      while (!st.eof()) {
        if (!st.isKind('ident')) break;
        const nameTok = st.next();
        let rawValue = null;
        if (st.match('=')) {
          if (!st.eof()) rawValue = st.next().value;
        }
        cases.push({ name: nameTok.value, rawValue, line: nameTok.line });
        if (!st.match(',')) break;
      }
      st.match(';');
      continue;
    }
    if (st.is('{')) { st.readBalanced('{', '}'); continue; }
    st.next();
  }
  return { line, cases, inheritances };
}

function parseEnumCases(tokens, innerStart, innerEnd) {
  const st = new Stream(tokens, innerStart, innerEnd);
  const caseNames = new Set();
  while (!st.eof()) {
    if (st.is('indirect')) { st.next(); continue; }
    if (st.is('case')) {
      st.next();
      while (!st.eof()) {
        if (!st.isKind('ident')) break;
        caseNames.add(st.next().value);
        if (st.is('(')) st.readBalanced('(', ')');
        if (st.match('=')) {
          while (!st.eof() && !st.is(',') && !st.peek().newlineBefore && !st.is(';')) st.next();
        }
        if (!st.match(',')) break;
      }
      st.match(';');
      continue;
    }
    if (st.is('{')) { st.readBalanced('{', '}'); continue; }
    st.next();
  }
  return caseNames;
}

function parseTypeDecl(st, rel, parentQual, mods) {
  const kindTok = st.next(); // struct / class / actor / enum / protocol
  if (!st.isKind('ident')) return null;
  const name = st.next().value;
  const qualifiedName = parentQual ? `${parentQual}.${name}` : name;
  if (st.is('<')) st.readBalanced('<', '>');
  const inheritances = parseInheritanceList(st);
  const blk = st.readBalanced('{', '}');

  const decl = {
    kind: kindTok.value,
    name,
    qualifiedName,
    parentQualifiedName: parentQual || null,
    rel,
    line: kindTok.line,
    modifiers: mods,
    inheritances,
    typealiases: new Map(),
    properties: [],
    inits: [],
    methods: [],
    nestedTypes: [],
    codingKeys: null,
    enumCases: new Set()
  };

  if (!blk) return decl;

  if (decl.kind === 'enum') {
    decl.enumCases = parseEnumCases(st.tokens, blk.innerStart, blk.innerEnd);
  }

  parseTypeBodyMembers(st.tokens, blk.innerStart, blk.innerEnd, decl, rel);
  return decl;
}

function parseExtensionDecl(st, rel, mods) {
  const extTok = st.next(); // 'extension'
  const targetType = parseTypeNode(st);
  const targetName = targetType ? (targetType.fullName || targetType.name) : '';
  const inheritances = parseInheritanceList(st);
  const blk = st.readBalanced('{', '}');

  const ext = {
    kind: 'extension',
    targetName,
    rel,
    line: extTok.line,
    modifiers: mods,
    inheritances,
    typealiases: new Map(),
    properties: [],
    inits: [],
    methods: [],
    nestedTypes: [],
    codingKeys: null
  };
  if (blk) {
    parseTypeBodyMembers(st.tokens, blk.innerStart, blk.innerEnd, ext, rel);
  }
  return ext;
}

function parseTypeBodyMembers(tokens, innerStart, innerEnd, ownerDecl, rel) {
  const st = new Stream(tokens, innerStart, innerEnd);
  const qualPrefix = ownerDecl.qualifiedName || ownerDecl.targetName || '';

  while (!st.eof()) {
    if (st.match(';')) continue;
    skipAttributes(st);
    const mods = skipModifiers(st);
    const head = st.peek();
    if (!head) break;

    if (head.kind === 'ident' && !head.escaped) {
      if (head.value === 'typealias') {
        const ta = parseTypeAliasDecl(st);
        if (ta) ownerDecl.typealiases.set(ta.name, ta);
        continue;
      }
      if (head.value === 'let' || head.value === 'var') {
        const props = parseVarOrLetBindings(st, mods, true);
        for (const p of props) ownerDecl.properties.push(p);
        continue;
      }
      if (head.value === 'init') {
        const initDecl = parseInitDecl(st, mods);
        if (initDecl) ownerDecl.inits.push(initDecl);
        continue;
      }
      if (head.value === 'deinit') {
        st.next();
        if (st.is('{')) st.readBalanced('{', '}');
        continue;
      }
      if (head.value === 'func') {
        const fn = parseFuncDecl(st, mods);
        if (fn) ownerDecl.methods.push(fn);
        continue;
      }
      if (head.value === 'subscript') {
        st.next();
        if (st.is('(')) st.readBalanced('(', ')');
        scanUntilTopLevel(st, tok => tok.value === '{');
        if (st.is('{')) st.readBalanced('{', '}');
        continue;
      }
      if (head.value === 'enum' && st.peek(1) && st.peek(1).value === 'CodingKeys') {
        const ckTok = st.next(); // 'enum'
        st.next(); // 'CodingKeys'
        const inh = parseInheritanceList(st);
        const ckBlk = st.readBalanced('{', '}');
        if (ckBlk) {
          ownerDecl.codingKeys = parseCodingKeysBody(st.tokens, ckBlk.innerStart, ckBlk.innerEnd, ckTok.line, inh);
        }
        continue;
      }
      if (['struct', 'class', 'actor', 'enum', 'protocol'].includes(head.value)) {
        const nested = parseTypeDecl(st, rel, qualPrefix, mods);
        if (nested) ownerDecl.nestedTypes.push(nested);
        continue;
      }
      if (head.value === 'case' && ownerDecl.kind === 'enum') {
        st.next();
        while (!st.eof() && !st.peek().newlineBefore && !st.is(';')) {
          if (st.is('(')) st.readBalanced('(', ')');
          else st.next();
        }
        continue;
      }
    }

    // 跳过未识别成员 token（若是块则整块跳过）
    if (st.is('{')) st.readBalanced('{', '}');
    else st.next();
  }
}

function parseSwiftFile(rel, src) {
  const tokens = tokenizeSwift(src);
  const st = new Stream(tokens, 0, tokens.length);
  const file = {
    rel,
    src,
    types: [],
    extensions: [],
    typealiases: new Map(),
    functions: [],
    globals: []
  };

  while (!st.eof()) {
    if (st.match(';')) continue;
    skipAttributes(st);
    const mods = skipModifiers(st);
    const head = st.peek();
    if (!head) break;

    if (head.kind === 'ident' && !head.escaped) {
      if (head.value === 'import') {
        st.next();
        while (!st.eof() && !st.peek().newlineBefore && !st.is(';')) st.next();
        continue;
      }
      if (head.value === 'typealias') {
        const ta = parseTypeAliasDecl(st);
        if (ta) file.typealiases.set(ta.name, ta);
        continue;
      }
      if (['struct', 'class', 'actor', 'enum', 'protocol'].includes(head.value)) {
        const td = parseTypeDecl(st, rel, '', mods);
        if (td) file.types.push(td);
        continue;
      }
      if (head.value === 'extension') {
        const ext = parseExtensionDecl(st, rel, mods);
        if (ext) file.extensions.push(ext);
        continue;
      }
      if (head.value === 'func') {
        const fn = parseFuncDecl(st, mods);
        if (fn) file.functions.push(fn);
        continue;
      }
      if (head.value === 'let' || head.value === 'var') {
        const props = parseVarOrLetBindings(st, mods, false);
        for (const p of props) file.globals.push(p);
        continue;
      }
    }

    if (st.is('{')) st.readBalanced('{', '}');
    else st.next();
  }

  return file;
}

// ============================================================================
// 5. 类型环境与作用域解析（无全文件变量名/属性名全局汇总）
// ============================================================================

const BUILTIN_NON_OPTIONAL_TYPES = new Set([
  'Bool', 'Int', 'Int8', 'Int16', 'Int32', 'Int64', 'UInt', 'UInt8', 'UInt16', 'UInt32', 'UInt64',
  'Double', 'Float', 'CGFloat', 'String', 'Substring', 'Character', 'StaticString',
  'Data', 'Date', 'URL', 'UUID', 'Locale', 'Calendar', 'TimeZone', 'CharacterSet',
  'URLRequest', 'URLResponse', 'HTTPURLResponse', 'URLComponents', 'URLQueryItem', 'URLSession',
  'URLSessionConfiguration', 'URLSessionTask', 'URLSessionWebSocketTask', 'URLError',
  'Color', 'Font', 'Image', 'Text', 'View', 'Scene', 'Binding', 'State', 'StateObject',
  'ObservedObject', 'EnvironmentObject', 'Environment', 'Published', 'ObservableObject',
  'UIImage', 'UIColor', 'UIPasteboard', 'UIImpactFeedbackGenerator', 'CGSize', 'CGPoint', 'CGRect',
  'Timer', 'RunLoop', 'DispatchQueue', 'DispatchWorkItem', 'Task', 'Error', 'LocalizedError',
  'DecodingError', 'JSONDecoder', 'JSONEncoder', 'JSONSerialization', 'UserDefaults', 'Bundle',
  'NSObject', 'NSNull', 'CFTypeRef', 'CFDictionary', 'OSStatus', 'Void', 'Never', 'Any', 'AnyObject',
  'Set', 'Array', 'Dictionary', 'Result', 'ClosedRange', 'Range', 'CodingKey', 'Decoder', 'Encoder',
  'UNUserNotificationCenter', 'UNMutableNotificationContent', 'UNNotificationRequest',
  'UNTimeIntervalNotificationTrigger', 'UNNotificationSettings', 'UNAuthorizationStatus',
  'Activity', 'ActivityAuthorizationInfo', 'ActivityAttributes', 'Widget', 'WidgetConfiguration',
  'Codable', 'Decodable', 'Encodable', 'Equatable', 'Hashable', 'Identifiable', 'Comparable', 'Sendable'
]);

const KNOWN_NON_CODABLE_PROTOCOLS = new Set([
  'Equatable', 'Hashable', 'Identifiable', 'Comparable', 'Sendable', 'Error', 'LocalizedError',
  'CustomStringConvertible', 'CaseIterable', 'RawRepresentable', 'CodingKey',
  'View', 'App', 'Scene', 'ViewModifier', 'Widget', 'ActivityAttributes',
  'ObservableObject', 'NSObject', 'URLSessionDelegate', 'URLSessionWebSocketDelegate',
  'String', 'Int', 'Double'
]);

function buildGlobalEnv(parsedFiles) {
  const typesByQual = new Map();
  const typesBySimple = new Map(); // simpleName -> TypeDecl[]
  const globalAliases = new Map(); // name -> TypeNode
  const globalFunctions = new Map(); // name -> FuncDecl
  const globalVars = new Map(); // name -> PropDecl

  function registerType(td) {
    typesByQual.set(td.qualifiedName, td);
    if (!typesBySimple.has(td.name)) typesBySimple.set(td.name, []);
    typesBySimple.get(td.name).push(td);
    for (const nt of td.nestedTypes) registerType(nt);
  }

  for (const pf of parsedFiles) {
    for (const [k, ta] of pf.typealiases.entries()) {
      globalAliases.set(k, ta.target);
    }
    for (const td of pf.types) registerType(td);
    for (const fn of pf.functions) globalFunctions.set(fn.name, fn);
    for (const g of pf.globals) globalVars.set(g.name, g);
  }

  // 合并 extension 到对应 TypeDecl（协议遵循、方法、计算属性、typealias、CodingKeys）
  for (const pf of parsedFiles) {
    for (const ext of pf.extensions) {
      let target = typesByQual.get(ext.targetName);
      if (!target) {
        const list = typesBySimple.get(ext.targetName);
        if (list && list.length === 1) target = list[0];
      }
      if (!target) continue;
      for (const inh of ext.inheritances) target.inheritances.push(inh);
      for (const [k, ta] of ext.typealiases.entries()) target.typealiases.set(k, ta);
      for (const p of ext.properties) target.properties.push(p);
      for (const ini of ext.inits) target.inits.push(ini);
      for (const m of ext.methods) target.methods.push(m);
      if (ext.codingKeys && !target.codingKeys) target.codingKeys = ext.codingKeys;
      for (const nt of ext.nestedTypes) {
        target.nestedTypes.push(nt);
        registerType(nt);
      }
    }
  }

  return { typesByQual, typesBySimple, globalAliases, globalFunctions, globalVars };
}

class LexicalScope {
  constructor(parent, currentType = null) {
    this.parent = parent || null;
    this.currentType = currentType || (parent ? parent.currentType : null);
    this.vars = new Map(); // name -> { type: TypeNode | null, certainty: 'KNOWN'|'UNKNOWN' }
    this.typealiases = new Map(); // name -> TypeNode
  }
  defineVar(name, type, certainty = 'KNOWN') {
    if (!name || name === '_') return;
    this.vars.set(name, { type: type || null, certainty: type ? certainty : 'UNKNOWN' });
  }
  lookupVar(name) {
    let s = this;
    while (s) {
      if (s.vars.has(name)) return s.vars.get(name);
      s = s.parent;
    }
    return null;
  }
  lookupAlias(name, env) {
    let s = this;
    while (s) {
      if (s.typealiases.has(name)) return s.typealiases.get(name);
      if (s.currentType && s.currentType.typealiases && s.currentType.typealiases.has(name)) {
        return s.currentType.typealiases.get(name).target;
      }
      s = s.parent;
    }
    if (env && env.globalAliases.has(name)) return env.globalAliases.get(name);
    return null;
  }
}

function resolveTypeNode(node, scope, env, visited = new Set()) {
  if (!node) return null;
  switch (node.kind) {
    case 'optional':
      return { kind: 'optional', inner: resolveTypeNode(node.inner, scope, env, visited) };
    case 'iuo':
      return { kind: 'iuo', inner: resolveTypeNode(node.inner, scope, env, visited) };
    case 'dict':
      return {
        kind: 'dict',
        key: resolveTypeNode(node.key, scope, env, visited),
        value: resolveTypeNode(node.value, scope, env, visited)
      };
    case 'array':
      return { kind: 'array', element: resolveTypeNode(node.element, scope, env, visited) };
    case 'tuple':
      return { kind: 'tuple', elements: (node.elements || []).map(e => ({ label: e.label, type: resolveTypeNode(e.type, scope, env, visited) })) };
    case 'func':
      return { kind: 'func', params: (node.params || []).map(p => resolveTypeNode(p, scope, env, visited)), ret: resolveTypeNode(node.ret, scope, env, visited) };
    case 'named': {
      const aliasKey = node.fullName || node.name;
      if (!visited.has(aliasKey)) {
        const aliased = scope ? scope.lookupAlias(node.name, env) : (env && env.globalAliases.get(node.name));
        if (aliased) {
          const nextVisited = new Set(visited);
          nextVisited.add(aliasKey);
          return resolveTypeNode(aliased, scope, env, nextVisited);
        }
      }
      return {
        ...node,
        args: (node.args || []).map(a => resolveTypeNode(a, scope, env, visited))
      };
    }
    default:
      return node;
  }
}

function lookupTypeDecl(typeNode, scope, env) {
  const res = resolveTypeNode(typeNode, scope, env);
  if (!res || res.kind !== 'named') return null;
  // 先查当前类型的嵌套类型
  if (scope && scope.currentType) {
    const nestedKey = `${scope.currentType.qualifiedName}.${res.fullName || res.name}`;
    if (env.typesByQual.has(nestedKey)) return env.typesByQual.get(nestedKey);
    if (scope.currentType.parentQualifiedName) {
      const sibKey = `${scope.currentType.parentQualifiedName}.${res.fullName || res.name}`;
      if (env.typesByQual.has(sibKey)) return env.typesByQual.get(sibKey);
    }
  }
  if (env.typesByQual.has(res.fullName)) return env.typesByQual.get(res.fullName);
  const bySimple = env.typesBySimple.get(res.name);
  if (bySimple && bySimple.length === 1) return bySimple[0];
  return null;
}

function classifyTypeOptionality(typeNode, scope, env) {
  const res = resolveTypeNode(typeNode, scope, env);
  if (!res) return 'UNKNOWN';
  if (res.kind === 'optional' || res.kind === 'iuo') return 'OPTIONAL';
  if (res.kind === 'dict' || res.kind === 'array' || res.kind === 'tuple' || res.kind === 'func') return 'NON_OPTIONAL';
  if (res.kind === 'named') {
    if (BUILTIN_NON_OPTIONAL_TYPES.has(res.name)) return 'NON_OPTIONAL';
    if (lookupTypeDecl(res, scope, env)) return 'NON_OPTIONAL';
    return 'UNKNOWN';
  }
  return 'UNKNOWN';
}

function unwrapOptionalOnce(typeNode, scope, env) {
  const res = resolveTypeNode(typeNode, scope, env);
  if (!res) return null;
  if (res.kind === 'optional' || res.kind === 'iuo') return res.inner;
  return res;
}

// ============================================================================
// 6. G1 / G2 / G3 / G4 / G5 审计逻辑
// ============================================================================

function makeRuleBucket() {
  return { status: 'PASS', errors: [], unknowns: [], checked: 0 };
}

function finalizeRuleStatus(bucket) {
  if (bucket.errors.length > 0) bucket.status = 'ERROR';
  else if (bucket.unknowns.length > 0) bucket.status = 'UNKNOWN';
  else bucket.status = 'PASS';
}

// ---------- G1: 同一类型（含嵌套类型隔离、static 与实例隔离）内的重复属性声明 ----------
function auditG1(allTypes, recordError) {
  for (const td of allTypes) {
    if (td.kind === 'protocol') continue;
    const seenInst = new Map();
    const seenStatic = new Map();
    for (const p of td.properties) {
      const map = p.isStatic ? seenStatic : seenInst;
      if (map.has(p.name)) {
        const first = map.get(p.name);
        recordError('G1', td.rel, p.line,
          `${td.qualifiedName}.${p.name} 重复声明（首次声明于第 ${first.line} 行）`,
          `${td.qualifiedName}.${p.name}`);
      } else {
        map.set(p.name, p);
      }
    }
  }
}

// ---------- G2: Initializer 必达赋值控制流分析（CFG） ----------

const TERMINATING_CALLS = new Set(['fatalError', 'preconditionFailure', 'abort', 'exit']);

function findDirectAssignedProp(stmtTokens, localShadowSet, storedPropSet) {
  // 找到顶层 `=`（非 `==`, `!=`, `<=`, `>=`）
  let dp = 0, db = 0, dc = 0;
  let eqIdx = -1;
  for (let i = 0; i < stmtTokens.length; i++) {
    const v = stmtTokens[i].value;
    if (v === '(') dp++;
    else if (v === ')') dp = Math.max(0, dp - 1);
    else if (v === '[') db++;
    else if (v === ']') db = Math.max(0, db - 1);
    else if (v === '{') dc++;
    else if (v === '}') dc = Math.max(0, dc - 1);
    else if (dp === 0 && db === 0 && dc === 0 && v === '=') {
      eqIdx = i;
      break;
    }
  }
  if (eqIdx <= 0) return null;
  const lhs = stmtTokens.slice(0, eqIdx);
  // `self.prop = ...`
  if (lhs.length === 3 && lhs[0].value === 'self' && lhs[1].value === '.' && lhs[2].kind === 'ident') {
    const name = lhs[2].value;
    if (storedPropSet.has(name)) return name;
  }
  // `prop = ...`（未与参数或局部变量重名遮蔽）
  if (lhs.length === 1 && lhs[0].kind === 'ident') {
    const name = lhs[0].value;
    if (storedPropSet.has(name) && !localShadowSet.has(name)) return name;
  }
  return null;
}

function isSelfInitCall(stmtTokens) {
  // 匹配 `self.init(...)` 或 `try self.init(...)` / `try? self.init(...)`
  let idx = 0;
  while (idx < stmtTokens.length && (stmtTokens[idx].value === 'try' || stmtTokens[idx].value === 'await' || stmtTokens[idx].value === '?' || stmtTokens[idx].value === '!')) idx++;
  return (
    stmtTokens[idx] && stmtTokens[idx].value === 'self' &&
    stmtTokens[idx + 1] && stmtTokens[idx + 1].value === '.' &&
    stmtTokens[idx + 2] && stmtTokens[idx + 2].value === 'init' &&
    stmtTokens[idx + 3] && stmtTokens[idx + 3].value === '('
  );
}

function isTerminatingExpr(stmtTokens) {
  return stmtTokens.length >= 2 && stmtTokens[0].kind === 'ident' && TERMINATING_CALLS.has(stmtTokens[0].value) && stmtTokens[1].value === '(';
}

function analyzeInitCFG(stmts, inAssigned, localShadowSet, storedPropSet, env, scope) {
  let assigned = new Set(inAssigned);
  let shadows = new Set(localShadowSet);
  let delegated = false;
  let terminates = false;
  const uncertainProps = new Set(); // 在非穷尽 switch 等不确定路径中“看似已赋值但无法静态证明穷尽”

  for (const s of stmts) {
    if (terminates) break;

    if (s.kind === 'return' || s.kind === 'throw') {
      terminates = true;
      break;
    }

    if (s.kind === 'decl') {
      for (const b of s.bindings) shadows.add(b.name);
      continue;
    }

    if (s.kind === 'nestedFunc' || s.kind === 'nestedType' || s.kind === 'typealias' || s.kind === 'defer') {
      // 嵌套函数、类型、defer 不计入 Phase 1 同步初始化
      continue;
    }

    if (s.kind === 'expr') {
      if (isTerminatingExpr(s.tokens)) {
        terminates = true;
        break;
      }
      if (isSelfInitCall(s.tokens)) {
        delegated = true;
        continue;
      }
      const p = findDirectAssignedProp(s.tokens, shadows, storedPropSet);
      if (p) {
        assigned.add(p);
        uncertainProps.delete(p);
      }
      continue;
    }

    if (s.kind === 'guard') {
      // guard 的条件绑定变量在后续语句可见
      for (const c of s.conditions) {
        if (c.kind === 'optBind') shadows.add(c.name);
      }
      continue;
    }

    if (s.kind === 'if') {
      const branches = collectIfBranches(s);
      const hasFinalElse = branches.hasElse;
      if (!hasFinalElse) {
        // 无 else 时，if 内部赋值不能证明必达
        continue;
      }
      const branchResults = branches.blocks.map(blk => {
        const bShadows = new Set(shadows);
        for (const c of blk.conds || []) {
          if (c.kind === 'optBind') bShadows.add(c.name);
        }
        return analyzeInitCFG(blk.stmts, assigned, bShadows, storedPropSet, env, scope);
      });
      const live = branchResults.filter(r => !r.terminates);
      if (live.length === 0) {
        terminates = true;
        break;
      }
      // 所有非终止分支的必达集合交集
      const nextAssigned = new Set();
      for (const p of storedPropSet) {
        if (live.every(r => r.delegated || r.assigned.has(p))) nextAssigned.add(p);
        else if (live.every(r => r.delegated || r.assigned.has(p) || r.uncertainProps.has(p))) uncertainProps.add(p);
      }
      assigned = nextAssigned;
      if (live.every(r => r.delegated)) delegated = true;
      continue;
    }

    if (s.kind === 'switch') {
      const hasDefault = s.cases.some(c => c.isDefault);
      let isProvenExhaustive = hasDefault;
      // 若无 default，检查 subject 是否为项目内已知 enum 且覆盖全部 case
      if (!isProvenExhaustive && s.subjectTokens.length > 0) {
        const subjRes = inferExprType(s.subjectTokens, scope, env);
        const enumDecl = subjRes.type ? lookupTypeDecl(subjRes.type, scope, env) : null;
        if (enumDecl && enumDecl.kind === 'enum' && enumDecl.enumCases.size > 0) {
          const covered = new Set();
          for (const c of s.cases) for (const pat of c.patterns) covered.add(pat);
          if ([...enumDecl.enumCases].every(ec => covered.has(ec))) {
            isProvenExhaustive = true;
          }
        }
      }

      const caseResults = s.cases.map(c => analyzeInitCFG(c.body, assigned, shadows, storedPropSet, env, scope));
      const live = caseResults.filter(r => !r.terminates);

      if (isProvenExhaustive) {
        if (live.length === 0) {
          terminates = true;
          break;
        }
        const nextAssigned = new Set();
        for (const p of storedPropSet) {
          if (live.every(r => r.delegated || r.assigned.has(p))) nextAssigned.add(p);
          else if (live.every(r => r.delegated || r.assigned.has(p) || r.uncertainProps.has(p))) uncertainProps.add(p);
        }
        assigned = nextAssigned;
        if (live.every(r => r.delegated)) delegated = true;
      } else if (live.length > 0) {
        // 无法静态证明 switch 穷尽：如果全部已列出分支都初始化了某属性，标记为 uncertain（→ UNKNOWN，而非 PASS！）
        for (const p of storedPropSet) {
          if (!assigned.has(p) && live.every(r => r.delegated || r.assigned.has(p) || r.uncertainProps.has(p))) {
            uncertainProps.add(p);
          }
        }
      }
      continue;
    }

    if (s.kind === 'do') {
      const doRes = analyzeInitCFG(s.body, assigned, shadows, storedPropSet, env, scope);
      const catchResList = s.catches.map(c => analyzeInitCFG(c.body, assigned, shadows, storedPropSet, env, scope));
      const allPaths = [doRes, ...catchResList].filter(r => !r.terminates);
      if (allPaths.length === 0) {
        terminates = true;
        break;
      }
      const nextAssigned = new Set();
      for (const p of storedPropSet) {
        if (allPaths.every(r => r.delegated || r.assigned.has(p))) nextAssigned.add(p);
        else if (allPaths.every(r => r.delegated || r.assigned.has(p) || r.uncertainProps.has(p))) uncertainProps.add(p);
      }
      assigned = nextAssigned;
      if (allPaths.every(r => r.delegated)) delegated = true;
      continue;
    }

    if (s.kind === 'repeat') {
      // repeat-while 至少执行一次，但若循环体内含 break 则不一定执行到底（保守只取无 break 前缀）
      const hasBreak = s.body.some(st => st.kind === 'expr' && st.tokens[0] && st.tokens[0].value === 'break');
      if (!hasBreak) {
        const repRes = analyzeInitCFG(s.body, assigned, shadows, storedPropSet, env, scope);
        assigned = repRes.assigned;
        if (repRes.delegated) delegated = true;
      }
      continue;
    }

    // for / while 可能执行 0 次，不建立必达赋值
  }

  return { assigned, terminates, delegated, uncertainProps };
}

function collectIfBranches(ifStmt) {
  const blocks = [{ conds: ifStmt.conditions, stmts: ifStmt.thenBlock }];
  let cur = ifStmt.elseBranch;
  let hasElse = false;
  while (cur) {
    if (cur.kind === 'if') {
      blocks.push({ conds: cur.conditions, stmts: cur.thenBlock });
      cur = cur.elseBranch;
    } else if (cur.kind === 'block') {
      blocks.push({ conds: [], stmts: cur.stmts });
      hasElse = true;
      cur = null;
    } else {
      break;
    }
  }
  return { blocks, hasElse };
}

function auditG2(allTypes, env, recordError, recordUnknown, bumpChecked) {
  for (const td of allTypes) {
    if (td.kind !== 'struct' && td.kind !== 'class' && td.kind !== 'actor') continue;
    const typeScope = new LexicalScope(null, td);
    const storedProps = td.properties.filter(p => !p.isStatic && p.isStored && !p.isLazy);
    const storedPropSet = new Set(storedProps.map(p => p.name));

    for (const ini of td.inits) {
      if (ini.body === null) continue;
      const isDec = ini.isDecoderInit || (ini.params.length === 1 && ini.params[0].externalLabel === 'from' && isDecoderType(ini.params[0].typeNode, typeScope, env));
      if (isDec) continue; // init(from:) 由 Codable/G3 专项关注
      bumpChecked('G2');

      const initScope = new LexicalScope(typeScope, td);
      const paramNames = new Set();
      for (const param of ini.params) {
        if (param.internalName && param.internalName !== '_') {
          paramNames.add(param.internalName);
          initScope.defineVar(param.internalName, param.typeNode, param.typeNode ? 'KNOWN' : 'UNKNOWN');
        }
      }

      const cfg = analyzeInitCFG(ini.body, new Set(), paramNames, storedPropSet, env, initScope);

      // convenience init 必须在所有非终止路径委托调用 self.init(...)
      if (ini.modifiers.has('convenience')) {
        if (!cfg.terminates && !cfg.delegated) {
          recordError('G2', td.rel, ini.line,
            `${td.qualifiedName}.convenience init 必须在所有非终止路径调用 self.init(...) 完成委托初始化`,
            `${td.qualifiedName}.init`);
        }
        continue;
      }

      // 普通/required/override init 若在全部非终止路径均调用 self.init(...) 则合法委托
      if (cfg.terminates || cfg.delegated) continue;

      for (const p of storedProps) {
        if (p.hasDefault) continue;
        const opt = classifyTypeOptionality(p.typeNode, typeScope, env);
        // Swift 规则：let 可选属性没有隐式 nil 默认值，必须初始化；var 仅在明确为 Optional 时自动初始化为 nil
        if (!p.isLet && opt === 'OPTIONAL') continue;

        if (cfg.assigned.has(p.name)) continue;

        if (cfg.uncertainProps.has(p.name)) {
          recordUnknown('G2', td.rel, ini.line,
            `${td.qualifiedName}.init 对 \`${p.isLet ? 'let' : 'var'} ${p.name}: ${typeToString(p.typeNode)}\` 仅在无法静态证明穷尽的分支（如外部枚举 switch）中赋值，需由 Swift 编译器确认`,
            `${td.qualifiedName}.${p.name}`);
          continue;
        }

        if (!p.isLet && opt === 'UNKNOWN') {
          recordUnknown('G2', td.rel, ini.line,
            `${td.qualifiedName}.init 未显式初始化 \`var ${p.name}: ${typeToString(p.typeNode)}\`，且无法静态确定该类型是否为 Optional`,
            `${td.qualifiedName}.${p.name}`);
          continue;
        }

        recordError('G2', td.rel, ini.line,
          `${td.qualifiedName}.init 存在未初始化 \`${p.isLet ? 'let' : 'var'} ${p.name}: ${typeToString(p.typeNode)}\` 的路径（声明于第 ${p.line} 行）`,
          `${td.qualifiedName}.${p.name}`);
      }
    }
  }
}

// ---------- G3: CodingKeys 协议遵循与 Encoder / Decoder 合成方向 ----------

function resolveCodableConformance(td, env, visited = new Set()) {
  let decodable = false;
  let encodable = false;
  let hasUnknownProto = false;
  const typeScope = new LexicalScope(null, td);

  function checkTypeNode(tn) {
    const res = resolveTypeNode(tn, typeScope, env);
    if (!res) return;
    if (res.kind === 'composition') {
      for (const sub of res.types || []) checkTypeNode(sub);
      return;
    }
    if (res.kind !== 'named') return;
    const name = res.name;
    if (name === 'Codable') { decodable = true; encodable = true; return; }
    if (name === 'Decodable') { decodable = true; return; }
    if (name === 'Encodable') { encodable = true; return; }
    if (KNOWN_NON_CODABLE_PROTOCOLS.has(name)) return;
    const decl = lookupTypeDecl(res, typeScope, env);
    if (decl && !visited.has(decl.qualifiedName)) {
      visited.add(decl.qualifiedName);
      const sub = resolveCodableConformance(decl, env, visited);
      if (sub.decodable) decodable = true;
      if (sub.encodable) encodable = true;
      if (sub.hasUnknownProto) hasUnknownProto = true;
      return;
    }
    // 外部未知协议/超类：无法排除其精炼了 Codable/Decodable/Encodable
    hasUnknownProto = true;
  }

  for (const inh of td.inheritances) checkTypeNode(inh);
  return { decodable, encodable, hasUnknownProto };
}

function auditG3(allTypes, env, recordError, recordUnknown, bumpChecked) {
  for (const td of allTypes) {
    if (!td.codingKeys) continue;
    if (td.kind !== 'struct' && td.kind !== 'class' && td.kind !== 'actor') continue;
    bumpChecked('G3');

    const typeScope = new LexicalScope(null, td);
    const conf = resolveCodableConformance(td, env);
    const hasCustomDecode = td.inits.some(ini =>
      ini.isDecoderInit || (ini.params.length === 1 && ini.params[0].externalLabel === 'from' && isDecoderType(ini.params[0].typeNode, typeScope, env))
    );
    const hasCustomEncode = td.methods.some(m =>
      m.isEncoderMethod || (m.name === 'encode' && m.params.length === 1 && m.params[0].externalLabel === 'to' && isEncoderType(m.params[0].typeNode, typeScope, env))
    );

    const storedProps = td.properties.filter(p => !p.isStatic && p.isStored);
    const storedMap = new Map(storedProps.map(p => [p.name, p]));
    const ckSet = new Set(td.codingKeys.cases.map(c => c.name));

    const missingForDecode = [];
    for (const p of storedProps) {
      if (ckSet.has(p.name)) continue;
      if (p.hasDefault) continue;
      const opt = classifyTypeOptionality(p.typeNode, typeScope, env);
      // Swift Decodable 合成：var x: T? 有隐式 nil 默认值可省略，let x: T? 与非可选属性无默认值则必须出现在 CodingKeys
      if (!p.isLet && opt === 'OPTIONAL') continue;
      missingForDecode.push({ prop: p, opt });
    }
    const extraKeys = td.codingKeys.cases.filter(c => !storedMap.has(c.name));

    // 若根本不遵循 Codable/Decodable/Encodable
    if (!conf.decodable && !conf.encodable) {
      if (conf.hasUnknownProto && (missingForDecode.length > 0 || extraKeys.length > 0)) {
        recordUnknown('G3', td.rel, td.line,
          `${td.qualifiedName} 继承未知外部协议且定义了不完全匹配的 CodingKeys（无法静态确认是否触发 Codable 合成）`,
          td.qualifiedName);
      }
      continue;
    }

    const needsSynthDecode = conf.decodable && !hasCustomDecode;
    const needsSynthEncode = conf.encodable && !hasCustomEncode;

    if (needsSynthDecode) {
      for (const item of missingForDecode) {
        if (!item.prop.isLet && item.opt === 'UNKNOWN') {
          recordUnknown('G3', td.rel, td.line,
            `${td.qualifiedName}（自动合成 Decodable）属性 \`var ${item.prop.name}: ${typeToString(item.prop.typeNode)}\` 未在 CodingKeys 中，且无法确定是否为 Optional`,
            `${td.qualifiedName}.${item.prop.name}`);
        } else {
          recordError('G3', td.rel, td.line,
            `${td.qualifiedName} 自动合成 Decodable 失败：无默认值存储属性 \`${item.prop.name}\` 未包含在 CodingKeys 中`,
            `${td.qualifiedName}.${item.prop.name}`);
        }
      }
      for (const ex of extraKeys) {
        recordError('G3', td.rel, ex.line,
          `${td.qualifiedName} 自动合成 Decodable 失败：CodingKeys.case \`${ex.name}\` 无对应存储属性`,
          `${td.qualifiedName}.CodingKeys.${ex.name}`);
      }
    }

    if (needsSynthEncode) {
      // Encodable 合成允许省略存储属性（表示不编码），但 CodingKeys 中绝不能出现无对应存储属性的 case
      for (const ex of extraKeys) {
        if (needsSynthDecode) continue; // 避免同项重复报错
        recordError('G3', td.rel, ex.line,
          `${td.qualifiedName} 自动合成 Encodable 失败：CodingKeys.case \`${ex.name}\` 无对应存储属性（需实现自定义 encode(to:) 或移除该 case）`,
          `${td.qualifiedName}.CodingKeys.${ex.name}`);
      }
    }
  }
}

// ---------- 表达式类型推断（供 G4 / G5 精确作用域解析，彻底消除全局汇总） ----------

const STDLIB_OPTIONAL_MEMBERS = new Set([
  'first', 'last', 'min', 'max', 'firstIndex', 'lastIndex', 'range', 'index',
  'errorDescription', 'failureReason', 'recoverySuggestion', 'helpAnchor',
  'scheme', 'host', 'port', 'user', 'password', 'fragment', 'query', 'queryItems', 'url',
  'infoDictionary', 'localizedInfoDictionary', 'string', 'data', 'object', 'value',
  'addingPercentEncoding', 'unicodeScalars'
]);

const STDLIB_OPTIONAL_CALLS = new Set([
  'decodeIfPresent', 'data', 'string', 'url', 'date', 'object', 'firstIndex', 'lastIndex', 'addingPercentEncoding'
]);

function stripOuterParens(tokens) {
  let s = 0, e = tokens.length;
  while (e - s >= 2 && tokens[s].value === '(' && tokens[e - 1].value === ')') {
    let depth = 0;
    let matchesWhole = true;
    for (let i = s; i < e - 1; i++) {
      if (tokens[i].value === '(') depth++;
      else if (tokens[i].value === ')') { depth--; if (depth === 0) { matchesWhole = false; break; } }
    }
    if (matchesWhole) { s++; e--; }
    else break;
  }
  return tokens.slice(s, e);
}

function findTopLevelToken(tokens, pred) {
  let dp = 0, db = 0, dc = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (dp === 0 && db === 0 && dc === 0 && pred(t, i)) return i;
    if (t.value === '(') dp++;
    else if (t.value === ')') dp = Math.max(0, dp - 1);
    else if (t.value === '[') db++;
    else if (t.value === ']') db = Math.max(0, db - 1);
    else if (t.value === '{') dc++;
    else if (t.value === '}') dc = Math.max(0, dc - 1);
  }
  return -1;
}

function findLastTopLevelToken(tokens, pred) {
  let dp = 0, db = 0, dc = 0;
  let found = -1;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (dp === 0 && db === 0 && dc === 0 && pred(t, i)) found = i;
    if (t.value === '(') dp++;
    else if (t.value === ')') dp = Math.max(0, dp - 1);
    else if (t.value === '[') db++;
    else if (t.value === ']') db = Math.max(0, db - 1);
    else if (t.value === '{') dc++;
    else if (t.value === '}') dc = Math.max(0, dc - 1);
  }
  return found;
}

function inferExprType(rawTokens, scope, env) {
  const tokens = stripOuterParens(rawTokens || []);
  if (!tokens.length) return { type: null, certainty: 'UNKNOWN' };

  // `try? expr` 恒为 Optional
  if (tokens[0].value === 'try' && tokens[1] && tokens[1].value === '?') {
    const inner = inferExprType(tokens.slice(2), scope, env);
    const wrapped = inner.type ? { kind: 'optional', inner: inner.type } : { kind: 'optional', inner: { kind: 'named', name: 'Any', fullName: 'Any', path: ['Any'], args: [] } };
    return { type: wrapped, certainty: 'KNOWN', viaTryOptional: true };
  }
  if (tokens[0].value === 'try' || tokens[0].value === 'await') {
    let skip = 1;
    if (tokens[0].value === 'try' && tokens[1] && tokens[1].value === '!') skip = 2;
    return inferExprType(tokens.slice(skip), scope, env);
  }

  // `expr ?? rhs`（顶层 nil-coalescing）
  const coalIdx = findTopLevelToken(tokens, t => t.value === '??');
  if (coalIdx > 0) {
    const lhs = inferExprType(tokens.slice(0, coalIdx), scope, env);
    const rhsTokens = stripOuterParens(tokens.slice(coalIdx + 1));
    if (rhsTokens.length === 1 && rhsTokens[0].value === 'nil') {
      // `expr ?? nil` 展开一层 Optional（例如 `String?? -> String?`）
      const unwrapped = lhs.type ? unwrapOptionalOnce(lhs.type, scope, env) : null;
      return {
        type: unwrapped,
        certainty: lhs.certainty,
        coalescesToNil: true,
        isSubscript: lhs.isSubscript,
        subscriptBaseType: lhs.subscriptBaseType
      };
    }
    const rhs = inferExprType(rhsTokens, scope, env);
    return { type: rhs.type || lhs.type, certainty: rhs.certainty };
  }

  // `expr as? Target` / `expr as! Target` / `expr as Target`
  const asIdx = findLastTopLevelToken(tokens, t => t.value === 'as' && !t.escaped);
  if (asIdx > 0) {
    let tStart = asIdx + 1;
    let isOptCast = false;
    if (tokens[tStart] && tokens[tStart].value === '?') { isOptCast = true; tStart++; }
    else if (tokens[tStart] && tokens[tStart].value === '!') { tStart++; }
    const ts = new Stream(tokens, tStart, tokens.length);
    const targetType = parseTypeNode(ts);
    if (isOptCast) {
      return {
        type: { kind: 'optional', inner: targetType || { kind: 'named', name: 'Any', fullName: 'Any', path: ['Any'], args: [] } },
        certainty: 'KNOWN',
        viaAsOptional: true
      };
    }
    return { type: targetType, certainty: targetType ? 'KNOWN' : 'UNKNOWN' };
  }

  // 顶层二元比较/逻辑运算（返回 Bool）
  const binIdx = findTopLevelToken(tokens, t => ['==', '!=', '<=', '>=', '&&', '||'].includes(t.value));
  if (binIdx > 0) {
    return { type: { kind: 'named', name: 'Bool', fullName: 'Bool', path: ['Bool'], args: [] }, certainty: 'KNOWN' };
  }

  // 解析后缀链：root ( `.member` | `?.member` | `[index]` | `(args)` | `!` )*
  return evalPostfixChain(tokens, scope, env);
}

function evalPostfixChain(tokens, scope, env) {
  let i = 0;
  let curType = null;
  let certainty = 'UNKNOWN';
  let sawOptionalChain = false;
  let lastSubscript = null;
  let lastMemberName = null;

  // 解析根节点
  const first = tokens[0];
  if (!first) return { type: null, certainty: 'UNKNOWN' };

  if (first.kind === 'string') {
    curType = { kind: 'named', name: 'String', fullName: 'String', path: ['String'], args: [] };
    certainty = 'KNOWN';
    i = 1;
  } else if (first.kind === 'number') {
    curType = { kind: 'named', name: first.value.includes('.') ? 'Double' : 'Int', fullName: first.value.includes('.') ? 'Double' : 'Int', path: [], args: [] };
    certainty = 'KNOWN';
    i = 1;
  } else if (first.value === 'true' || first.value === 'false') {
    curType = { kind: 'named', name: 'Bool', fullName: 'Bool', path: ['Bool'], args: [] };
    certainty = 'KNOWN';
    i = 1;
  } else if (first.value === 'self') {
    const boundSelf = scope.lookupVar('self');
    if (boundSelf) {
      curType = boundSelf.type;
      certainty = boundSelf.certainty;
    } else if (scope.currentType) {
      curType = { kind: 'named', name: scope.currentType.name, fullName: scope.currentType.qualifiedName, path: [scope.currentType.name], args: [] };
      certainty = 'KNOWN';
    }
    i = 1;
  } else if (first.value === 'Self') {
    if (scope.currentType) {
      curType = { kind: 'named', name: scope.currentType.name, fullName: scope.currentType.qualifiedName, path: [scope.currentType.name], args: [], isMetatype: true };
      certainty = 'KNOWN';
    }
    i = 1;
  } else if (first.kind === 'ident') {
    const name = first.value;
    i = 1;
    // 支持泛型类型静态访问，如 `Activity<FarmLiveActivityAttributes>.activities`
    if (tokens[i] && tokens[i].value === '<') {
      const saveI = i;
      let dg = 0;
      let closed = false;
      while (i < tokens.length) {
        if (tokens[i].value === '<') dg++;
        else if (tokens[i].value === '>') { dg--; if (dg === 0) { i++; closed = true; break; } }
        i++;
      }
      if (!closed || !tokens[i] || tokens[i].value !== '.') i = saveI;
    }
    // 1) 查词法作用域局部变量 / 参数
    const foundVar = scope.lookupVar(name);
    if (foundVar) {
      curType = foundVar.type;
      certainty = foundVar.certainty;
    } else if (scope.currentType) {
      // 2) 查当前类型属性 / 方法
      const member = findMemberOnType(scope.currentType, name);
      if (member) {
        if (member.kind === 'prop') {
          curType = member.prop.typeNode;
          certainty = curType ? 'KNOWN' : 'UNKNOWN';
        } else if (member.kind === 'method') {
          curType = member.method.returnType;
          certainty = curType ? 'KNOWN' : 'UNKNOWN';
        }
      }
    }
    // 3) 查文件/全局函数与变量或类型构造器
    if (!curType && certainty === 'UNKNOWN') {
      if (env.globalVars.has(name)) {
        const g = env.globalVars.get(name);
        curType = g.typeNode;
        certainty = curType ? 'KNOWN' : 'UNKNOWN';
      } else if (env.globalFunctions.has(name)) {
        const fn = env.globalFunctions.get(name);
        curType = fn.returnType;
        certainty = curType ? 'KNOWN' : 'UNKNOWN';
      } else if (tokens[1] && tokens[1].value === '(') {
        // 构造器调用，如 `URL(string: ...)` / `UIImage(data: ...)` / `Int(...)`
        if (['URL', 'UIImage', 'Int', 'Double', 'URLComponents', 'String'].includes(name)) {
          const isFailableCtor = ['URL', 'UIImage', 'Int', 'Double', 'URLComponents'].includes(name) ||
            (name === 'String' && tokens.slice(1).some(t => t.value === 'data' || t.value === 'encoding'));
          const base = { kind: 'named', name, fullName: name, path: [name], args: [] };
          curType = isFailableCtor ? { kind: 'optional', inner: base } : base;
          certainty = 'KNOWN';
        } else {
          const td = lookupTypeDecl({ kind: 'named', name, fullName: name, path: [name], args: [] }, scope, env);
          if (td) {
            const hasFailable = td.inits.some(ini => ini.failable === '?');
            const base = { kind: 'named', name: td.name, fullName: td.qualifiedName, path: [td.name], args: [] };
            curType = hasFailable ? { kind: 'optional', inner: base } : base;
            certainty = 'KNOWN';
          }
        }
      } else {
        // 可能是类型名静态访问，如 `ConfigStore.loadConfig()` / `Bundle.main` / `UserDefaults.standard`
        const td = lookupTypeDecl({ kind: 'named', name, fullName: name, path: [name], args: [] }, scope, env);
        if (td) {
          curType = { kind: 'named', name: td.name, fullName: td.qualifiedName, path: [td.name], args: [], isMetatype: true };
          certainty = 'KNOWN';
        } else if (BUILTIN_NON_OPTIONAL_TYPES.has(name)) {
          curType = { kind: 'named', name, fullName: name, path: [name], args: [], isMetatype: true };
          certainty = 'KNOWN';
        }
      }
    }
  } else {
    return { type: null, certainty: 'UNKNOWN' };
  }

  // 遍历后缀操作
  while (i < tokens.length) {
    const t = tokens[i];

    // 可选链 `?.` 或普通成员 `.`
    if (t.value === '?.' || t.value === '.') {
      const isOptStep = t.value === '?.';
      if (isOptStep) sawOptionalChain = true;
      i++;
      if (i >= tokens.length || tokens[i].kind !== 'ident') break;
      const memberName = tokens[i].value;
      lastMemberName = memberName;
      i++;

      // 如果后面跟 `(...)`，是方法调用
      let callArgsTokens = null;
      if (i < tokens.length && tokens[i].value === '(') {
        const callStart = i;
        let dp = 0;
        while (i < tokens.length) {
          if (tokens[i].value === '(') dp++;
          else if (tokens[i].value === ')') { dp--; if (dp === 0) { i++; break; } }
          i++;
        }
        callArgsTokens = tokens.slice(callStart + 1, i - 1);
      }
      // 跳过尾随闭包 `{ ... }`
      if (i < tokens.length && tokens[i].value === '{') {
        let dc = 0;
        while (i < tokens.length) {
          if (tokens[i].value === '{') dc++;
          else if (tokens[i].value === '}') { dc--; if (dc === 0) { i++; break; } }
          i++;
        }
      }

      lastSubscript = null;
      const stepBase = isOptStep && curType ? unwrapOptionalOnce(curType, scope, env) : curType;
      const resolvedBase = stepBase ? resolveTypeNode(stepBase, scope, env) : null;

      // 特殊处理 `decodeIfPresent(T.self, ...)` / `decode(T.self, ...)`
      if ((memberName === 'decodeIfPresent' || memberName === 'decode') && callArgsTokens) {
        const decodedType = extractDotSelfType(callArgsTokens);
        if (decodedType) {
          curType = memberName === 'decodeIfPresent' ? { kind: 'optional', inner: decodedType } : decodedType;
          certainty = 'KNOWN';
          continue;
        }
      }

      if (resolvedBase && resolvedBase.kind === 'array') {
        if (memberName === 'first' || memberName === 'last') {
          curType = { kind: 'optional', inner: resolvedBase.element };
          certainty = 'KNOWN';
          continue;
        }
        if (memberName === 'firstIndex' || memberName === 'lastIndex') {
          curType = { kind: 'optional', inner: { kind: 'named', name: 'Int', fullName: 'Int', path: ['Int'], args: [] } };
          certainty = 'KNOWN';
          continue;
        }
        if (memberName === 'count') {
          curType = { kind: 'named', name: 'Int', fullName: 'Int', path: ['Int'], args: [] };
          certainty = 'KNOWN';
          continue;
        }
        if (memberName === 'isEmpty') {
          curType = { kind: 'named', name: 'Bool', fullName: 'Bool', path: ['Bool'], args: [] };
          certainty = 'KNOWN';
          continue;
        }
      }

      if (resolvedBase && resolvedBase.kind === 'dict') {
        if (memberName === 'keys') {
          curType = { kind: 'array', element: resolvedBase.key };
          certainty = 'KNOWN';
          continue;
        }
        if (memberName === 'values') {
          curType = { kind: 'array', element: resolvedBase.value };
          certainty = 'KNOWN';
          continue;
        }
      }

      // Optional.map(...) 总是返回 Optional
      if (resolvedBase && resolvedBase.kind === 'optional' && (memberName === 'map' || memberName === 'flatMap')) {
        curType = { kind: 'optional', inner: { kind: 'named', name: 'Any', fullName: 'Any', path: ['Any'], args: [] } };
        certainty = 'KNOWN';
        continue;
      }

      const targetDecl = resolvedBase ? lookupTypeDecl(resolvedBase, scope, env) : null;
      if (targetDecl) {
        const mem = findMemberOnType(targetDecl, memberName);
        if (mem) {
          if (mem.kind === 'prop') {
            curType = mem.prop.typeNode;
            certainty = curType ? 'KNOWN' : 'UNKNOWN';
          } else if (mem.kind === 'method') {
            curType = mem.method.returnType;
            certainty = curType ? 'KNOWN' : 'UNKNOWN';
          }
          continue;
        }
      }

      // 已知 Foundation/SwiftUI 成员白名单（不误报外部 SDK 合法可选属性）
      if (resolvedBase && resolvedBase.kind === 'named' && BUILTIN_NON_OPTIONAL_TYPES.has(resolvedBase.name)) {
        if (STDLIB_OPTIONAL_MEMBERS.has(memberName) || (callArgsTokens && STDLIB_OPTIONAL_CALLS.has(memberName))) {
          curType = { kind: 'optional', inner: { kind: 'named', name: 'Any', fullName: 'Any', path: ['Any'], args: [] } };
          certainty = 'KNOWN';
          continue;
        }
        if (memberName === 'main' && resolvedBase.name === 'Bundle') {
          curType = { kind: 'named', name: 'Bundle', fullName: 'Bundle', path: ['Bundle'], args: [] };
          certainty = 'KNOWN';
          continue;
        }
        if (memberName === 'standard' && resolvedBase.name === 'UserDefaults') {
          curType = { kind: 'named', name: 'UserDefaults', fullName: 'UserDefaults', path: ['UserDefaults'], args: [] };
          certainty = 'KNOWN';
          continue;
        }
        if (memberName === 'activities' && resolvedBase.name === 'Activity') {
          curType = { kind: 'array', element: { kind: 'named', name: 'Activity', fullName: 'Activity', path: ['Activity'], args: [] } };
          certainty = 'KNOWN';
          continue;
        }
      }

      // 无法解析的成员类型 → UNKNOWN
      curType = null;
      certainty = 'UNKNOWN';
      continue;
    }

    // 下标 `base[idx]`
    if (t.value === '[') {
      let db = 0;
      while (i < tokens.length) {
        if (tokens[i].value === '[') db++;
        else if (tokens[i].value === ']') { db--; if (db === 0) { i++; break; } }
        i++;
      }
      const resolvedBase = curType ? resolveTypeNode(curType, scope, env) : null;
      lastSubscript = { baseType: resolvedBase, baseCertainty: certainty };
      if (resolvedBase && resolvedBase.kind === 'dict') {
        curType = { kind: 'optional', inner: resolvedBase.value };
        certainty = 'KNOWN';
      } else if (resolvedBase && resolvedBase.kind === 'array') {
        curType = resolvedBase.element;
        certainty = curType ? 'KNOWN' : 'UNKNOWN';
      } else {
        curType = null;
        certainty = 'UNKNOWN';
      }
      continue;
    }

    // 函数调用 `foo(...)`
    if (t.value === '(') {
      let dp = 0;
      while (i < tokens.length) {
        if (tokens[i].value === '(') dp++;
        else if (tokens[i].value === ')') { dp--; if (dp === 0) { i++; break; } }
        i++;
      }
      if (i < tokens.length && tokens[i].value === '{') {
        let dc = 0;
        while (i < tokens.length) {
          if (tokens[i].value === '{') dc++;
          else if (tokens[i].value === '}') { dc--; if (dc === 0) { i++; break; } }
          i++;
        }
      }
      continue;
    }

    // 强制解包 `!`
    if (t.value === '!') {
      i++;
      if (curType) curType = unwrapOptionalOnce(curType, scope, env);
      continue;
    }

    // 其余未建模运算符
    curType = null;
    certainty = 'UNKNOWN';
    break;
  }

  // 若经过了可选链 `?.`，则整个表达式结果在 Swift 中恒为 Optional（即使末尾外部方法返回类型未知）
  if (sawOptionalChain) {
    if (curType) {
      const opt = classifyTypeOptionality(curType, scope, env);
      if (opt !== 'OPTIONAL') {
        curType = { kind: 'optional', inner: curType };
      }
    } else {
      curType = { kind: 'optional', inner: { kind: 'named', name: 'Any', fullName: 'Any', path: ['Any'], args: [] } };
      certainty = 'KNOWN';
    }
  }

  return {
    type: curType,
    certainty,
    sawOptionalChain,
    isSubscript: lastSubscript !== null,
    subscriptBaseType: lastSubscript ? lastSubscript.baseType : null,
    subscriptBaseCertainty: lastSubscript ? lastSubscript.baseCertainty : null,
    lastMemberName
  };
}

function extractDotSelfType(argTokens) {
  const dotSelf = argTokens.findIndex((t, idx) => t.value === '.' && argTokens[idx + 1] && argTokens[idx + 1].value === 'self');
  if (dotSelf <= 0) return null;
  const st = new Stream(argTokens, 0, dotSelf);
  return parseTypeNode(st);
}

function findMemberOnType(td, name) {
  for (const p of td.properties) {
    if (p.name === name) return { kind: 'prop', prop: p };
  }
  for (const m of td.methods) {
    if (m.name === name) return { kind: 'method', method: m };
  }
  return null;
}

// ---------- G4 & G5: 作用域遍历与条件绑定检查 ----------

function auditStatementsG4G5(stmts, scope, env, rel, recordError, recordUnknown, bumpChecked) {
  const blockScope = new LexicalScope(scope);

  for (const s of stmts) {
    if (s.kind === 'typealias') {
      blockScope.typealiases.set(s.decl.name, s.decl.target);
      continue;
    }

    if (s.kind === 'decl') {
      for (const b of s.bindings) {
        if (b.typeNode) {
          blockScope.defineVar(b.name, b.typeNode, 'KNOWN');
        } else if (b.initExprTokens && b.initExprTokens.length > 0) {
          const inf = inferExprType(b.initExprTokens, blockScope, env);
          blockScope.defineVar(b.name, inf.type, inf.certainty);
        } else {
          blockScope.defineVar(b.name, null, 'UNKNOWN');
        }
      }
      continue;
    }

    if (s.kind === 'nestedFunc') {
      if (s.decl.body) auditCallableG4G5(s.decl, blockScope, env, rel, recordError, recordUnknown, bumpChecked);
      continue;
    }

    if (s.kind === 'nestedType') {
      auditTypeBodyG4G5(s.decl, env, recordError, recordUnknown, bumpChecked);
      continue;
    }

    if (s.kind === 'if') {
      const condScope = new LexicalScope(blockScope);
      for (const c of s.conditions) {
        checkConditionG4G5(c, condScope, env, rel, recordError, recordUnknown, bumpChecked);
      }
      auditStatementsG4G5(s.thenBlock, condScope, env, rel, recordError, recordUnknown, bumpChecked);
      if (s.elseBranch) {
        if (s.elseBranch.kind === 'if') {
          auditStatementsG4G5([s.elseBranch], blockScope, env, rel, recordError, recordUnknown, bumpChecked);
        } else if (s.elseBranch.kind === 'block') {
          auditStatementsG4G5(s.elseBranch.stmts, blockScope, env, rel, recordError, recordUnknown, bumpChecked);
        }
      }
      continue;
    }

    if (s.kind === 'guard') {
      for (const c of s.conditions) {
        // guard 条件绑定变量注入当前 blockScope，对后续语句生效
        checkConditionG4G5(c, blockScope, env, rel, recordError, recordUnknown, bumpChecked);
      }
      auditStatementsG4G5(s.elseBlock, blockScope, env, rel, recordError, recordUnknown, bumpChecked);
      continue;
    }

    if (s.kind === 'while') {
      const condScope = new LexicalScope(blockScope);
      for (const c of s.conditions) {
        checkConditionG4G5(c, condScope, env, rel, recordError, recordUnknown, bumpChecked);
      }
      auditStatementsG4G5(s.body, condScope, env, rel, recordError, recordUnknown, bumpChecked);
      continue;
    }

    if (s.kind === 'for') {
      const loopScope = new LexicalScope(blockScope);
      const iterInf = inferExprType(s.iterTokens, blockScope, env);
      const iterType = iterInf.type ? resolveTypeNode(iterInf.type, blockScope, env) : null;
      if (s.patternTokens.length === 1 && s.patternTokens[0].kind === 'ident') {
        const patName = s.patternTokens[0].value;
        if (iterType && iterType.kind === 'array') {
          loopScope.defineVar(patName, iterType.element, 'KNOWN');
        } else if (iterType && iterType.kind === 'named' && iterType.name === 'Set' && iterType.args && iterType.args[0]) {
          loopScope.defineVar(patName, iterType.args[0], 'KNOWN');
        } else {
          loopScope.defineVar(patName, null, 'UNKNOWN');
        }
      }
      auditStatementsG4G5(s.body, loopScope, env, rel, recordError, recordUnknown, bumpChecked);
      continue;
    }

    if (s.kind === 'repeat') {
      auditStatementsG4G5(s.body, blockScope, env, rel, recordError, recordUnknown, bumpChecked);
      continue;
    }

    if (s.kind === 'switch') {
      for (const c of s.cases) {
        auditStatementsG4G5(c.body, blockScope, env, rel, recordError, recordUnknown, bumpChecked);
      }
      continue;
    }

    if (s.kind === 'do') {
      auditStatementsG4G5(s.body, blockScope, env, rel, recordError, recordUnknown, bumpChecked);
      for (const c of s.catches) {
        auditStatementsG4G5(c.body, blockScope, env, rel, recordError, recordUnknown, bumpChecked);
      }
      continue;
    }

    if (s.kind === 'defer') {
      auditStatementsG4G5(s.body, blockScope, env, rel, recordError, recordUnknown, bumpChecked);
      continue;
    }

    // 扫描表达式内部尾随闭包（例如 `Task { if let ... }` / `ForEach(...) { a in ... }`）
    if (s.kind === 'expr' && s.tokens) {
      auditClosuresInExpr(s.tokens, blockScope, env, rel, recordError, recordUnknown, bumpChecked);
    }
  }
}

function auditClosuresInExpr(tokens, scope, env, rel, recordError, recordUnknown, bumpChecked) {
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].value !== '{') continue;
    let dc = 0;
    let end = i;
    for (let j = i; j < tokens.length; j++) {
      if (tokens[j].value === '{') dc++;
      else if (tokens[j].value === '}') { dc--; if (dc === 0) { end = j; break; } }
    }
    const innerStart = i + 1;
    const innerEnd = end;
    const closureScope = new LexicalScope(scope);
    let bodyStart = innerStart;
    // 检查闭包参数签名 `[weak self] x, y in` 或 `(a: Agent) in`
    const inIdx = findClosureInKeyword(tokens, innerStart, innerEnd);
    if (inIdx >= 0) {
      bindClosureParams(tokens, innerStart, inIdx, closureScope, tokens.slice(0, i), scope, env);
      bodyStart = inIdx + 1;
    }
    const bodyStmts = parseBlockStatements(tokens, bodyStart, innerEnd);
    auditStatementsG4G5(bodyStmts, closureScope, env, rel, recordError, recordUnknown, bumpChecked);
    i = end;
  }
}

function findClosureInKeyword(tokens, start, end) {
  let dp = 0, db = 0, dc = 0;
  for (let i = start; i < end; i++) {
    const t = tokens[i];
    if (dp === 0 && db === 0 && dc === 0) {
      if (t.value === 'in' && !t.escaped) return i;
      if (t.newlineBefore && i > start) return -1;
    }
    if (t.value === '(') dp++;
    else if (t.value === ')') dp = Math.max(0, dp - 1);
    else if (t.value === '[') db++;
    else if (t.value === ']') db = Math.max(0, db - 1);
    else if (t.value === '{') dc++;
    else if (t.value === '}') dc = Math.max(0, dc - 1);
  }
  return -1;
}

function bindClosureParams(tokens, start, inIdx, closureScope, prefixTokens, outerScope, env) {
  let p = start;
  // 解析捕获列表 `[weak self, unowned foo, weak bar = expr]`
  if (p < inIdx && tokens[p].value === '[') {
    let db = 0;
    const capStart = p + 1;
    let capEnd = p + 1;
    while (p < inIdx) {
      if (tokens[p].value === '[') db++;
      else if (tokens[p].value === ']') { db--; if (db === 0) { capEnd = p; p++; break; } }
      p++;
    }
    const cst = new Stream(tokens, capStart, capEnd);
    while (!cst.eof()) {
      let isWeak = false;
      if (cst.match('weak')) isWeak = true;
      else if (cst.match('unowned')) {
        if (cst.is('(')) cst.readBalanced('(', ')');
      }
      if (cst.isKind('ident')) {
        const capName = cst.next().value;
        let baseType = null;
        if (cst.match('=')) {
          const [es, ee] = scanUntilTopLevel(cst, tok => tok.value === ',');
          const inf = inferExprType(tokens.slice(es, ee), outerScope, env);
          baseType = inf.type;
        } else if (capName === 'self') {
          const outerSelf = outerScope.lookupVar('self');
          if (outerSelf && outerSelf.type) baseType = outerSelf.type;
          else if (outerScope.currentType) {
            baseType = { kind: 'named', name: outerScope.currentType.name, fullName: outerScope.currentType.qualifiedName, path: [outerScope.currentType.name], args: [] };
          }
        } else {
          const outerVar = outerScope.lookupVar(capName);
          if (outerVar) baseType = outerVar.type;
        }
        if (isWeak) {
          const inner = baseType || { kind: 'named', name: 'AnyObject', fullName: 'AnyObject', path: ['AnyObject'], args: [] };
          const alreadyOpt = baseType && classifyTypeOptionality(baseType, outerScope, env) === 'OPTIONAL';
          closureScope.defineVar(capName, alreadyOpt ? baseType : { kind: 'optional', inner }, 'KNOWN');
        } else if (baseType) {
          closureScope.defineVar(capName, baseType, 'KNOWN');
        }
      } else {
        cst.next();
      }
      cst.match(',');
    }
  }
  const paramSlice = stripOuterParens(tokens.slice(p, inIdx));
  // 尝试从 `ForEach(arr)` 推断单参数闭包元素类型
  let inferredElem = null;
  if (prefixTokens.length >= 4) {
    const lastOpen = findLastTopLevelToken(prefixTokens, t => t.value === '(');
    if (lastOpen > 0 && prefixTokens[lastOpen - 1] && prefixTokens[lastOpen - 1].value === 'ForEach') {
      const argSlice = prefixTokens.slice(lastOpen + 1, prefixTokens.length - 1);
      const comma = findTopLevelToken(argSlice, t => t.value === ',');
      const arrTokens = comma >= 0 ? argSlice.slice(0, comma) : argSlice;
      const arrInf = inferExprType(arrTokens, outerScope, env);
      const arrRes = arrInf.type ? resolveTypeNode(arrInf.type, outerScope, env) : null;
      if (arrRes && arrRes.kind === 'array') inferredElem = arrRes.element;
    }
  }

  // 解析参数名（支持 `a` 或 `a: Type` 或 `idx, item`）
  const st = new Stream(paramSlice, 0, paramSlice.length);
  const names = [];
  while (!st.eof()) {
    if (st.isKind('ident')) {
      const nm = st.next().value;
      let tn = null;
      if (st.match(':')) tn = parseTypeNode(st);
      names.push({ nm, tn });
    } else {
      st.next();
    }
    st.match(',');
  }
  for (let idx = 0; idx < names.length; idx++) {
    const { nm, tn } = names[idx];
    if (nm === '_') continue;
    if (tn) closureScope.defineVar(nm, tn, 'KNOWN');
    else if (names.length === 1 && inferredElem) closureScope.defineVar(nm, inferredElem, 'KNOWN');
    else closureScope.defineVar(nm, null, 'UNKNOWN');
  }
}

function checkConditionG4G5(cond, scope, env, rel, recordError, recordUnknown, bumpChecked) {
  if (cond.kind !== 'optBind') return;

  const expr = cond.exprTokens || [];
  const inf = inferExprType(expr, scope, env);
  const exprText = expr.map(t => t.value).join(' ');

  // 1) G4: 字典下标双层 Optional 检查（仅针对当前绑定表达式本身，不受同行其他子句 `?? nil` 影响）
  if (inf.isSubscript) {
    bumpChecked('G4');
    const baseType = inf.subscriptBaseType;
    if (baseType && baseType.kind === 'dict') {
      const valOpt = classifyTypeOptionality(baseType.value, scope, env);
      if (valOpt === 'OPTIONAL' && !inf.coalescesToNil) {
        recordError('G4', rel, cond.line,
          `字典下标绑定 \`${cond.kw} ${cond.name} = ${exprText}\` 的字典值类型为 Optional（${typeToString(baseType)}），产生双层 Optional（请在该表达式使用 \`?? nil\` 解包）`,
          cond.name);
      } else if (valOpt === 'UNKNOWN' && !inf.coalescesToNil) {
        recordUnknown('G4', rel, cond.line,
          `字典下标绑定 \`${cond.kw} ${cond.name} = ${exprText}\` 的值类型 \`${typeToString(baseType.value)}\` 无法静态判定是否为 Optional`,
          cond.name);
      }
    } else if (baseType && baseType.kind === 'array') {
      const elemOpt = classifyTypeOptionality(baseType.element, scope, env);
      if (elemOpt === 'NON_OPTIONAL' && !inf.coalescesToNil) {
        bumpChecked('G5');
        recordError('G5', rel, cond.line,
          `条件绑定 \`${cond.kw} ${cond.name} = ${exprText}\` 对非 Optional 数组元素 \`${typeToString(baseType.element)}\` 做可选绑定`,
          cond.name);
      } else if (elemOpt === 'UNKNOWN' && !inf.coalescesToNil) {
        recordUnknown('G4', rel, cond.line,
          `数组下标绑定 \`${cond.kw} ${cond.name} = ${exprText}\` 的元素类型无法静态确定`,
          cond.name);
      }
    } else if (!inf.coalescesToNil) {
      // 外部未知容器类型（如 ExternalDict）或未解析下标基底：不得静默判为 PASS
      recordUnknown('G4', rel, cond.line,
        `下标绑定 \`${cond.kw} ${cond.name} = ${exprText}\` 的容器类型（${baseType ? typeToString(baseType) : '未知'}）无法静态排除双层 Optional 风险`,
        cond.name);
    }
  } else {
    // 2) G5: 对非 Optional 表达式（特别是成员访问）做 if let / guard let 绑定
    bumpChecked('G5');
    if (inf.viaTryOptional || inf.viaAsOptional || inf.sawOptionalChain) {
      // 明确合法的 Optional 表达式
    } else if (inf.certainty === 'KNOWN' && inf.type) {
      const opt = classifyTypeOptionality(inf.type, scope, env);
      if (opt === 'NON_OPTIONAL') {
        recordError('G5', rel, cond.line,
          `条件绑定 \`${cond.kw} ${cond.name} = ${exprText}\` 绑定了非 Optional 类型 \`${typeToString(inf.type)}\``,
          inf.lastMemberName || cond.name);
      } else if (opt === 'UNKNOWN') {
        recordUnknown('G5', rel, cond.line,
          `条件绑定 \`${cond.kw} ${cond.name} = ${exprText}\` 的类型 \`${typeToString(inf.type)}\` 无法静态确认是否为 Optional`,
          inf.lastMemberName || cond.name);
      }
    } else {
      recordUnknown('G5', rel, cond.line,
        `条件绑定 \`${cond.kw} ${cond.name} = ${exprText}\` 的表达式类型无法在当前词法作用域静态解析，需由 Swift 编译器确认`,
        inf.lastMemberName || cond.name);
    }
  }

  // 把解包后的新变量绑定注入作用域（后续条件及 then/guard-after 块均可基于精确类型继续审计）
  if (cond.typeNode) {
    scope.defineVar(cond.name, cond.typeNode, 'KNOWN');
  } else if (inf.certainty === 'KNOWN' && inf.type) {
    const unwrapped = unwrapOptionalOnce(inf.type, scope, env);
    scope.defineVar(cond.name, unwrapped, unwrapped ? 'KNOWN' : 'UNKNOWN');
  } else {
    scope.defineVar(cond.name, null, 'UNKNOWN');
  }
}

function auditCallableG4G5(callable, parentScope, env, rel, recordError, recordUnknown, bumpChecked) {
  if (!callable.body) return;
  const fnScope = new LexicalScope(parentScope);
  for (const p of callable.params || []) {
    if (p.internalName && p.internalName !== '_') {
      fnScope.defineVar(p.internalName, p.typeNode, p.typeNode ? 'KNOWN' : 'UNKNOWN');
    }
  }
  auditStatementsG4G5(callable.body, fnScope, env, rel, recordError, recordUnknown, bumpChecked);
}

function auditTypeBodyG4G5(td, env, recordError, recordUnknown, bumpChecked) {
  const typeScope = new LexicalScope(null, td);
  for (const ini of td.inits) {
    auditCallableG4G5(ini, typeScope, env, td.rel, recordError, recordUnknown, bumpChecked);
  }
  for (const m of td.methods) {
    auditCallableG4G5(m, typeScope, env, td.rel, recordError, recordUnknown, bumpChecked);
  }
  for (const p of td.properties) {
    if (p.accessorStmts && p.accessorStmts.length > 0) {
      auditStatementsG4G5(p.accessorStmts, typeScope, env, td.rel, recordError, recordUnknown, bumpChecked);
    }
  }
  for (const nt of td.nestedTypes) {
    auditTypeBodyG4G5(nt, env, recordError, recordUnknown, bumpChecked);
  }
}

// ============================================================================
// 7. 统一入口：auditSwiftSources(fileEntries)
// ============================================================================

function auditSwiftSources(fileEntries) {
  const parsedFiles = (fileEntries || []).map(entry => parseSwiftFile(entry.rel, entry.src));
  const env = buildGlobalEnv(parsedFiles);

  const allTypes = [...env.typesByQual.values()];
  const rules = {
    G1: makeRuleBucket(),
    G2: makeRuleBucket(),
    G3: makeRuleBucket(),
    G4: makeRuleBucket(),
    G5: makeRuleBucket()
  };
  const findings = [];
  const errors = [];
  const unknowns = [];

  function bumpChecked(rule) {
    rules[rule].checked++;
  }

  function recordError(rule, file, line, message, symbol) {
    const formatted = `${file}:${line} [${rule}] ${message}`;
    rules[rule].errors.push(formatted);
    errors.push(formatted);
    findings.push({ rule, severity: 'ERROR', file, line, message, symbol: symbol || '' });
  }

  function recordUnknown(rule, file, line, message, symbol) {
    const formatted = `${file}:${line} [${rule}][UNKNOWN] ${message}`;
    rules[rule].unknowns.push(formatted);
    unknowns.push(formatted);
    findings.push({ rule, severity: 'UNKNOWN', file, line, message, symbol: symbol || '' });
  }

  // G1: 重复属性声明
  rules.G1.checked = allTypes.length;
  auditG1(allTypes, recordError);

  // G2: Initializer 必达赋值 CFG
  auditG2(allTypes, env, recordError, recordUnknown, bumpChecked);

  // G3: CodingKeys 协议遵循与合成方向
  auditG3(allTypes, env, recordError, recordUnknown, bumpChecked);

  // G4 & G5: 作用域与类型精确的条件绑定检查
  for (const pf of parsedFiles) {
    const fileScope = new LexicalScope(null, null);
    for (const [k, ta] of pf.typealiases.entries()) fileScope.typealiases.set(k, ta.target);
    for (const g of pf.globals) fileScope.defineVar(g.name, g.typeNode, g.typeNode ? 'KNOWN' : 'UNKNOWN');

    for (const td of pf.types) {
      auditTypeBodyG4G5(td, env, recordError, recordUnknown, bumpChecked);
    }
    for (const fn of pf.functions) {
      auditCallableG4G5(fn, fileScope, env, pf.rel, recordError, recordUnknown, bumpChecked);
    }
  }

  for (const k of Object.keys(rules)) finalizeRuleStatus(rules[k]);

  const status = errors.length > 0 ? 'ERROR' : (unknowns.length > 0 ? 'UNKNOWN' : 'PASS');

  return {
    status,
    rules,
    findings,
    errors,
    unknowns,
    typesCount: allTypes.length,
    summary: {
      errorCount: errors.length,
      unknownCount: unknowns.length,
      checkedCount: Object.values(rules).reduce((acc, r) => acc + r.checked, 0)
    }
  };
}

module.exports = {
  tokenizeSwift,
  parseSwiftFile,
  auditSwiftSources
};
