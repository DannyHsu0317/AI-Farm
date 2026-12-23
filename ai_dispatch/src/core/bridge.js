// Windows 本机能力接口（Native Bridge）
//
// 集中封装调度台对 Windows 本机的所有操作：文件读写、目录打开、客户端启动、
// 系统信息查询。所有路径都经过权限边界校验，外部调用一律经过本模块，
// 渲染进程不得直接触碰文件系统。
//
// 权限边界（硬约束）：
//   可读 —— 项目根目录以内
//   可写 —— 仅 02_输出_可写 / 03_交接记录 / 04_待确认 三个目录
//   禁入 —— MES / PLC / 设备控制网络 / 公司邮箱（不在本模块提供任何入口）
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const { expandPath } = require('./config');
const paths = require('../paths');

/** 权限边界判定 */
class PermissionError extends Error {
  constructor(msg) { super(msg); this.name = 'PermissionError'; this.code = 'EACCES'; }
}

/**
 * 把项目里配置的相对目录解析为绝对路径。
 * 基准目录取 paths 上下文里的 baseDir（安装版是用户数据目录），
 * 未初始化时退回当前工作目录，保证纯 Node 单元测试可直接调用。
 */
function resolveProjectDir(dir) {
  if (!dir) return '';
  return path.resolve(paths.context().baseDir || '', dir);
}

/** 展开客户端路径里的占位符（${HOME} 等），不改变配置里保存的原始值 */
function resolveClientPath(clientPath) {
  const ctx = paths.context();
  return expandPath(clientPath, {
    appDir: ctx.appDir || '',
    userDataDir: ctx.userDataDir || '',
    env: process.env
  });
}

/**
 * 可写根目录集合：输出 / 交接记录 / 待确认。
 * 原件目录（01_原件_只读）不在其中，写入会被拒绝。
 */
function writableRoots(project) {
  return [
    resolveProjectDir(project.outputDir),
    resolveProjectDir(project.handoffDir),
    resolveProjectDir(project.pendingDir)
  ].filter(Boolean);
}

/** 判断目标路径是否落在允许写入的根目录内 */
function isWritable(project, targetPath) {
  const t = path.resolve(targetPath);
  return writableRoots(project).some(r => t === r || t.startsWith(r + path.sep));
}

/** 断言可写，否则抛 PermissionError */
function assertWritable(project, targetPath) {
  if (!isWritable(project, targetPath)) {
    throw new PermissionError(
      '只允许写入输出目录（02_输出_可写 / 03_交接记录 / 04_待确认），原件目录只读'
    );
  }
  return path.resolve(targetPath);
}

/** 断言可读：必须落在项目根目录内 */
function assertReadable(project, targetPath) {
  const root = resolveProjectDir(project.root);
  const t = path.resolve(targetPath);
  if (t !== root && !t.startsWith(root + path.sep)) {
    throw new PermissionError('只允许访问项目目录内的文件');
  }
  return t;
}

/** 列出目录内容（只读） */
function listDir(dirPath) {
  try {
    if (!fs.existsSync(dirPath)) return [];
    return fs.readdirSync(dirPath).map(name => {
      const st = fs.statSync(path.join(dirPath, name));
      return { name, size: st.size, mtime: st.mtimeMs, dir: st.isDirectory() };
    }).sort((a, b) => a.name.localeCompare(b.name));
  } catch (e) {
    return [];
  }
}

/** 写文件（受权限边界约束） */
function writeFile(project, targetPath, content) {
  const target = assertWritable(project, targetPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content || '', 'utf8');
  return target;
}

/** 读文件（受权限边界约束） */
function readFile(project, targetPath) {
  const target = assertReadable(project, targetPath);
  return fs.readFileSync(target, 'utf8');
}

/**
 * 启动外部客户端。
 * 注意：进程启动成功 ≠ 接口连接成功，调用方必须另行验证连接状态。
 */
