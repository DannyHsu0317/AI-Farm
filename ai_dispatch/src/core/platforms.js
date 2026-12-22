// 平台适配器目录（开放式接入扩展点）
//
// 说明：这里维护的是「声明式平台配置」（JSON），不是可执行插件。
// 现有适配器只有四类真实能力：OpenAI 兼容 API、WorkBuddy CLI 探测、本机客户端启动、网页入口/纯手动。
// 新增 AI 平台时：
//   1) 若属于上述任一类型，只需在用户数据目录 platforms.json 或成员配置里加平台配置，无需改调度核心；
//   2) 若是全新协议/接口，需要新增适配器实现文件（见 docs/ADAPTER_DEV.md），并在未实现前如实标为未接入。
'use strict';

const fs = require('fs');
const path = require('path');
const { readJSON, writeJSON } = require('./config');

const BUILTIN_TYPES = ['api', 'manual-client', 'manual-web', 'manual'];

function normalizeAdapter(a) {
  const r = a || {};
  const type = BUILTIN_TYPES.includes(r.connectionType) ? r.connectionType : 'manual';
  return {
    id: String(r.id || '').trim(),
    name: String(r.name || r.id || '').trim(),
    connectionType: type,
    description: String(r.description || ''),
    fields: Array.isArray(r.fields) ? r.fields.map(String).filter(Boolean) : [],
    suitableFor: Array.isArray(r.suitableFor) ? r.suitableFor.map(String).filter(Boolean) : [],
    limits: String(r.limits || '')
  };
}

function loadPlatforms(userDataDir, appDir) {
  const defPath = appDir ? path.join(appDir, 'config', 'platforms.default.json') : '';
  const def = (defPath && readJSON(defPath, null)) || { adapters: [] };
  const userFile = userDataDir ? path.join(userDataDir, 'platforms.json') : '';
  const user = userFile ? readJSON(userFile, null) : null;
  const map = {};
  const order = [];
  for (const list of [def.adapters || [], (user && user.adapters) || []]) {
    for (const raw of list) {
      const a = normalizeAdapter(raw);
      if (!a.id) continue;
      if (!map[a.id]) order.push(a.id);
      map[a.id] = a;
    }
  }
  return {
    schemaVersion: 1,
    adapters: order.map(id => map[id]),
    source: user ? 'user' : 'default',
    file: user ? userFile : defPath
  };
}

function validatePlatform(raw) {
  const a = normalizeAdapter(raw);
  const errors = [];
  if (!a.id) errors.push('平台适配器 ID 不能为空');
  else if (!/^[a-z0-9][a-z0-9_-]{1,40}$/i.test(a.id)) errors.push('平台适配器 ID 仅支持字母、数字、下划线和连字符');
  if (!a.name) errors.push('平台适配器名称不能为空');
  if (raw && raw.connectionType && !BUILTIN_TYPES.includes(raw.connectionType)) {
    errors.push('connectionType 仅支持：' + BUILTIN_TYPES.join(' / ') + '；新的协议类型需要新增适配器代码，不能只靠 JSON 配置');
  }
  return { ok: errors.length === 0, errors, adapter: a };
}

function addPlatform(userDataDir, appDir, raw) {
  const v = validatePlatform(raw);
  if (!v.ok) return { ok: false, error: v.errors.join('；') };
  const cur = loadPlatforms(userDataDir, appDir);
  const file = path.join(userDataDir, 'platforms.json');
  const user = readJSON(file, { schemaVersion: 1, adapters: [] });
  const list = Array.isArray(user.adapters) ? user.adapters : [];
  const idx = list.findIndex(x => x && x.id === v.adapter.id);
  if (idx >= 0) list[idx] = v.adapter; else list.push(v.adapter);
  writeJSON(file, { schemaVersion: 1, adapters: list });
  return { ok: true, adapter: v.adapter, total: cur.adapters.length + (idx >= 0 ? 0 : 1) };
}

module.exports = { BUILTIN_TYPES, normalizeAdapter, loadPlatforms, validatePlatform, addPlatform };