// 项目管理：项目载入、目录骨架创建、目录边界校验、任务集合操作
'use strict';

const fs = require('fs');
const path = require('path');

const config = require('./core/config');
const memberRegistry = require('./core/member-registry');
const paths = require('./paths');
const logger = require('./core/logger');
const bridge = require('./core/bridge');

const PROJECT_DIR_KEYS = ['root', 'sourceDir', 'outputDir', 'handoffDir', 'pendingDir'];

function validateProjectName(raw) {
  const name = String(raw == null ? '' : raw).trim();
  if (!name) return { ok: false, error: '项目名称不能为空' };
  if (name.length > 60) return { ok: false, error: '项目名称不能超过 60 个字符' };
  if (name === '.' || name === '..' || name.includes('..')) {
    return { ok: false, error: '项目名称不允许包含 ..' };
  }
  if (/[\u0000-\u001f\u007f\\/:*?"<>|]/.test(name)) {
    return { ok: false, error: '项目名称不允许包含路径分隔符或特殊字符' };
  }
  if (name.startsWith('.') || name.endsWith('.')) {
    return { ok: false, error: '项目名称不允许以点号开头或结尾' };
  }
  return { ok: true, name };
}

function pathsOverlap(a, b) {
  const pa = path.resolve(a);
  const pb = path.resolve(b);
  return pa === pb || pa.startsWith(pb + path.sep) || pb.startsWith(pa + path.sep);
}

/**
 * 校验项目全部目录字段严格位于 baseDir 内：
 * 拒绝 '.'、userData 本身、绝对路径、..、symlink/junction 以及原件目录与可写目录重叠。
 */
function assertProjectDirsSafe(proj, baseDir, opts) {
  const p = proj || {};
  const base = path.resolve(baseDir || paths.context().baseDir || '');
  const confirmed = (opts && opts.confirmedDirs) || new Set();
  const required = new Set((opts && Array.isArray(opts.requiredKeys)) ? opts.requiredKeys : []);
  const errors = [];
  const resolvedMap = {};

  for (const key of PROJECT_DIR_KEYS) {
    const val = p[key];
    if (val === undefined || val === null || !String(val).trim()) {
      if (required.has(key)) errors.push(`${key} 不能为空`);
      continue;
    }
    const s = String(val).trim();
    if (/[\u0000-\u001f\u007f]/.test(s)) {
      errors.push(`${key} 包含非法控制字符`);
      continue;
    }
    const isAbs = path.isAbsolute(s) || /^[a-zA-Z]:/.test(s) || /^(\\\\|\/\/)/.test(s);
    if (isAbs && !confirmed.has(s)) {
      errors.push(`${key} 不允许使用未确认的绝对路径`);
      continue;
    }
    const norm = s.replace(/\\/g, '/');
    if (norm === '.' || norm === './' || norm.split('/').some(seg => seg === '..')) {
      errors.push(`${key} 不允许为 "." 或包含 ..`);
      continue;
    }
    const resolved = path.resolve(base, s);
    if (resolved === base) {
      errors.push(`${key} 不允许直接指向数据根目录本身`);
      continue;
    }
    if (!bridge.isWithinRealRoots(resolved, [base])) {
      errors.push(`${key} 超出项目基准目录或包含符号链接/联接`);
      continue;
    }
    resolvedMap[key] = resolved;
  }

  if (resolvedMap.sourceDir) {
    for (const wk of ['outputDir', 'handoffDir', 'pendingDir']) {
      if (resolvedMap[wk] && pathsOverlap(resolvedMap.sourceDir, resolvedMap[wk])) {
        errors.push(`sourceDir 与 ${wk} 不允许重叠`);
      }
    }
  }
  if (resolvedMap.root) {
    for (const ck of ['sourceDir', 'outputDir', 'handoffDir', 'pendingDir']) {
      if (resolvedMap[ck] && !resolvedMap[ck].startsWith(resolvedMap.root + path.sep)) {
        errors.push(`${ck} 必须位于项目 root 目录内`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/** 校验交接写入目录安全且非空（三路交接/派发/回收统一调用） */
function assertHandoffDirSafe(proj, baseDir, opts) {
  const p = proj || {};
  const base = path.resolve(baseDir || paths.context().baseDir || '');
  const res = assertProjectDirsSafe(p, base, Object.assign({}, opts, { requiredKeys: ['handoffDir'] }));
  const raw = p.handoffDir != null ? String(p.handoffDir).trim() : '';
  if (raw && path.resolve(base, raw) === base) {
    res.errors.push('handoffDir 不允许直接指向数据根目录本身');
    res.ok = false;
  }
  return res;
}

function loadProjects() {
  return config.loadProjects(paths.context().files.projects);
}

function saveProjects(p) {
  config.saveProjects(paths.context().files.projects, p);
}

function loadMembers() {
  const defaults = config.readJSON(
    path.join(paths.context().appDir, 'config', 'members.default.json'), {});
  const def = {};
  for (const k of Object.keys(defaults)) {
    if (k.charAt(0) !== '_') def[k] = defaults[k];
  }
  return config.loadMembers(paths.context().files.agents, def);
}

function saveMembers(m, deleted, opts) {
  config.saveMembers(paths.context().files.agents, m, deleted, opts);
}

function loadDeletedMembers() {
  return config.loadDeletedMemberNames(paths.context().files.agents);
}

function ensureDirs() {
  const ctx = paths.context();
  const base = ctx.baseDir;
  const projects = loadProjects();
  for (const p of projects.projects || []) {
    const check = assertProjectDirsSafe(p, base);
    if (!check.ok) {
      logger.record('目录校验失败', (p.name || p.id) + '：' + check.errors.join('；'), { level: logger.LEVEL.WARN });
      continue;
    }
    for (const d of [p.sourceDir, p.outputDir, p.handoffDir, p.pendingDir]) {
      if (!d) continue;
      try {
        fs.mkdirSync(path.resolve(base, d), { recursive: true });
      } catch (e) {
        logger.record('目录创建失败', d + '：' + e.message, { level: logger.LEVEL.ERROR });
      }
    }
  }
}

function createProject(spec) {
  const s = spec || {};
  const vn = validateProjectName(s.name);
  if (!vn.ok) return { ok: false, error: vn.error };
  const projects = loadProjects();
  const id = s.id || ('proj-' + Date.now().toString(36));
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(id))) {
    return { ok: false, error: '项目 ID 仅支持字母、数字、下划线和连字符' };
  }
  if (projects.projects.some(p => p.id === id)) {
    return { ok: false, error: '项目 ID 已存在：' + id };
  }
  const root = 'projects/' + vn.name;
  const proj = {
    id: id,
    name: vn.name,
    root: root,
    sourceDir: root + '/01_原件_只读',
    outputDir: root + '/02_输出_可写',
    handoffDir: root + '/03_交接记录',
    pendingDir: root + '/04_待确认',
    standards: Array.isArray(s.standards) ? s.standards.map(String) : [],
    description: String(s.description || '').slice(0, 500),
    archived: false,
    archivedAt: null,
    disabledMembers: [],
    lastTaskSeq: 0,
    updatedAt: Date.now(),
    tasks: []
  };
  const base = paths.context().baseDir;
  const dirCheck = assertProjectDirsSafe(proj, base);
  if (!dirCheck.ok) {
    return { ok: false, error: '项目目录校验失败：' + dirCheck.errors.join('；') };
  }
  projects.projects.push(proj);
  projects.currentProjectId = id;
  saveProjects(projects);
  for (const d of [proj.sourceDir, proj.outputDir, proj.handoffDir, proj.pendingDir]) {
    try { fs.mkdirSync(path.resolve(base, d), { recursive: true }); } catch (e) { /* ignore */ }
  }
  logger.record('新建项目', vn.name, { projectId: id, level: logger.LEVEL.ACTION });
  return { ok: true, project: proj };
}

function isMemberEnabledInProject(proj, memberName, memberObj) {
  if (!proj || (!memberName && !memberObj)) return true;
  if (memberObj) return !memberRegistry.isMemberDisabledInProject(proj, memberObj);
  return !memberRegistry.isMemberDisabledInProject(proj, memberName, loadMembers());
}

function renameProject(projectId, newName) {
  const vn = validateProjectName(newName);
  if (!vn.ok) return { ok: false, error: vn.error };
  const projects = loadProjects();
  const proj = findProject(projects, projectId);
  if (!proj) return { ok: false, error: '项目不存在' };
  const oldName = proj.name;
  proj.name = vn.name;
  proj.updatedAt = Date.now();
  saveProjects(projects);
  logger.record('重命名项目', oldName + ' → ' + vn.name, { projectId, level: logger.LEVEL.ACTION });
  return { ok: true, project: proj };
}

function setProjectArchived(projectId, archived) {
  const projects = loadProjects();
  const proj = findProject(projects, projectId);
  if (!proj) return { ok: false, error: '项目不存在' };
  const flag = archived === true;
  proj.archived = flag;
  proj.archivedAt = flag ? Date.now() : null;
  proj.updatedAt = Date.now();
  if (flag && projects.currentProjectId === projectId) {
    const next = (projects.projects || []).find(p => p.id !== projectId && !p.archived);
    projects.currentProjectId = next ? next.id : null;
  } else if (!flag && !projects.currentProjectId) {
    projects.currentProjectId = projectId;
  }
  saveProjects(projects);
  logger.record(flag ? '归档项目' : '恢复项目', proj.name, { projectId, level: logger.LEVEL.ACTION });
  return { ok: true, project: proj, currentProjectId: projects.currentProjectId || null };
}

function setProjectMemberEnabled(projectId, memberName, enabled) {
  const projects = loadProjects();
  const proj = findProject(projects, projectId);
  if (!proj) return { ok: false, error: '项目不存在' };
  const name = String(memberName || '').trim();
  if (!name) return { ok: false, error: '成员名称不能为空' };
  const set = new Set(Array.isArray(proj.disabledMembers) ? proj.disabledMembers : []);
  if (enabled === false) set.add(name);
  else set.delete(name);
  proj.disabledMembers = Array.from(set);
  proj.updatedAt = Date.now();
  saveProjects(projects);
  logger.record(enabled === false ? '本项目停用成员' : '本项目启用成员', proj.name + ' · ' + name, { projectId, member: name, level: logger.LEVEL.ACTION });
  return { ok: true, project: proj, disabledMembers: proj.disabledMembers };
}

function findProject(projects, projectId) {
  return (projects.projects || []).find(p => p.id === projectId) || null;
}

function deleteProject(projectId) {
  const projects = loadProjects();
  const idx = (projects.projects || []).findIndex(p => p.id === projectId);
  if (idx < 0) return { ok: false, error: '项目不存在' };
  const proj = projects.projects[idx];
  projects.projects.splice(idx, 1);
  if (projects.currentProjectId === projectId) {
    const next = (projects.projects || []).find(p => !p.archived);
    projects.currentProjectId = next ? next.id : null;
  }
  saveProjects(projects);
  logger.record('删除项目', proj.name, { projectId, level: logger.LEVEL.ACTION });
  return { ok: true };
}

module.exports = {
  PROJECT_DIR_KEYS,
  validateProjectName,
  assertProjectDirsSafe,
  assertHandoffDirSafe,
  isMemberEnabledInProject,
  renameProject,
  setProjectArchived,
  setProjectMemberEnabled,
  loadProjects, saveProjects, loadMembers, saveMembers, loadDeletedMembers,
  ensureDirs, createProject, findProject, deleteProject
};