function launchClient(clientPath) {
  const resolved = resolveClientPath(clientPath);
  if (!resolved || !fs.existsSync(resolved)) {
    return { ok: false, error: '未找到客户端可执行文件，请在设置中更正路径' };
  }
  try {
    const child = spawn(resolved, [], { detached: true, stdio: 'ignore' });
    child.unref();
    return { ok: true, note: '已启动客户端进程；连接是否成功需另行验证' };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

/**
 * 解析用户数据目录（去 Electron 依赖）：
 *   1. 优先读取环境变量 AI_FARM_DATA_DIR
 *   2. Electron 环境下保持原行为（app.getPath('userData')）
 *   3. 缺省回退到当前工作目录下的 data/
 */
function resolveUserDataDir() {
  const envDir = String(process.env.AI_FARM_DATA_DIR || '').trim();
  if (envDir) return path.resolve(envDir);
  if (process.versions && process.versions.electron) {
    try {
      const electron = require('electron');
      if (electron && electron.app && typeof electron.app.getPath === 'function') {
        return electron.app.getPath('userData');
      }
    } catch (e) { /* 回退到默认目录 */ }
  }
  return path.resolve(process.cwd(), 'data');
}

/** 系统信息（用于设置页展示运行环境） */
function systemInfo() {
  return {
    platform: process.platform,
    arch: process.arch,
    hostname: os.hostname(),
    release: os.release(),
    totalMemMB: Math.round(os.totalmem() / 1024 / 1024),
    freeMemMB: Math.round(os.freemem() / 1024 / 1024),
    cpus: os.cpus().length,
    userDataDir: resolveUserDataDir(),
    homeDir: os.homedir(),
    tempDir: os.tmpdir(),
    cwd: process.cwd()
  };
}

/**
 * 可能的用户目录列表：当前用户目录 + 其它盘符上同名的用户目录。
 * 有些机器把用户目录整体迁移到了 D 盘（LOCALAPPDATA 仍指向 C 盘），
 * 只查 os.homedir() 会漏掉实际安装的客户端。
 */
function candidateUserDirs() {
  const home = os.homedir();
  const list = [home];
  const userName = path.basename(home);
  if (userName) {
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const d = letter + ':\\Users\\' + userName;
      if (d.toLowerCase() !== home.toLowerCase() && fs.existsSync(d)) list.push(d);
    }
  }
  return list;
}

/** 在 Gemini 安装目录下找版本号最大的 Gemini.exe */
function findGemini(local) {
  const base = path.join(local, 'Google', 'Gemini');
  try {
    for (const v of fs.readdirSync(base).sort().reverse()) {
      const p = path.join(base, v, 'Gemini.exe');
      if (fs.existsSync(p)) return p;
    }
  } catch (e) { /* 目录不存在 */ }
  return '';
}

/**
 * 探测常见 AI 客户端的安装位置。
 * 只返回真实存在的路径，不猜测不存在的路径。
 */
function detectClients() {
  const found = {};
  for (const home of candidateUserDirs()) {
    const local = path.join(home, 'AppData', 'Local');
    const programs = path.join(local, 'Programs');
    const candidates = {
      WorkBuddy: [
        path.join(programs, 'WorkBuddy', 'WorkBuddy.exe'),
        path.join(programs, 'WorkBuddyAI', 'WorkBuddyAI.exe')
      ],
      Antigravity: [
        path.join(programs, 'antigravity', 'Antigravity.exe')
      ],
      Gemini: [findGemini(local)].filter(Boolean),
      豆包: [
        path.join(programs, 'Doubao', 'Doubao.exe'),
        path.join(local, 'Doubao', 'Doubao.exe')
      ]
    };
    for (const name of Object.keys(candidates)) {
      if (found[name]) continue;
      for (const p of candidates[name]) {
        if (fs.existsSync(p)) { found[name] = p; break; }
      }
    }
  }
  return found;
}

module.exports = {
  PermissionError,
  writableRoots, isWritable, assertWritable, assertReadable,
  listDir, writeFile, readFile,
  launchClient, systemInfo, detectClients,
  resolveProjectDir, resolveClientPath, resolveUserDataDir, expandPath
};
