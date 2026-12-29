// AI Farm · iOS Swift 静态审计（G1–G5）回归测试与反例基线
// 覆盖：原有 7 项基线 + Codex 独立审查识别的 G1–G5 False Negatives / False Positives + 三态结果（PASS / ERROR / UNKNOWN）
// 注意：G1–G5 仅作为辅助静态审计，不能替代 Swift 编译器（swiftc / xcodebuild）类型检查。
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { auditSwiftSources } = require('../../ios/tools/check_swift');
const { FIXTURES: SWIFTC_FIXTURES } = require('../../ios/tools/verify-swiftc-fixtures');

let pass = 0;
let fail = 0;
const failedNames = [];

function ok(name, cond, detail) {
  if (cond) {
    pass++;
    console.log('  [PASS] ' + name);
  } else {
    fail++;
    failedNames.push(name);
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

function ruleErrors(r, rule) {
  return (r.errors || []).filter(e => e.includes(`[${rule}]`));
}

function ruleUnknowns(r, rule) {
  return (r.unknowns || []).filter(u => u.includes(`[${rule}]`));
}

function ruleStatus(r, rule) {
  return r && r.rules && r.rules[rule] ? r.rules[rule].status : undefined;
}

console.log('=== 0. 原有 7 项基线测试 ===');

{
  const r = auditSwiftSources([{
    rel: 'Dup.swift',
    src: 'struct Agent: Codable, Equatable {\n  let statusDimensions: String?\n  let memberId: String?\n  let statusDimensions: String?\n}\n'
  }]);
  ok('基线-1 G1 检测重复 stored property', ruleErrors(r, 'G1').some(e => e.includes('statusDimensions')), r.errors);
}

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
  ok('基线-2 G2 检测自定义 init 漏初始化 let Optional', ruleErrors(r, 'G2').some(e => e.includes('cancelled')), r.errors);
}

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
  ok('基线-3 G2 不误报带行尾注释的可选 var', r.errors.length === 0, r.errors);
}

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
  ok('基线-4 G3 检测 CodingKeys 遗漏属性', ruleErrors(r, 'G3').some(e => e.includes('extra')), r.errors);
}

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
  ok('基线-5 G4 检测字典双层 Optional 且放行 `?? nil`', ruleErrors(r, 'G4').length > 0 && rFixed.errors.length === 0, { bad: r.errors, fixed: rFixed.errors });
}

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
  ok('基线-6 G5 检测非 Optional Bool 的 if let 绑定', ruleErrors(r, 'G5').some(e => e.includes('stale')), r.errors);
}

{
  const srcDir = path.resolve(__dirname, '..', '..', 'ios', 'AIFarmMonitor', 'AIFarmMonitor');
  const entries = collectSwift(srcDir, srcDir, []);
  const r = auditSwiftSources(entries);
  ok(`基线-7 真实 iOS 源码树审计零 ERROR（${entries.length} 文件 / ${r.typesCount} 类型）`, entries.length >= 30 && r.errors.length === 0, r.errors);
}

console.log('\n=== 1. G1 反例测试（didSet / willSet / 多行声明 / 多绑定 / 跨类型同名）===');

{
  const r = auditSwiftSources([{
    rel: 'G1DidSet.swift',
    src: [
      'struct Counter {',
      '  var count: Int = 0 {',
      '    didSet { print(count) }',
      '  }',
      '  var count: Int = 1',
      '}'
    ].join('\n')
  }]);
  ok('G1-FN didSet 存储属性重复声明必须检出', ruleErrors(r, 'G1').some(e => e.includes('count')), r.errors);
}

{
  const r = auditSwiftSources([{
    rel: 'G1WillSet.swift',
    src: [
      'class Box {',
      '  var label: String = "" { willSet { _ = newValue } }',
      '  let label: String',
      '}'
    ].join('\n')
  }]);
  ok('G1-FN willSet 存储属性重复声明必须检出', ruleErrors(r, 'G1').some(e => e.includes('label')), r.errors);
}

