#!/usr/bin/env node
/**
 * AI Farm Monitor · 关键初始化（G2）与 Codable（G3）等反例的真实 Swift 编译器验证器
 *
 * 用法：
 *   node ios/tools/verify-swiftc-fixtures.js                 # 有 swiftc 时运行真实 swiftc -typecheck，无 swiftc 时如实标为 NOT VERIFIED 并退出 0
 *   node ios/tools/verify-swiftc-fixtures.js --require-swiftc # macOS CI 强制模式：缺少 swiftc 或任一反例与预期不符则退出 1
 *
 * 作用：
 *   用真实 Apple Swift 编译器（swiftc -typecheck）验证核心初始化/Codable/Optional 反例的编译真值，
 *   并同步校验静态审计器（auditSwiftSources）与真实编译器预期一致。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { auditSwiftSources } = require('./swift-audit');

const REQUIRE_SWIFTC = process.argv.includes('--require-swiftc');

const FIXTURES = [
  // ---- G1 ----
  {
    id: 'G1-didSet-dup',
    rule: 'G1',
    expectCompileOk: false,
    expectAuditStatus: 'ERROR',
    code: [
      'struct Counter {',
      '  var count: Int = 0 { didSet { _ = count } }',
      '  var count: Int = 1',
      '}'
    ].join('\n')
  },
  // ---- G2 ----
  {
    id: 'G2-let-optional-uninit',
    rule: 'G2',
    expectCompileOk: false,
    expectAuditStatus: 'ERROR',
    code: [
      'struct TaskCounts {',
      '  let total: Int',
      '  let cancelled: Int?',
      '  init(total: Int) { self.total = total }',
      '}'
    ].join('\n')
  },
  {
    id: 'G2-required-init-uninit',
    rule: 'G2',
    expectCompileOk: false,
    expectAuditStatus: 'ERROR',
    code: [
      'class Service {',
      '  let endpoint: String',
      '  required init() {}',
      '}'
    ].join('\n')
  },
  {
    id: 'G2-convenience-init-ok',
    rule: 'G2',
    expectCompileOk: true,
    expectAuditStatus: 'PASS',
    code: [
      'class Client {',
      '  let host: String',
      '  init(host: String) { self.host = host }',
      '  convenience init() { self.init(host: "localhost") }',
      '}'
    ].join('\n')
  },
  {
    id: 'G2-convenience-init-missing-delegate',
    rule: 'G2',
    expectCompileOk: false,
    expectAuditStatus: 'ERROR',
    code: [
      'class ClientBad {',
      '  let host: String',
      '  init(host: String) { self.host = host }',
      '  convenience init() {}',
      '}'
    ].join('\n')
  },
  {
    id: 'G2-branch-missing-else',
    rule: 'G2',
    expectCompileOk: false,
    expectAuditStatus: 'ERROR',
    code: [
      'struct BranchBad {',
      '  let v: Int',
      '  init(flag: Bool) {',
      '    if flag { self.v = 1 }',
      '  }',
      '}'
    ].join('\n')
  },
  {
    id: 'G2-branch-complete-if-else',
    rule: 'G2',
    expectCompileOk: true,
    expectAuditStatus: 'PASS',
    code: [
      'struct BranchOk {',
      '  let v: Int',
      '  init(flag: Bool) {',
      '    if flag { self.v = 1 } else { self.v = 2 }',
      '  }',
      '}'
    ].join('\n')
  },
  {
    id: 'G2-var-optional-sugar-auto-nil',
    rule: 'G2',
    expectCompileOk: true,
    expectAuditStatus: 'PASS',
    code: [
      'struct AutoOptSugar {',
      '  var a: Int?',
      '  init() {}',
      '}'
    ].join('\n')
  },
  {
    id: 'G2-var-optional-generic-uninit',
    rule: 'G2',
    expectCompileOk: false,
    expectAuditStatus: 'ERROR',
    code: [
      'typealias OptInt = Int?',
      'struct AutoOptGeneric {',
      '  var a: Optional<Int>',
      '  var b: OptInt',
      '  init() {}',
      '}'
    ].join('\n')
  },
  {
    id: 'G2-didset-no-default-uninit',
    rule: 'G2',
    expectCompileOk: false,
    expectAuditStatus: 'ERROR',
    code: [
      'struct ObsReq {',
      '  var count: Int { didSet { _ = count } }',
      '  init() {}',
      '}'
    ].join('\n')
  },
  // ---- G3 ----
  {
    id: 'G3-multiline-codingkeys-ok',
    rule: 'G3',
    expectCompileOk: true,
    expectAuditStatus: 'PASS',
    code: [
      'struct Record: Codable {',
      '  let id: String',
      '  let name: String',
      '  enum CodingKeys: String, CodingKey {',
      '    case id,',
      '         name',
      '  }',
      '}'
    ].join('\n')
  },
  {
    id: 'G3-non-decoder-param-decodable-ok',
    rule: 'G3',
    expectCompileOk: true,
    expectAuditStatus: 'PASS',
    code: [
      'struct CustomDec: Decodable {',
      '  let id: String',
      '  let derived: String',
      '  enum CodingKeys: String, CodingKey { case id }',
      '  init(from input: any Decoder) throws {',
      '    let c = try input.container(keyedBy: CodingKeys.self)',
      '    id = try c.decode(String.self, forKey: .id)',
      '    derived = id',
      '  }',
      '}'
    ].join('\n')
  },
  {
    id: 'G3-codable-half-custom-encode-broken',
    rule: 'G3',
    expectCompileOk: false,
    expectAuditStatus: 'ERROR',
    code: [
      'struct HalfCustom: Codable {',
      '  let id: String',
      '  enum CodingKeys: String, CodingKey { case id, payload }',
      '  init(from d: Decoder) throws { id = "1" }',
      '}'
    ].join('\n')
  },
  {
    id: 'G3-encodable-only-skip-secret-ok',
    rule: 'G3',
    expectCompileOk: true,
    expectAuditStatus: 'PASS',
    code: [
      'struct PublicOut: Encodable {',
      '  let id: String',
      '  let secret: String',
      '  enum CodingKeys: String, CodingKey { case id }',
      '}'
    ].join('\n')
  },
  {
    id: 'G3-encodable-only-extra-key-fail',
    rule: 'G3',
    expectCompileOk: false,
    expectAuditStatus: 'ERROR',
    code: [
      'struct BadOut: Encodable {',
      '  let id: String',
      '  enum CodingKeys: String, CodingKey { case id, ghost }',
      '}'
    ].join('\n')
  },
  {
    id: 'G3-codable-encode-only-decodable-missing-fail',
    rule: 'G3',
    expectCompileOk: false,
    expectAuditStatus: 'ERROR',
    code: [
      'struct HalfEncOnly: Codable {',
      '  let id: String',
      '  let requiredField: Int',
      '  enum CodingKeys: String, CodingKey { case id }',
      '  func encode(to e: Encoder) throws {}',
      '}'
    ].join('\n')
  },
  // ---- G4 ----
  {
    id: 'G4-guard-double-optional-fail',
    rule: 'G4',
    expectCompileOk: false,
    expectAuditStatus: 'ERROR',
    code: [
      'func run(query: [String: String?], key: String) -> Bool {',
      '  guard let v = query[key] else { return false }',
      '  return !v.isEmpty',
      '}'
    ].join('\n')
  },
  {
    id: 'G4-guard-double-optional-coalesced-ok',
    rule: 'G4',
    expectCompileOk: true,
    expectAuditStatus: 'PASS',
    code: [
      'func run(query: [String: String?], key: String) -> Bool {',
      '  guard let v = query[key] ?? nil else { return false }',
      '  return !v.isEmpty',
      '}'
    ].join('\n')
  },
  // ---- G5 ----
  {
    id: 'G5-cross-type-stale-bool-fail',
    rule: 'G5',
    expectCompileOk: false,
    expectAuditStatus: 'ERROR',
    code: [
      'struct Overview { let stale: Bool }',
      'struct SystemHealth { let stale: Bool? }',
      'struct Snap { let overview: Overview }',
      'func bad(snap: Snap) {',
      '  if let s = snap.overview.stale, s { _ = s }',
      '}'
    ].join('\n')
  },
  {
    id: 'G5-cross-type-stale-optional-ok',
    rule: 'G5',
    expectCompileOk: true,
    expectAuditStatus: 'PASS',
    code: [
      'struct Overview { let stale: Bool }',
      'struct SystemHealth { let stale: Bool? }',
      'func good(sys: SystemHealth) {',
      '  if let s = sys.stale, s { _ = s }',
      '}'
    ].join('\n')
  }
];

function detectSwiftc() {
  const probe = spawnSync('swiftc', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return null;
  let sdkArgs = [];
  if (process.platform === 'darwin') {
    const sdk = spawnSync('xcrun', ['--show-sdk-path', '--sdk', 'iphoneos'], { encoding: 'utf8' });
    if (!sdk.error && sdk.status === 0 && sdk.stdout.trim()) {
      sdkArgs = ['-sdk', sdk.stdout.trim(), '-target', 'arm64-apple-ios16.0'];
    }
  }
  return { version: probe.stdout.trim().split('\n')[0], sdkArgs };
}

function main() {
  const swiftc = detectSwiftc();
  if (!swiftc) {
    console.log(`[NOT VERIFIED] 本机环境（${process.platform}）未安装 swiftc，跳过真实 Swift 编译器反例验证（需在 macOS CI 执行）`);
    if (REQUIRE_SWIFTC) {
      console.error('[ERROR] 指定了 --require-swiftc，但未找到 swiftc');
      process.exit(1);
    }
    process.exit(0);
  }

  console.log(`=== 真实 Swift 编译器反例验证（${swiftc.version}）===`);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aifarm-swiftc-'));
  let pass = 0;
  let fail = 0;

  try {
    const nullOut = process.platform === 'win32' ? 'NUL' : '/dev/null';
    for (const fx of FIXTURES) {
      const fp = path.join(tmpDir, `${fx.id}.swift`);
      fs.writeFileSync(fp, fx.code + '\n', 'utf8');
      // 使用 -emit-sil（含 Sema 类型检查 + SIL 必达初始化 DI 诊断；仅 -typecheck 不会运行 SIL 阶段的 Definite Initialization）
      const res = spawnSync('swiftc', ['-emit-sil', '-parse-as-library', '-o', nullOut, ...swiftc.sdkArgs, fp], { encoding: 'utf8' });
      const compileOk = res.status === 0;
      const audit = auditSwiftSources([{ rel: `${fx.id}.swift`, src: fx.code }]);
      const auditStatus = audit.rules[fx.rule].status;
      const ok = (compileOk === fx.expectCompileOk) && (auditStatus === fx.expectAuditStatus);
      if (ok) {
        pass++;
        console.log(`  [PASS] ${fx.id} (swiftc=${compileOk ? 'OK' : 'ERR'}, audit=${auditStatus})`);
      } else {
        fail++;
        console.error(`  [FAIL] ${fx.id} (swiftc=${compileOk ? 'OK' : 'ERR'} expect=${fx.expectCompileOk ? 'OK' : 'ERR'}, audit=${auditStatus} expect=${fx.expectAuditStatus})`);
        if (res.stderr) console.error('    swiftc:', res.stderr.trim().split('\n').slice(0, 3).join(' | '));
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nSwift 编译器反例校验结果: ${pass} 通过, ${fail} 失败（共 ${FIXTURES.length} 项）`);
  process.exit(fail ? 1 : 0);
}

if (require.main === module) {
  main();
}

module.exports = { FIXTURES };
