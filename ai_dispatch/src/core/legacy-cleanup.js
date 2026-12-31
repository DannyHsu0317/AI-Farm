// 升级清理：移除旧版 AI Farm 本地只读监控的 Windows 开机自启项
// （启动目录 AIFarmMonitor.vbs 与计划任务 AIFarmMonitor）
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const LEGACY_TASK_NAME = 'AIFarmMonitor';
const LEGACY_VBS_NAME = 'AIFarmMonitor.vbs';
const MARKER_FILENAME = '.legacy-monitor-autostart-cleaned.json';
const ACCESS_DENIED_RE = /access is denied|拒绝访问|权限/i;
const NOT_FOUND_RE = /cannot find the file|cannot find the path|system cannot find|找不到指定的文件|找不到指定的路径|does not exist|不存在/i;

function defaultStartupDir(env) {
  const e = env || process.env;
  const appData = e.APPDATA || (e.USERPROFILE ? path.join(e.USERPROFILE, 'AppData', 'Roaming') : '');
  if (!appData) return '';
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

function errorText(err) {
  if (!err) return '';
  const parts = [];
  if (err.stderr) parts.push(Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : String(err.stderr));
  if (err.stdout) parts.push(Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : String(err.stdout));
  if (err.message) parts.push(String(err.message));
  return parts.join(' ').trim();
}

function cleanupLegacyMonitorAutostart(opts) {
  const o = opts || {};
  const platform = o.platform || process.platform;
  if (platform !== 'win32') {
    return {
      ok: true,
      skipped: true,
      reason: 'non-win32',
      vbsPath: '',
      vbsStatus: 'skipped',
      vbsError: '',
      taskName: LEGACY_TASK_NAME,
      taskStatus: 'skipped',
      taskError: ''
    };
  }

  const execFn = typeof o.execFileSync === 'function' ? o.execFileSync : execFileSync;
  const startupDir = o.startupDir !== undefined ? String(o.startupDir) : defaultStartupDir(o.env);
  const vbsPath = startupDir ? path.join(startupDir, LEGACY_VBS_NAME) : '';
  const userDataDir = o.userDataDir ? String(o.userDataDir) : '';
  const markerPath = userDataDir ? path.join(userDataDir, 'data', MARKER_FILENAME) : '';

  const vbsExists = Boolean(vbsPath && fs.existsSync(vbsPath));
  if (!o.force && markerPath && fs.existsSync(markerPath) && !vbsExists) {
    return {
      ok: true,
      skipped: true,
      reason: 'already_cleaned',
      vbsPath,
      vbsStatus: 'not_found',
      vbsError: '',
      taskName: LEGACY_TASK_NAME,
      taskStatus: 'skipped',
      taskError: ''
    };
  }

  // Step A: 移除旧启动目录 AIFarmMonitor.vbs
  let vbsStatus = 'not_found';
  let vbsError = '';
  if (vbsExists) {
    try {
      fs.unlinkSync(vbsPath);
      vbsStatus = 'removed';
    } catch (err) {
      vbsStatus = 'error';
      vbsError = String((err && err.message) || err);
    }
  }

  // Step B: 注销旧计划任务 AIFarmMonitor
  let taskStatus = 'not_found';
  let taskError = '';
  const execOpts = { encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: 5000 };
  let taskFound = false;
  try {
    execFn('schtasks.exe', ['/Query', '/TN', LEGACY_TASK_NAME], execOpts);
    taskFound = true;
  } catch (err) {
    const msg = errorText(err);
    if (ACCESS_DENIED_RE.test(msg)) {
      taskStatus = 'permission_denied';
      taskError = msg || '拒绝访问';
    } else if (NOT_FOUND_RE.test(msg)) {
      taskStatus = 'not_found';
    } else {
      taskStatus = 'error';
      taskError = msg || '查询计划任务失败';
    }
  }

  if (taskFound) {
    try {
      execFn('schtasks.exe', ['/Delete', '/TN', LEGACY_TASK_NAME, '/F'], execOpts);
      taskStatus = 'removed';
    } catch (err) {
      const msg = errorText(err);
      if (ACCESS_DENIED_RE.test(msg)) {
        taskStatus = 'permission_denied';
        taskError = msg || '拒绝访问';
      } else {
        taskStatus = 'error';
        taskError = msg || '删除计划任务失败';
      }
    }
  }

  // Step C: 仅当启动项与计划任务都已清理/确认不存在时写幂等标记；权限不足或异常时留待下次重试
  const vbsOk = vbsStatus === 'removed' || vbsStatus === 'not_found';
  const taskOk = taskStatus === 'removed' || taskStatus === 'not_found';
  const ok = vbsOk && taskOk;
  if (ok && markerPath) {
    try {
      fs.mkdirSync(path.dirname(markerPath), { recursive: true });
      fs.writeFileSync(markerPath, JSON.stringify({
        version: 1,
        cleanedAt: new Date().toISOString(),
        vbsStatus,
        taskStatus
      }, null, 2), 'utf8');
    } catch (e) { /* 标记写入失败不影响启动 */ }
  }

  return {
    ok,
    skipped: false,
    vbsPath,
    vbsStatus,
    vbsError,
    taskName: LEGACY_TASK_NAME,
    taskStatus,
    taskError
  };
}

function logLegacyCleanupResult(cleanupRes, recordFn, levels) {
  if (!cleanupRes || cleanupRes.skipped || typeof recordFn !== 'function') return null;
  const warnLevel = levels && levels.WARN !== undefined ? levels.WARN : 'warn';
  const infoLevel = levels && levels.INFO !== undefined ? levels.INFO : 'info';
  if (!cleanupRes.ok) {
    const details = [];
    if (cleanupRes.vbsError) details.push(`vbsError=${cleanupRes.vbsError}`);
    if (cleanupRes.taskError) details.push(`taskError=${cleanupRes.taskError}`);
    const errSuffix = details.length ? `, ${details.join(', ').replace(/\s+/g, ' ').slice(0, 160)}` : '';
    recordFn('升级清理', `旧本地监控自启项未完全清理（vbs=${cleanupRes.vbsStatus}, task=${cleanupRes.taskStatus}${errSuffix}），可手动执行：schtasks /Delete /TN ${LEGACY_TASK_NAME} /F`, { level: warnLevel });
    return 'WARN';
  }
  if (cleanupRes.vbsStatus === 'removed' || cleanupRes.taskStatus === 'removed') {
    recordFn('升级清理', `已清理旧本地监控自启项（vbs=${cleanupRes.vbsStatus}, task=${cleanupRes.taskStatus}）`, { level: infoLevel });
    return 'INFO';
  }
  return null;
}

module.exports = {
  LEGACY_TASK_NAME,
  LEGACY_VBS_NAME,
  MARKER_FILENAME,
  defaultStartupDir,
  cleanupLegacyMonitorAutostart,
  logLegacyCleanupResult
};