{
  const r = auditSwiftSources([{
    rel: 'G1Multiline.swift',
    src: [
      'struct Multi {',
      '  let',
      '    score:',
      '      Int',
      '  let score: Int',
      '}'
    ].join('\n')
  }]);
  ok('G1-FN 多行属性声明重复必须检出', ruleErrors(r, 'G1').some(e => e.includes('score')), r.errors);
}

{
  const r = auditSwiftSources([{
    rel: 'G1MultiBind.swift',
    src: [
      'struct Pair {',
      '  let a: Int, b: Int',
      '  let b: String',
      '}'
    ].join('\n')
  }]);
  const rSameLine = auditSwiftSources([{
    rel: 'G1MultiBindSame.swift',
    src: [
      'struct Pair2 {',
      '  var x: Int = 1, x: Int = 2',
      '}'
    ].join('\n')
  }]);
  ok('G1-FN 多绑定属性声明重复必须检出', ruleErrors(r, 'G1').some(e => e.includes('b')) && ruleErrors(rSameLine, 'G1').some(e => e.includes('x')), { r: r.errors, rSameLine: rSameLine.errors });
}

{
  const r = auditSwiftSources([{
    rel: 'G1CrossType.swift',
    src: [
      'struct Outer {',
      '  static let id: String = "outer-static"',
      '  let id: String',
      '  struct Inner {',
      '    let id: Int',
      '  }',
      '}',
      'struct Other {',
      '  let id: String',
      '}'
    ].join('\n')
  }]);
  ok('G1-FP 跨类型 / 嵌套类型 / static 与实例同名属性不误报', ruleErrors(r, 'G1').length === 0 && ruleStatus(r, 'G1') === 'PASS', { errors: r.errors, status: ruleStatus(r, 'G1') });
}

console.log('\n=== 2. G2 反例测试（required / convenience / self.init / 多行 / 条件分支 / Optional）===');

