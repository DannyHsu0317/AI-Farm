// AI Farm · iOS Swift 类型级审计防复发测试（覆盖 G1–G5 规则与真实 iOS 源码树）
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { auditSwiftSources } = require('../../ios/tools/check_swift');

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) {
    pass++;
    console.log('  [PASS] ' + name);
  } else {
    fail++;
    console.error('  [FAIL] ' + name, detail !== undefined ? JSON.stringify(detail) : '');
  }
}

function collectSwift(dir, base, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) collectSwift(p, base, out);
    else if (e.name.endsWith('.swift')) out.push({ rel: path.relative(base, p), src: fs.readFileSync(p, 'utf8') });
  }
  return out;
}

console.log('=== iOS Swift 类型级审计回归测试 ===');

// G1: 重复 stored property（复发自 Agent.statusDimensions）
{
  const r = auditSwiftSources([{
    rel: 'Dup.swift',
    src: 'struct Agent: Codable, Equatable {\n  let statusDimensions: String?\n  let memberId: String?\n  let statusDimensions: String?\n}\n'
  }]);
  ok('G1 检测重复 stored property', r.errors.some(e => e.includes('[G1]') && e.includes('statusDimensions')), r.errors);
}

// G2: 自定义 init 漏初始化 let 可选属性（复发自 TaskCounts.init 漏 cancelled）
{
  const r = auditSwiftSources([{
    rel: 'Init.swift',
    src: [
      'struct TaskCounts: Codable {',
      '  let total: Int',
      '  let cancelled: Int?',
      '  init(total: Int) {',
      '    self.total = total',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok('G2 检测自定义 init 漏初始化 let Optional', r.errors.some(e => e.includes('[G2]') && e.includes('cancelled')), r.errors);
}

// G2 负向：var 可选属性带行尾注释不应误报（例如 FarmStore.lastSnapshotAt）
{
  const r = auditSwiftSources([{
    rel: 'OptVar.swift',
    src: [
      'final class Store {',
      '  var lastSnapshotAt: Double? // ms',
      '  let ready: Bool',
      '  init() {',
      '    ready = true',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok('G2 不误报带行尾注释的可选 var', r.errors.length === 0, r.errors);
}

// G3: Codable CodingKeys 漏字段
{
  const r = auditSwiftSources([{
    rel: 'CK.swift',
    src: [
      'struct Item: Codable {',
      '  let id: String',
      '  let extra: String?',
      '  enum CodingKeys: String, CodingKey {',
      '    case id',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok('G3 检测 CodingKeys 遗漏属性', r.errors.some(e => e.includes('[G3]') && e.includes('extra')), r.errors);
}

// G4: [K: V?] 字典双层 Optional 未解包（复发自 APIClient / CloudConsoleClient）
{
  const r = auditSwiftSources([{
    rel: 'Dict.swift',
    src: [
      'struct Client {',
      '  func make(query: [String: String?]) {',
      '    for key in query.keys {',
      '      if let v = query[key], !v.isEmpty {',
      '        print(v)',
      '      }',
      '    }',
      '  }',
      '}'
    ].join('\n')
  }]);
  const rFixed = auditSwiftSources([{
    rel: 'DictFixed.swift',
    src: [
      'struct Client {',
      '  func make(query: [String: String?]) {',
      '    for key in query.keys {',
      '      if let v = query[key] ?? nil, !v.isEmpty {',
      '        print(v)',
      '      }',
      '    }',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok('G4 检测字典双层 Optional 且放行 `?? nil`', r.errors.some(e => e.includes('[G4]')) && rFixed.errors.length === 0, { bad: r.errors, fixed: rFixed.errors });
}

// G5: 对非 Optional 属性做 if let 绑定（复发自 FarmStore.swift:687 Overview.stale）
{
  const r = auditSwiftSources([{
    rel: 'Stale.swift',
    src: [
      'struct Overview {',
      '  let stale: Bool',
      '}',
      'struct Snap { let overview: Overview }',
      'func f(snap: Snap) {',
      '  if let s = snap.overview.stale, s {',
      '    print(s)',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok('G5 检测非 Optional Bool 的 if let 绑定', r.errors.some(e => e.includes('[G5]') && e.includes('stale')), r.errors);
}

// 真实工程树零错误
{
  const srcDir = path.resolve(__dirname, '..', '..', 'ios', 'AIFarmMonitor', 'AIFarmMonitor');
  const entries = collectSwift(srcDir, srcDir, []);
  const r = auditSwiftSources(entries);
  ok(`真实 iOS 源码树审计零错误（${entries.length} 文件 / ${r.typesCount} 类型）`, entries.length >= 15 && r.errors.length === 0, r.errors);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
assert.strictEqual(fail, 0, 'ios-swift-audit 存在失败项');
