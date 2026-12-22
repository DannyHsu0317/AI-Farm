// 从 config/ 默认配置生成可恢复的配置备份（不含任何密钥）
//
// 用法：
//   node scripts/export-backup.js [输出目录]
//
// 生成两个文件：
//   config-bundle-v<版本>.json   配置包（format=ai-dispatch-bundle），可在设置页「导入配置包」导入
//   full-backup-v<版本>.json     完整备份（format=ai-dispatch-backup），可用 scripts/restore-backup.js 恢复
'use strict';

const fs = require('fs');
const path = require('path');

const config = require('../src/core/config');
const mcpMod = require('../src/core/mcp');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const outDir = process.argv[2] || path.join(ROOT, 'backup');
fs.mkdirSync(outDir, { recursive: true });

// 1) 默认成员（去掉 _ 说明字段并标准化）
const rawMembers = config.readJSON(path.join(ROOT, 'config', 'members.default.json'), {});
const agents = {};
for (const key of Object.keys(rawMembers)) {
  if (key.charAt(0) === '_') continue;
  const m = config.normalizeMember(rawMembers[key], key);
  agents[m.name] = m;
}

// 2) 默认项目与 MCP 清单（任务状态统一为中文，和界面/数据文件保持一致）
const projects = config.readJSON(path.join(ROOT, 'config', 'projects.default.json'), { projects: [] });
for (const p of projects.projects || []) {
  for (const t of p.tasks || []) t.status = config.zhStatus(t.status);
}
const mcp = mcpMod.defaultCapabilities();

// 3) 配置包（可导入）
const bundle = config.exportBundle({ members: agents, mcp, projects }, {});
const bundleFile = path.join(outDir, 'config-bundle-v' + pkg.version + '.json');
fs.writeFileSync(bundleFile, JSON.stringify(bundle, null, 2), 'utf8');

// 4) 完整备份（可恢复）
const full = {
  format: 'ai-dispatch-backup',
  formatVersion: 1,
  createdAt: new Date().toISOString(),
  appVersion: pkg.version,
  members: agents,
  projects: projects,
  mcp: mcp,
  history: []
};
const fullFile = path.join(outDir, 'full-backup-v' + pkg.version + '.json');
fs.writeFileSync(fullFile, JSON.stringify(full, null, 2), 'utf8');

console.log('已生成配置备份（v' + pkg.version + '）：');
console.log('  配置包  ：' + bundleFile);
console.log('  完整备份：' + fullFile);
console.log('  成员 ' + Object.keys(agents).length + ' 名，项目 ' + projects.projects.length +
  ' 个，任务 ' + projects.projects.reduce((n, p) => n + (p.tasks || []).length, 0) +
  ' 项，MCP 能力 ' + mcp.capabilities.length + ' 条');
if (bundle.warnings && bundle.warnings.length) {
  console.log('  提醒：' + bundle.warnings.join('；'));
}