{
  const r = auditSwiftSources([{
    rel: 'G2Required.swift',
    src: [
      'class Service {',
      '  let endpoint: String',
      '  required init() {',
      '    // 漏初始化 endpoint',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok('G2-FN required init 漏初始化必须检出', ruleErrors(r, 'G2').some(e => e.includes('endpoint')), r.errors);
}

{
  const rOk = auditSwiftSources([{
    rel: 'G2ConvOk.swift',
    src: [
      'class Client {',
      '  let host: String',
      '  init(host: String) {',
      '    self.host = host',
      '  }',
      '  convenience init() {',
      '    self.init(host: "localhost")',
      '  }',
      '}'
    ].join('\n')
  }]);
  const rBad = auditSwiftSources([{
    rel: 'G2ConvBad.swift',
    src: [
      'class Client2 {',
      '  let host: String',
      '  init(host: String) {',
      '    self.host = host',
      '  }',
      '  convenience init() {',
      '    // 漏调用 self.init',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok('G2 convenience init：正确委托 self.init 放行，未委托报 ERROR', ruleErrors(rOk, 'G2').length === 0 && ruleStatus(rOk, 'G2') === 'PASS' && ruleErrors(rBad, 'G2').length > 0, { ok: rOk.errors, okStatus: ruleStatus(rOk, 'G2'), bad: rBad.errors });
}

{
  const r = auditSwiftSources([{
    rel: 'G2SelfInit.swift',
    src: [
      'struct Point {',
      '  let x: Int',
      '  let y: Int',
      '  init(x: Int, y: Int) {',
      '    self.x = x',
      '    self.y = y',
      '  }',
      '  init() {',
      '    self.init(x: 0, y: 0)',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok('G2-FP struct 委托 self.init 不误报', ruleErrors(r, 'G2').length === 0 && ruleStatus(r, 'G2') === 'PASS', { errors: r.errors, status: ruleStatus(r, 'G2') });
}

{
  const r = auditSwiftSources([{
    rel: 'G2MultilineInit.swift',
    src: [
      'struct Config {',
      '  let a: Int',
      '  let b: String',
      '  public init(',
      '    a: Int,',
      '    b: String',
      '  ) {',
      '    self.a = a',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok('G2-FN 多行 initializer 漏初始化必须检出', ruleErrors(r, 'G2').some(e => e.includes('b')), r.errors);
}

{
  const rPartial = auditSwiftSources([{
    rel: 'G2BranchMissingElse.swift',
    src: [
      'struct Flagged {',
      '  let value: Int',
      '  init(cond: Bool) {',
      '    if cond {',
      '      self.value = 1',
      '    }',
      '  }',
      '}'
    ].join('\n')
  }]);
  const rComplete = auditSwiftSources([{
    rel: 'G2BranchComplete.swift',
    src: [
      'struct FlaggedOk {',
      '  let value: Int',
      '  init(cond: Bool) {',
      '    if cond {',
      '      self.value = 1',
      '    } else {',
      '      self.value = 2',
      '    }',
      '  }',
      '}'
    ].join('\n')
  }]);
  const rFailable = auditSwiftSources([{
    rel: 'G2FailableGuard.swift',
    src: [
      'struct Guarded {',
      '  let value: Int',
      '  init?(raw: Int?) {',
      '    guard let v = raw else { return nil }',
      '    self.value = v',
      '  }',
      '}'
    ].join('\n')
  }]);
  const rClosure = auditSwiftSources([{
    rel: 'G2ClosureFakeAssign.swift',
    src: [
      'final class AsyncBad {',
      '  let value: Int',
      '  init() {',
      '    Task { self.value = 1 }',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok(
    'G2 控制流必达赋值：缺 else 报错、完备 if/else 与 guard return nil 放行、闭包内赋值报错',
    ruleErrors(rPartial, 'G2').some(e => e.includes('value')) &&
    ruleErrors(rComplete, 'G2').length === 0 &&
    ruleErrors(rFailable, 'G2').length === 0 &&
    ruleErrors(rClosure, 'G2').some(e => e.includes('value')),
    { partial: rPartial.errors, complete: rComplete.errors, failable: rFailable.errors, closure: rClosure.errors }
  );
}

{
  const rOpt = auditSwiftSources([{
    rel: 'G2OptionalStored.swift',
    src: [
      'typealias OptInt = Int?',
      'struct OptModel {',
      '  let reqOpt: Optional<Int>',
      '  let reqAlias: OptInt',
      '  var autoOpt: Optional<Int>',
      '  var autoAlias: OptInt',
      '  var obsReq: Int { didSet { print(obsReq) } }',
      '  init() {}',
      '}'
    ].join('\n')
  }]);
  const g2Errs = ruleErrors(rOpt, 'G2');
  ok(
    'G2 Optional 存储属性：let Optional<T>/别名与无默认 didSet 必检，var Optional<T>/别名放行',
    g2Errs.some(e => e.includes('reqOpt')) &&
    g2Errs.some(e => e.includes('reqAlias')) &&
    g2Errs.some(e => e.includes('obsReq')) &&
    !g2Errs.some(e => e.includes('autoOpt')) &&
    !g2Errs.some(e => e.includes('autoAlias')),
    g2Errs
  );
}

{
  const rUncertain = auditSwiftSources([{
    rel: 'G2UnknownSwitch.swift',
    src: [
      'struct SwInit {',
      '  let code: Int',
      '  init(ext: ExternalEnum) {',
      '    switch ext {',
      '    case .a: self.code = 1',
      '    case .b: self.code = 2',
      '    }',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok('G2 不确定控制流（外部枚举无 default 的 switch）不得判定 PASS，须报 UNKNOWN', ruleStatus(rUncertain, 'G2') === 'UNKNOWN' && ruleUnknowns(rUncertain, 'G2').length > 0, { status: ruleStatus(rUncertain, 'G2'), errors: rUncertain.errors, unknowns: rUncertain.unknowns });
}

console.log('\n=== 3. G3 反例测试（多行 CodingKeys / 自定义 decoder / 非 decoder 参数名 / 合成方向）===');

{
  const rOk = auditSwiftSources([{
    rel: 'G3MultilineOk.swift',
    src: [
      'struct Record: Codable {',
      '  let id: String',
      '  let name: String',
      '  let tag: String?',
      '  enum CodingKeys: String, CodingKey {',
      '    case id,',
      '         name',
      '    case tag = "tag_name"',
      '  }',
      '}'
    ].join('\n')
  }]);
  const rMiss = auditSwiftSources([{
    rel: 'G3MultilineMiss.swift',
    src: [
      'struct Record2: Codable {',
      '  let id: String',
      '  let name: String',
      '  let missing: Int',
      '  enum CodingKeys: String, CodingKey {',
      '    case id,',
      '         name',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok('G3 多行 CodingKeys：全覆盖放行、遗漏字段报错', ruleErrors(rOk, 'G3').length === 0 && ruleStatus(rOk, 'G3') === 'PASS' && ruleErrors(rMiss, 'G3').some(e => e.includes('missing')), { ok: rOk.errors, miss: rMiss.errors });
}

{
  const r = auditSwiftSources([{
    rel: 'G3NonStdParam.swift',
    src: [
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
  }]);
  ok('G3-FP 自定义 Decodable 非 decoder 参数名（from input: any Decoder）不误报', ruleErrors(r, 'G3').length === 0 && ruleStatus(r, 'G3') === 'PASS', { errors: r.errors, status: ruleStatus(r, 'G3') });
}

{
  const rPlain = auditSwiftSources([{
    rel: 'G3NonCodable.swift',
    src: [
      'struct PlainHelper {',
      '  let a: Int',
      '  let b: Int',
      '  enum CodingKeys: String { case a }',
      '}'
    ].join('\n')
  }]);
  const rExt = auditSwiftSources([{
    rel: 'G3ExtConform.swift',
    src: [
      'struct LateDec {',
      '  let a: Int',
      '  let b: Int',
      '  enum CodingKeys: String, CodingKey { case a }',
      '}',
      'extension LateDec: Decodable {}'
    ].join('\n')
  }]);
  ok('G3 真实协议遵循：非 Codable 放行，extension 遵循 Decodable 漏字段报错', ruleErrors(rPlain, 'G3').length === 0 && ruleErrors(rExt, 'G3').some(e => e.includes('b')), { plain: rPlain.errors, ext: rExt.errors });
}

{
  // Codable 只写了 init(from d: Decoder)，未写 encode(to:)，且 CodingKeys 含额外未映射 case payload -> Encodable 合成必败
  const rEncodeBroken = auditSwiftSources([{
    rel: 'G3DirEncBroken.swift',
    src: [
      'struct HalfCustom: Codable {',
      '  let id: String',
      '  enum CodingKeys: String, CodingKey { case id, payload }',
      '  init(from d: Decoder) throws {',
      '    id = "1"',
      '  }',
      '}'
    ].join('\n')
  }]);
  // Codable 同时写了自定义 init(from d: Decoder) 和 func encode(to e: Encoder) -> 不合成，放行
  const rBothCustom = auditSwiftSources([{
    rel: 'G3DirBothCustom.swift',
    src: [
      'struct FullCustom: Codable {',
      '  let id: String',
      '  enum CodingKeys: String, CodingKey { case id, payload }',
      '  init(from d: Decoder) throws { id = "1" }',
      '  func encode(to e: Encoder) throws {}',
      '}'
    ].join('\n')
  }]);
  // 仅 Encodable：省略存储属性 secret 是合法的（不编码），但多余未映射 case ghost 报错
  const rEncOnlySkip = auditSwiftSources([{
    rel: 'G3EncSkipOk.swift',
    src: [
      'struct PublicOut: Encodable {',
      '  let id: String',
      '  let secret: String',
      '  enum CodingKeys: String, CodingKey { case id }',
      '}'
    ].join('\n')
  }]);
  const rEncOnlyExtra = auditSwiftSources([{
    rel: 'G3EncExtraBad.swift',
    src: [
      'struct BadOut: Encodable {',
      '  let id: String',
      '  enum CodingKeys: String, CodingKey { case id, ghost }',
      '}'
    ].join('\n')
  }]);
  // Codable 只写了 encode(to e: Encoder)，未写 init(from:) -> Decodable 合成需要全部无默认属性
  const rDecBroken = auditSwiftSources([{
    rel: 'G3DirDecBroken.swift',
    src: [
      'struct HalfEncOnly: Codable {',
      '  let id: String',
      '  let requiredField: Int',
      '  enum CodingKeys: String, CodingKey { case id }',
      '  func encode(to e: Encoder) throws {}',
      '}'
    ].join('\n')
  }]);
  ok(
    'G3 Encoder/Decoder 合成方向：Codable 单向自定义准确校验另一侧合成，仅 Encodable 省略字段放行而多余 key 报错',
    ruleErrors(rEncodeBroken, 'G3').some(e => e.includes('payload')) &&
    ruleErrors(rBothCustom, 'G3').length === 0 &&
    ruleErrors(rEncOnlySkip, 'G3').length === 0 &&
    ruleErrors(rEncOnlyExtra, 'G3').some(e => e.includes('ghost')) &&
    ruleErrors(rDecBroken, 'G3').some(e => e.includes('requiredField')),
    { encBroken: rEncodeBroken.errors, both: rBothCustom.errors, encSkip: rEncOnlySkip.errors, encExtra: rEncOnlyExtra.errors, decBroken: rDecBroken.errors }
  );
}

{
  const rUnk = auditSwiftSources([{
    rel: 'G3UnknownProto.swift',
    src: [
      'struct Mystery: ExternalCodableLike {',
      '  let id: String',
      '  let extra: String',
      '  enum CodingKeys: String, CodingKey { case id }',
      '}'
    ].join('\n')
  }]);
  ok('G3 外部未知协议 + 不完整 CodingKeys 报 UNKNOWN 而非静默 PASS', ruleStatus(rUnk, 'G3') === 'UNKNOWN' && ruleUnknowns(rUnk, 'G3').length > 0, { status: ruleStatus(rUnk, 'G3'), unknowns: rUnk.unknowns });
}

console.log('\n=== 4. G4 反例测试（guard let / else / Optional 泛型 / 类型别名 / 跨作用域 / 无关 ?? nil）===');

{
  const rBad = auditSwiftSources([{
    rel: 'G4GuardElse.swift',
    src: [
      'func run(query: [String: String?], key: String) {',
      '  guard let v = query[key] else { return }',
      '  print(v)',
      '}'
    ].join('\n')
  }]);
  const rOk = auditSwiftSources([{
    rel: 'G4GuardElseOk.swift',
    src: [
      'func run(query: [String: String?], key: String) {',
      '  guard let v = query[key] ?? nil else { return }',
      '  print(v)',
      '}'
    ].join('\n')
  }]);
  ok('G4-FN guard let ... else 双层 Optional 必检，?? nil 放行', ruleErrors(rBad, 'G4').length > 0 && ruleErrors(rOk, 'G4').length === 0, { bad: rBad.errors, ok: rOk.errors });
}

{
  const rGen = auditSwiftSources([{
    rel: 'G4GenericOpt.swift',
    src: [
      'func a(q: [String: Optional<String>], k: String) {',
      '  if let v = q[k] { print(v) }',
      '}',
      'func b(d: Dictionary<String, String?>, k: String) {',
      '  guard let v = d[k] else { return }',
      '  print(v)',
      '}',
      'func c(d2: Dictionary<String, Optional<String>>, k: String) {',
      '  if let v = d2[k] ?? nil { print(v) }',
      '}'
    ].join('\n')
  }]);
  const errs = ruleErrors(rGen, 'G4');
  ok('G4-FN Optional<T> 与 Dictionary<K, V?> 泛型双层 Optional 检出且 ?? nil 放行', errs.length === 2, errs);
}

{
  const rAlias = auditSwiftSources([{
    rel: 'G4Alias.swift',
    src: [
      'typealias OptStr = Optional<String>',
      'typealias QueryMap = [String: OptStr]',
      'func load(params: QueryMap, k: String) {',
      '  if let v = params[k] { print(v) }',
      '}'
    ].join('\n')
  }]);
  ok('G4-FN typealias 字典双层 Optional 必检', ruleErrors(rAlias, 'G4').length === 1, rAlias.errors);
}

{
  const rScope = auditSwiftSources([{
    rel: 'G4CrossScope.swift',
    src: [
      'func f(q: [String: String?], k: String) {',
      '  if let v = q[k] ?? nil { print(v) }',
      '}',
      'func g(q: [String: String], k: String) {',
      '  if let v = q[k] { print(v) }',
      '}'
    ].join('\n')
  }]);
  ok('G4-FP 跨作用域同名变量（[String: String?] 与 [String: String]）不互相污染', ruleErrors(rScope, 'G4').length === 0 && ruleStatus(rScope, 'G4') === 'PASS', { errors: rScope.errors, status: ruleStatus(rScope, 'G4') });
}

{
  const rUnrelated = auditSwiftSources([{
    rel: 'G4UnrelatedNilCoalesce.swift',
    src: [
      'func mix(q: [String: String?], other: String??, k: String) {',
      '  if let v = q[k], let w = other ?? nil {',
      '    print(v, w)',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok('G4-FN 同行无关表达式的 ?? nil 不能掩盖 q[k] 双层 Optional', ruleErrors(rUnrelated, 'G4').length === 1, rUnrelated.errors);
}

{
  const rUnk = auditSwiftSources([{
    rel: 'G4UnknownDict.swift',
    src: [
      'func check(d: ExternalDict, k: String) {',
      '  if let v = d[k] { print(v) }',
      '}'
    ].join('\n')
  }]);
  ok('G4 未知外部字典下标绑定报 UNKNOWN 而非 PASS', ruleStatus(rUnk, 'G4') === 'UNKNOWN' && ruleUnknowns(rUnk, 'G4').length > 0, { status: ruleStatus(rUnk, 'G4'), unknowns: rUnk.unknowns });
}

console.log('\n=== 5. G5 反例测试（跨类型同名 / Optional<T> / 类型别名 / 合法 Optional / UNKNOWN）===');

{
  // 真实复现 Models.swift 中 Overview.stale: Bool 与 SystemHealth.stale: Bool? 共存场景
  const rCross = auditSwiftSources([{
    rel: 'G5CrossType.swift',
    src: [
      'struct Overview { let stale: Bool }',
      'struct SystemHealth { let stale: Bool? }',
      'struct Snap { let overview: Overview }',
      'func bad(snap: Snap) {',
      '  if let s = snap.overview.stale, s { print(s) }',
      '}',
      'func good(sys: SystemHealth) {',
      '  if let s = sys.stale, s { print(s) }',
      '}'
    ].join('\n')
  }]);
  const errs = ruleErrors(rCross, 'G5');
  ok('G5-FN/FP 跨类型同名属性（Overview.stale: Bool vs SystemHealth.stale: Bool?）：仅报 bad 不误报 good', errs.length === 1 && errs[0].includes('5'), errs);
}

{
  const rOptGen = auditSwiftSources([{
    rel: 'G5OptGeneric.swift',
    src: [
      'struct Holder { let flag: Optional<Bool> }',
      'func ok(h: Holder) {',
      '  if let f = h.flag { print(f) }',
      '}'
    ].join('\n')
  }]);
  ok('G5-FP Optional<T> 泛型属性合法 if let 不误报', ruleErrors(rOptGen, 'G5').length === 0 && ruleStatus(rOptGen, 'G5') === 'PASS', { errors: rOptGen.errors, status: ruleStatus(rOptGen, 'G5') });
}

{
  const rAlias = auditSwiftSources([{
    rel: 'G5Typealias.swift',
    src: [
      'typealias OptBool = Bool?',
      'typealias StrictBool = Bool',
      'struct Flags { let opt: OptBool; let strict: StrictBool }',
      'typealias FlagsAlias = Flags',
      'func test(f: FlagsAlias) {',
      '  if let a = f.opt { print(a) }',
      '  if let b = f.strict { print(b) }',
      '}'
    ].join('\n')
  }]);
  const errs = ruleErrors(rAlias, 'G5');
  ok('G5 typealias：OptBool 放行、StrictBool 报 ERROR', errs.length === 1 && errs[0].includes('strict'), errs);
}

{
  const rLegit = auditSwiftSources([{
    rel: 'G5LegitOptional.swift',
    src: [
      'struct Overview { let stale: Bool }',
      'struct Store { var overview: Overview? }',
      'func test(store: Store, raw: Any) {',
      '  if let s = store.overview?.stale { print(s) }',
      '  if let b = raw as? Bool { print(b) }',
      '  if let o = store.overview {',
      '    if let s2 = o.stale { print(s2) }',
      '  }',
      '}'
    ].join('\n')
  }]);
  const errs = ruleErrors(rLegit, 'G5');
  ok('G5 合法可选链与 as? 放行，解包后非可选 o.stale 报 ERROR', errs.length === 1 && errs[0].includes('7'), errs);
}

{
  const rUnk = auditSwiftSources([{
    rel: 'G5Unknown.swift',
    src: [
      'func test(ext: ExternalObj) {',
      '  if let f = ext.flag { print(f) }',
      '}'
    ].join('\n')
  }]);
  ok('G5 未知外部类型属性绑定报 UNKNOWN 而非 PASS', ruleStatus(rUnk, 'G5') === 'UNKNOWN' && ruleUnknowns(rUnk, 'G5').length > 0, { status: ruleStatus(rUnk, 'G5'), unknowns: rUnk.unknowns });
}

console.log('\n=== 6. 三态汇总契约、闭包捕获列表与真实 30 文件定向变异验证 ===');

{
  const rPass = auditSwiftSources([{ rel: 'Clean.swift', src: 'struct Clean: Codable { let id: String }\n' }]);
  const rUnk = auditSwiftSources([{ rel: 'Unk.swift', src: 'func f(ext: ExternalObj) { if let x = ext.val { print(x) } }\n' }]);
  const rErr = auditSwiftSources([{ rel: 'Err.swift', src: 'struct Bad { let a: Int; let a: Int }\nfunc f(ext: ExternalObj) { if let x = ext.val { print(x) } }\n' }]);
  ok(
    '总体状态遵循三态门禁（PASS / UNKNOWN / ERROR 且 ERROR > UNKNOWN > PASS）',
    rPass.status === 'PASS' && rUnk.status === 'UNKNOWN' && rErr.status === 'ERROR',
    { pass: rPass.status, unk: rUnk.status, err: rErr.status }
  );
}

{
  // [weak self] 闭包中的 guard let self = self 合法，强引用闭包或普通方法中的 guard let self = self 报 ERROR
  const rWeak = auditSwiftSources([{
    rel: 'WeakSelf.swift',
    src: [
      'final class Worker {',
      '  func run(cb: (@escaping () -> Void) -> Void) {',
      '    cb { [weak self] in',
      '      guard let self = self else { return }',
      '      _ = self',
      '    }',
      '  }',
      '}'
    ].join('\n')
  }]);
  const rStrong = auditSwiftSources([{
    rel: 'StrongSelf.swift',
    src: [
      'final class Worker2 {',
      '  func run() {',
      '    if let s = self { _ = s }',
      '  }',
      '}'
    ].join('\n')
  }]);
  ok(
    'G5 闭包 [weak self] 的 guard let self = self 放行，非弱引用 self 报 ERROR',
    ruleErrors(rWeak, 'G5').length === 0 && ruleErrors(rStrong, 'G5').length === 1,
    { weak: rWeak.errors, strong: rStrong.errors }
  );
}

{
  // 计算属性不计入 G2 init 必达赋值与 G3 CodingKeys，但与同名存储属性在 G1 仍报冲突
  const rComp = auditSwiftSources([{
    rel: 'Computed.swift',
    src: [
      'struct Box: Codable {',
      '  let id: String',
      '  var upper: String { return id }',
      '  enum CodingKeys: String, CodingKey { case id }',
      '  init(id: String) { self.id = id }',
      '}'
    ].join('\n')
  }]);
  ok('G2/G3 计算属性不误报 init/CodingKeys 缺失', rComp.errors.length === 0 && rComp.status === 'PASS', { errors: rComp.errors, status: rComp.status });
}

{
  // 真实 30 文件全仓定向变异验证：确认全仓同时存在 Overview.stale: Bool 与 SystemHealth.stale: Bool? 时仍能检出历史真实缺陷
  const srcDir = path.resolve(__dirname, '..', '..', 'ios', 'AIFarmMonitor', 'AIFarmMonitor');
  const realEntries = collectSwift(srcDir, srcDir, []);

  function mutate(targetRel, fromStr, toStr) {
    let hit = false;
    const mutated = realEntries.map(e => {
      if (e.rel.replace(/\\/g, '/') === targetRel) {
        const norm = e.src.replace(/\r\n/g, '\n');
        assert(norm.includes(fromStr), `变异目标未命中: ${targetRel}`);
        hit = true;
        return { rel: e.rel, src: norm.replace(fromStr, toStr) };
      }
      return e;
    });
    assert(hit, `未找到文件: ${targetRel}`);
    return mutated;
  }

  const mG5 = auditSwiftSources(mutate('App/FarmStore.swift', 'if snap.overview.stale {', 'if let stale = snap.overview.stale, stale {'));
  const mG1 = auditSwiftSources(mutate('Models/Models.swift', 'let memberId: String?\n    let adapter: AgentAdapter?', 'let memberId: String?\n    let statusDimensions: StatusDimensions3D?\n    let adapter: AgentAdapter?'));
  const mG2 = auditSwiftSources(mutate('Models/Models.swift', '        self.cancelled = cancelled\n', ''));
  const mG4Api = auditSwiftSources(mutate('Services/APIClient.swift', 'if let v = query[key] ?? nil, !v.isEmpty {', 'if let v = query[key], !v.isEmpty {'));
  const mG4Cloud = auditSwiftSources(mutate('Services/CloudConsoleClient.swift', 'if let v = query[key] ?? nil, !v.isEmpty {', 'if let v = query[key], !v.isEmpty {'));

  ok(
    '真实 30 文件全仓变异验证：5 个历史真实 Xcode 编译错误全部被 G1–G5 精准检出',
    ruleErrors(mG5, 'G5').some(e => e.includes('FarmStore.swift')) &&
    ruleErrors(mG1, 'G1').some(e => e.includes('Models.swift') && e.includes('statusDimensions')) &&
    ruleErrors(mG2, 'G2').some(e => e.includes('Models.swift') && e.includes('cancelled')) &&
    ruleErrors(mG4Api, 'G4').some(e => e.includes('APIClient.swift')) &&
    ruleErrors(mG4Cloud, 'G4').some(e => e.includes('CloudConsoleClient.swift')),
    { mG5: mG5.errors, mG1: mG1.errors, mG2: mG2.errors, mG4Api: mG4Api.errors, mG4Cloud: mG4Cloud.errors }
  );
}

{
  // 校验全部 19 项 swiftc 编译器真值语料与 auditSwiftSources 预期完全一致
  const mismatches = [];
  for (const fx of SWIFTC_FIXTURES) {
    const r = auditSwiftSources([{ rel: `${fx.id}.swift`, src: fx.code }]);
    const got = r.rules[fx.rule].status;
    if (got !== fx.expectAuditStatus) mismatches.push({ id: fx.id, got, expect: fx.expectAuditStatus, errors: r.errors, unknowns: r.unknowns });
  }
  ok(`swiftc 编译器真值语料（${SWIFTC_FIXTURES.length} 项）与静态审计器全部对齐`, mismatches.length === 0, mismatches);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
if (fail > 0) {
  console.log('失败用例清单:\n  - ' + failedNames.join('\n  - '));
}
assert.strictEqual(fail, 0, 'ios-swift-audit 存在失败项');
