// 路径与数据目录解析
//
// 职责：
//   1. 统一管理程序目录、数据目录、配置文件位置
//   2. 展开配置里的路径占位符（${APP} / ${USERDATA} / ${HOME} 等）
//   3. 提供项目目录的解析工具
'use strict';

const path = require('path');

const ctx = {
  appDir: '',
  baseDir: '',
  userDataDir: '',
  dataDir: '',
  files: {}
};

/** 初始化路径上下文（由主进程在启动时调用） */
function init(o) {
  Object.assign(ctx, o || {});
  return ctx;
}

/** 取上下文 */
function context() { return ctx; }

/** 展开路径占位符 */
function expand(p) {
  if (!p || typeof p !== 'string') return '';
  const env = process.env;
  const map = {
    APP: ctx.appDir,
    USERDATA: ctx.userDataDir,
    DATADIR: ctx.dataDir,
    HOME: env.USERPROFILE || env.HOME || '',
    TEMP: env.TEMP || env.TMP || '',
    APPDATA: env.APPDATA || ''
  };
  return p.replace(/\$\{(\w+)\}/g, (m, key) => (map[key] !== undefined ? map[key] : m));
}

/** 解析项目内的相对路径为绝对路径 */
function resolveIn(baseDir, rel) {
  return path.resolve(baseDir, rel || '.');
}

/** 把绝对路径转成相对 baseDir 的显示形式（给界面看，避免暴露全路径） */
function relative(baseDir, abs) {
  const rel = path.relative(baseDir, abs);
  return rel.startsWith('..') ? abs : rel;
}

module.exports = { init, context, expand, resolveIn, relative };
