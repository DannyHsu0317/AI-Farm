// 单任务独立工作目录管理器
//
// 每个任务拥有隔离的目录结构：<baseDir>/task-workdirs/<safeTaskId>/{input,output,artifacts,notes}
// 严格禁止路径穿越（.. / 绝对路径 / 空字节），越界抛出 PermissionError。
'use strict';

const fs = require('fs');
const path = require('path');

const { PermissionError } = require('./bridge');

const SUBDIRS = Object.freeze(['input', 'output', 'artifacts', 'notes']);

function sanitizeTaskId(taskId) {
  const raw = String(taskId || '').trim();
  if (!raw || raw.includes('\0') || raw === '.' || raw === '..') {
    throw new PermissionError('taskId 非法');
  }
  const safe = raw.replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safe || safe === '.' || safe === '..') {
    throw new PermissionError('taskId 非法');
  }
  return safe;
}

function taskWorkdirRoot(baseDir, taskId) {
  const root = path.resolve(String(baseDir || ''));
  const safe = sanitizeTaskId(taskId);
  return path.join(root, 'task-workdirs', safe);
}

/** 创建并返回单任务独立工作目录及子目录 */
function ensureTaskWorkdir(baseDir, taskId) {
  const root = taskWorkdirRoot(baseDir, taskId);
  const dirs = { root };
  fs.mkdirSync(root, { recursive: true });
  for (const sub of SUBDIRS) {
    const p = path.join(root, sub);
    fs.mkdirSync(p, { recursive: true });
    dirs[sub] = p;
  }
  return dirs;
}

/** 解析任务工作目录内的相对路径，拒绝穿越与绝对路径 */
function resolveTaskPath(baseDir, taskId, relPath) {
  const raw = String(relPath || '');
  if (!raw || raw.includes('\0') || path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw)) {
    throw new PermissionError('任务内文件路径必须为相对路径');
  }
  const norm = raw.replace(/\\/g, '/');
  if (norm.split('/').some(seg => seg === '..')) {
    throw new PermissionError('拒绝访问：路径不允许包含 ..');
  }
  const root = taskWorkdirRoot(baseDir, taskId);
  const resolved = path.resolve(root, norm);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new PermissionError('拒绝访问：路径超出任务独立工作目录');
  }
  return resolved;
}

/** 列出任务工作目录下某个子目录的文件 */
function listTaskFiles(baseDir, taskId, subdir) {
  const root = taskWorkdirRoot(baseDir, taskId);
  const target = subdir ? resolveTaskPath(baseDir, taskId, subdir) : root;
  if (!fs.existsSync(target)) return [];
  const out = [];
  const walk = (dir, relBase) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(full, rel);
      else if (ent.isFile()) {
        const st = fs.statSync(full);
        out.push({ name: ent.name, rel, size: st.size, mtime: st.mtimeMs });
      }
    }
  };
  walk(target, '');
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

module.exports = {
  SUBDIRS,
  sanitizeTaskId,
  taskWorkdirRoot,
  ensureTaskWorkdir,
  resolveTaskPath,
  listTaskFiles
};
