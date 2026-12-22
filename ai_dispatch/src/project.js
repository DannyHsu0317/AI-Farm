// 项目管理：项目载入、目录骨架创建、任务集合操作
'use strict';

const fs = require('fs');
const path = require('path');

const config = require('./core/config');
const paths = require('./paths');
const logger = require('./core/logger');

/** 载入全部项目 */
function loadProjects() {
  return config.loadProjects(paths.context().files.projects);
}

/** 保存全部项目 */
function saveProjects(p) {
  config.saveProjects(paths.context().files.projects, p);
}

/** 载入成员集合（标准化结构，并用默认配置补齐缺失字段） */
function loadMembers() {
  const defaults = config.readJSON(
    path.join(paths.context().appDir, 'config', 'members.default.json'), {});
  // 去掉说明字段
  const def = {};
  for (const k of Object.keys(defaults)) {
    if (k.charAt(0) !== '_') def[k] = defaults[k];
  }
  return config.loadMembers(paths.context().files.agents, def);
}

/** 保存成员集合（可传入被删除的默认成员名，防止升级逻辑把它们补回） */
function saveMembers(m, deleted) {
  config.saveMembers(paths.context().files.agents, m, deleted);
}

/** 读取用户主动删除的成员名 */
function loadDeletedMembers() {
  return config.loadDeletedMemberNames(paths.context().files.agents);
}

/**
 * 创建项目目录骨架。
 * 原件目录与输出目录在项目根下，四类目录由配置定义。
 */
function ensureDirs() {
  const ctx = paths.context();
  const base = ctx.baseDir;
  const projects = loadProjects();
  for (const p of projects.projects || []) {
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

/**
 * 新建项目。
 * 项目 ID 用时间戳 + 名称派生，避免与既有项目冲突。
 */
function createProject(spec) {
  const s = spec || {};
  if (!s.name) return { ok: false, error: '项目名称不能为空' };
  const projects = loadProjects();
  const id = s.id || ('proj-' + Date.now().toString(36));
  if (projects.projects.some(p => p.id === id)) {
    return { ok: false, error: '项目 ID 已存在：' + id };
  }
  const root = 'projects/' + s.name;
  const proj = {
    id: id,
    name: s.name,
    root: root,
    sourceDir: root + '/01_原件_只读',
    outputDir: root + '/02_输出_可写',
    handoffDir: root + '/03_交接记录',
    pendingDir: root + '/04_待确认',
    standards: s.standards || [],
    description: s.description || '',
    tasks: []
  };
  projects.projects.push(proj);
  saveProjects(projects);
  const base = paths.context().baseDir;
  for (const d of [proj.sourceDir, proj.outputDir, proj.handoffDir, proj.pendingDir]) {
    try { fs.mkdirSync(path.resolve(base, d), { recursive: true }); } catch (e) { /* 忽略 */ }
  }
  logger.record('新建项目', s.name, { projectId: id, level: logger.LEVEL.ACTION });
  return { ok: true, project: proj };
}

/** 按 id 查找项目 */
function findProject(projects, projectId) {
  return (projects.projects || []).find(p => p.id === projectId) || null;
}

/** 删除项目（只删目录，保留任务记录在历史中） */
function deleteProject(projectId) {
  const projects = loadProjects();
  const idx = (projects.projects || []).findIndex(p => p.id === projectId);
  if (idx < 0) return { ok: false, error: '项目不存在' };
  const proj = projects.projects[idx];
  projects.projects.splice(idx, 1);
  saveProjects(projects);
  logger.record('删除项目', proj.name, { projectId, level: logger.LEVEL.ACTION });
  return { ok: true };
}

module.exports = {
  loadProjects, saveProjects, loadMembers, saveMembers, loadDeletedMembers,
  ensureDirs, createProject, findProject, deleteProject
};
