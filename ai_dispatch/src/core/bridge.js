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

function hasSymlinkComponent(targetPath, rootPath) {
  const absRoot = path.resolve(rootPath);
  const absTarget = path.resolve(targetPath);
  if (absTarget !== absRoot && !absTarget.startsWith(absRoot + path.sep)) return true;
  let cur = absTarget;
  while (cur.length >= absRoot.length) {
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) return true;
    } catch (e) { /* 尚不存在的尾段允许继续向上检查 */ }
    if (cur === absRoot) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

function nearestExistingRealpath(p) {
  let cur = path.resolve(p);
  while (true) {
    if (fs.existsSync(cur)) {
      return fs.realpathSync(cur);
    }
    const parent = path.dirname(cur);
    if (parent === cur) return cur;
    cur = parent;
  }
}

/** 校验目标路径（含 realpath 与符号链接/junction 组件检查）严格落在 allowedRoots 内 */
function isWithinRealRoots(targetPath, roots) {
  const t = path.resolve(targetPath);
  for (const r of roots) {
    const absRoot = path.resolve(r);
    if (t !== absRoot && !t.startsWith(absRoot + path.sep)) continue;
    if (hasSymlinkComponent(t, absRoot)) return false;
    try {
      const realRoot = nearestExistingRealpath(absRoot);
      const realTarget = nearestExistingRealpath(t);
      if (realTarget === realRoot || realTarget.startsWith(realRoot + path.sep)) {
        return true;
      }
    } catch (e) {
      return false;
    }
  }
  return false;
}

/** 判断目标路径是否落在允许写入的根目录内 */
function isWritable(project, targetPath) {
  return isWithinRealRoots(targetPath, writableRoots(project));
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

/** 断言可读：必须落在项目根目录内（含 realpath 与符号链接复查） */
function assertReadable(project, targetPath) {
  const root = resolveProjectDir(project.root);
  if (!root || !isWithinRealRoots(targetPath, [root])) {
    throw new PermissionError('只允许访问项目目录内的文件');
  }
  return path.resolve(targetPath);
}

/** 列出目录内容（只读；传入 project 时强制校验目录边界） */
function listDir(projectOrDir, maybeDir) {
  let dirPath = projectOrDir;
  if (maybeDir !== undefined && projectOrDir && typeof projectOrDir === 'object') {
    dirPath = assertReadable(projectOrDir, maybeDir);
  }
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
 * 校验客户端可执行文件路径：仅允许本地绝对路径 .exe，拒绝 UNC、相对路径、脚本与快捷方式。
 */
function validateClientExePath(clientPath) {
  const raw = String(clientPath || '').trim();
  if (!raw) return { ok: false, error: '客户端路径不能为空' };
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, error: '客户端路径包含非法控制字符' };
  const resolved = resolveClientPath(raw);
  if (!resolved) return { ok: false, error: '客户端路径无法解析' };
  if (/^(\\\\|\/\/)/.test(resolved)) return { ok: false, error: '不允许启动 UNC 网络路径' };
  if (!path.isAbsolute(resolved)) return { ok: false, error: '客户端路径必须是绝对路径' };
  if (raw.split(/[\\/]+/).some(seg => seg === '..')) return { ok: false, error: '客户端路径不允许包含 ..' };
  if (path.extname(resolved).toLowerCase() !== '.exe') {
    return { ok: false, error: '仅允许启动本地 .exe 可执行文件' };
  }
  return { ok: true, resolved };
}

/**
 * 启动外部客户端。
 * 注意：进程启动成功 ≠ 接口连接成功，调用方必须另行验证连接状态。
 */
function launchClient(clientPath) {
  const v = validateClientExePath(clientPath);
  if (!v.ok) return { ok: false, error: v.error };
  const resolved = v.resolved;
  if (!fs.existsSync(resolved)) {
    return { ok: false, error: '未找到客户端可执行文件，请在设置中更正路径' };
  }
  try {
    const real = fs.realpathSync(resolved);
    if (/^(\\\\|\/\/)/.test(real)) return { ok: false, error: '不允许启动指向 UNC 路径的客户端' };
    if (path.extname(real).toLowerCase() !== '.exe') return { ok: false, error: '仅允许启动真实类型为 .exe 的可执行文件' };
    const st = fs.statSync(real);
    if (!st.isFile()) return { ok: false, error: '客户端路径不是有效文件' };
    const child = spawn(real, [], { detached: true, stdio: 'ignore' });
    child.on('error', () => { /* 防止异步 spawn error 触发未捕获异常 */ });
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
  writableRoots, isWritable, assertWritable, assertReadable, isWithinRealRoots,
  listDir, writeFile, readFile,
  validateClientExePath, launchClient, systemInfo, detectClients,
  resolveProjectDir, resolveClientPath, resolveUserDataDir, expandPath
};
