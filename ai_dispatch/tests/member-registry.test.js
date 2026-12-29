'use strict';

// P0 成员唯一注册中心单元测试

const fs = require('fs');
const os = require('os');
const path = require('path');

const mr = require('../src/core/member-registry');
const config = require('../src/core/config');
const members = require('../src/core/members');
const pp = require('../src/core/provider-panel');
const auth = require('../src/server/auth');

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log('  [PASS] ' + name); }
  else { fail += 1; console.error('  [FAIL] ' + name, detail !== undefined ? JSON.stringify(detail) : ''); }
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-member-reg-'));
  try {
    // 1. 内置 6 成员不可变 memberId
    const defaults = config.readJSON(path.join(__dirname, '..', 'config', 'members.default.json'), {});
    const allHaveId = Object.keys(mr.BUILTIN_MEMBER_IDS).every(name => {
      const entry = defaults[name];
      return entry && entry.memberId === mr.BUILTIN_MEMBER_IDS[name] && entry.id === mr.BUILTIN_MEMBER_IDS[name];
    });
    ok('6 个默认成员均配置不可变 memberId 与镜像 id', allHaveId);

    // 2. normalizeMember / deriveMemberId / legacyNames
    const m1 = config.normalizeMember({ name: '旧名助手', duty: '审查' }, '旧名助手');
    const m2 = config.normalizeMember({ name: '新名助手', memberId: m1.memberId, legacyNames: mr.recordRenameLegacyName(m1, '旧名助手', '新名助手') }, '新名助手');
    ok('deriveMemberId 为中文名生成确定性不可变 ID 且改名保留原 ID',
      m1.memberId.startsWith('mem_') && m2.memberId === m1.memberId && m2.displayName === '新名助手' && m2.legacyNames.includes('旧名助手'),
      { m1: m1.memberId, m2 });

    // 3. resolveMemberEntry / disabledMembers 兼容旧 name 与新 memberId
    const map = { '新名助手': m2, 'GPT': config.normalizeMember(defaults['GPT'], 'GPT') };
    const hitById = mr.resolveMemberEntry(map, m1.memberId);
    const hitByLegacy = mr.resolveMemberEntry(map, '旧名助手');
    const hitByName = mr.resolveMemberEntry(map, '新名助手');
    ok('resolveMemberEntry 支持 memberId / legacyName / displayName 三路兼容解析',
      hitById && hitById.matchedBy === 'memberId' &&
      hitByLegacy && hitByLegacy.matchedBy === 'legacyName' && hitByLegacy.memberId === m1.memberId &&
      hitByName && hitByName.matchedBy === 'name');

    ok('isMemberDisabledInProject 同时兼容旧名与 memberId',
      mr.isMemberDisabledInProject({ disabledMembers: ['旧名助手'] }, '新名助手', map) === true &&
      mr.isMemberDisabledInProject({ disabledMembers: [m1.memberId] }, '新名助手', map) === true &&
      mr.isMemberDisabledInProject({ disabledMembers: ['gpt'] }, '新名助手', map) === false);

    // 4. 密钥禁止进入成员注册表
    const badKey = mr.assertNoSecretsInMember({ name: 'Test', apiKey: 'fake-key-123' });
    const badEnv = mr.assertNoSecretsInMember({ name: 'Test', connection: { env: 'sk-abc123456789' } });
    const badUrl = mr.assertNoSecretsInMember({ name: 'Test', connection: { url: 'https://user:pass@example.com' } });
    const goodEnv = mr.assertNoSecretsInMember({ name: 'Test', connection: { env: 'OPENAI_API_KEY', url: 'https://api.openai.com/v1' } });
    ok('assertNoSecretsInMember 拒绝密钥字段/密钥值/URL凭据，放行合法环境变量名',
      !badKey.ok && !badEnv.ok && !badUrl.ok && goodEnv.ok, { badKey, badEnv, badUrl, goodEnv });

    // 5. 运行态与持久化严格分离
    const polluted = Object.assign({}, m2, {
      status: '运行中', currentTask: 'T-999', startedAt: Date.now(), elapsed: 1200,
      result: '秘密运行结果', log: 'run log', apiKey: 'should-be-stripped'
    });
    const flat = config.denormalizeMember(polluted);
    const leaked = mr.RUNTIME_ONLY_FIELDS.concat(mr.FORBIDDEN_SECRET_KEYS).filter(k => k in flat);
    ok('denormalizeMember 彻底剥离运行态字段与密钥字段', leaked.length === 0, leaked);

    // 6. memberView 透传 memberId / displayName / legacyNames 并兼容 stats 按 memberId 查找
    const view = members.memberView('新名助手', m2, { stats: { [m1.memberId]: { completed: 7, lastRunAt: 12345 } } });
    ok('memberView 输出 memberId/displayName/legacyNames 且兼容按 memberId 聚合统计',
      view.memberId === m1.memberId && view.displayName === '新名助手' &&
      view.legacyNames.includes('旧名助手') && view.completedCount === 7, view);

    // 7. provider-panel 已剥离 workbuddy/gpt/metamuse，仅保留 3 个真实通道
    const safe = {
      isEncryptionAvailable: () => true,
      encryptString: s => Buffer.from('E:' + s),
      decryptString: b => b.toString('utf8').replace(/^E:/, '')
    };
    fs.writeFileSync(path.join(tmpDir, pp.CONFIG_FILE), JSON.stringify({
      schemaVersion: 1,
      cards: { workbuddy: { model: 'wb-old', note: '历史备注保留' } }
    }), 'utf8');
    const snap = pp.getPublicSnapshot(tmpDir, safe, path.join(__dirname, '..'));
    const cardIds = snap.cards.map(c => c.id);
    const rejSave = pp.saveProviderCard(tmpDir, { id: 'workbuddy', model: 'x' }, safe, path.join(__dirname, '..'));
    const rejPing = await pp.pingProvider({ userDataDir: tmpDir, safeStorage: safe, appDir: path.join(__dirname, '..'), providerId: 'gpt' });
    const legacyNotes = pp.readLegacyMemberCardNotes(tmpDir);
    ok('provider-panel 仅保留 gemini/antigravity/doubao 并剥离 workbuddy/gpt/metamuse（保留只读历史备注）',
      JSON.stringify(cardIds) === JSON.stringify(['gemini', 'antigravity', 'doubao']) &&
      rejSave.ok === false && rejSave.migratedToMembers === true &&
      rejPing.ok === false && rejPing.migratedToMembers === true &&
      legacyNotes.workbuddy && legacyNotes.workbuddy.note === '历史备注保留',
      { cardIds, rejSave, rejPing, legacyNotes });

    // 8. 云端 auth.js 仅允许合法不可变 memberId（禁止可变中文展示名）
    let badAuthRejected = false;
    try {
      auth.parseMemberTokens({ ['a'.repeat(40)]: { memberId: '豆包显示名', accessRole: 'member', workspace: 'shared' } });
    } catch (e) { badAuthRejected = /memberId/.test(e.message); }
    const goodAuth = auth.parseMemberTokens({ ['b'.repeat(40)]: { memberId: 'doubao', accessRole: 'member', workspace: 'shared' } });
    ok('云端 auth.js 强制 memberId 格式，拒绝可变展示名作为鉴权主键',
      badAuthRejected && goodAuth.length === 1 && goodAuth[0].principal.memberId === 'doubao' &&
      !('displayName' in goodAuth[0].principal));
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main();
