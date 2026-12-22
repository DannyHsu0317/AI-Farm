// 从完整备份 JSON 恢复数据文件（members / projects / mcp / history）
//
// 用法：
//   node scripts/restore-backup.js <backup-xxx.json> [dataDir]
//
// dataDir 省略时默认取安装版数据目录 %APPDATA%\AI 调度台\data。
// 恢复前会先把当前 dataDir 里的文件复制到 <dataDir>\..\backups\pre-restore-<时间戳>\，
// 恢复出错时可以从该目录手工还原。执行前请先退出调度台。
'use strict';

const fs = require('fs');
const path = require('path');

const config = require('../src/core/config');

function fail(msg) {
  console.error('恢复失败：' + msg);
  process.exit(1);
}

const src = process.argv[2];
if (!src) {
  console.error('用法：node scripts/restore-backup.js <backup-xxx.json> [dataDir]');
  process.exit(1);
}
if (!fs.existsSync(src)) fail('找不到备份文件：' + src);

let backup;
try {
  backup = JSON.parse(fs.readFileSync(src, 'utf8'));
} catch (e) {
  fail('备份文件不是合法 JSON：' + e.message);
}
if (!backup || backup.format !== 'ai-dispatch-backup') {
  fail('不是调度台的完整备份文件（format 应为 ai-dispatch-backup）');
}
if (!backup.members || typeof backup.members !== 'object' || Array.isArray(backup.members)) {
  fail('备份缺少 members 对象');
}
if (!backup.projects || !Array.isArray(backup.projects.projects)) {
  fail('备份缺少 projects.projects 数组');
}
if (!backup.mcp || !Array.isArray(backup.mcp.capabilities)) {
  fail('备份缺少 mcp.capabilities 数组');
}
if (!Array.isArray(backup.history)) {
  fail('备份缺少 history 数组');
}

const dataDir = process.argv[3] || path.join(process.env.APPDATA || '', 'AI 调度台', 'data');
if (!fs.existsSync(dataDir)) fail('数据目录不存在：' + dataDir + '（请先启动过一次调度台，或手动指定 dataDir）');

// 1) 先把当前数据复制一份，避免恢复后发现选错备份却回不去
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const preDir = path.join(path.dirname(dataDir), 'backups', 'pre-restore-' + stamp);
fs.mkdirSync(preDir, { recursive: true });
for (const name of ['members.json', 'projects.json', 'mcp.json', 'history.json']) {
  const f = path.join(dataDir, name);
  if (fs.existsSync(f)) fs.copyFileSync(f, path.join(preDir, name));
}

// 2) 写回四类数据（原子写入）
config.writeJSON(path.join(dataDir, 'members.json'), backup.members);
config.writeJSON(path.join(dataDir, 'projects.json'), backup.projects);
config.writeJSON(path.join(dataDir, 'mcp.json'), backup.mcp);
config.writeJSON(path.join(dataDir, 'history.json'), backup.history);

console.log('已从备份恢复：' + path.resolve(src));
console.log('  数据目录：' + dataDir);
console.log('  恢复前快照：' + preDir);
console.log('  成员 ' + Object.keys(backup.members).length + ' 名，项目 ' +
  backup.projects.projects.length + ' 个，任务 ' +
  backup.projects.projects.reduce((n, p) => n + (p.tasks || []).length, 0) +
  ' 项，MCP 能力 ' + backup.mcp.capabilities.length + ' 条，历史事件 ' + backup.history.length + ' 条');
console.log('请重新启动调度台查看恢复结果。');
