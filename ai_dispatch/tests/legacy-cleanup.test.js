// 升级清理旧本地监控自启项（AIFarmMonitor 计划任务 + AIFarmMonitor.vbs）单元测试
// 全程使用 os.tmpdir() 与 mock execFileSync，绝不触碰真实 Startup 目录或计划任务。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  LEGACY_TASK_NAME,
  LEGACY_VBS_NAME,
  MARKER_FILENAME,
  cleanupLegacyMonitorAutostart,
  logLegacyCleanupResult
} = require('../src/core/legacy-cleanup');

let pass = 0;
let fail = 0;

function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  OK  ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra)));
  }
}

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-legacy-cleanup-'));
  const startupDir = path.join(root, 'Startup');
  const userDataDir = path.join(root, 'userData');
  fs.mkdirSync(startupDir, { recursive: true });
  fs.mkdirSync(path.join(userDataDir, 'data'), { recursive: true });
  return { root, startupDir, userDataDir, vbsPath: path.join(startupDir, LEGACY_VBS_NAME), markerPath: path.join(userDataDir, 'data', MARKER_FILENAME) };
}

function rmSafe(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

// 1. 删除存在的 vbs + 注销存在的计划任务 + 写幂等标记
{
  const env = makeTempEnv();
  try {
    fs.writeFileSync(env.vbsPath, 'Set sh = CreateObject("WScript.Shell")\n', 'utf8');
    const calls = [];
    const mockExec = (cmd, args) => {
      calls.push([cmd, args]);
      return 'OK';
    };
    const res = cleanupLegacyMonitorAutostart({
      platform: 'win32',
      startupDir: env.startupDir,
      userDataDir: env.userDataDir,
      execFileSync: mockExec
    });
    check('存在旧 vbs 与计划任务时均被清理并写幂等标记',
      res.ok === true &&
      res.skipped === false &&
      res.vbsStatus === 'removed' &&
      res.taskStatus === 'removed' &&
      !fs.existsSync(env.vbsPath) &&
      fs.existsSync(env.markerPath) &&
      calls.length === 2 &&
      calls[0][1].join(' ') === `/Query /TN ${LEGACY_TASK_NAME}` &&
      calls[1][1].join(' ') === `/Delete /TN ${LEGACY_TASK_NAME} /F`,
      { res, calls });

    // 2. 已有标记且无 vbs 时跳过 schtasks
    const calls2 = [];
    const res2 = cleanupLegacyMonitorAutostart({
      platform: 'win32',
      startupDir: env.startupDir,
      userDataDir: env.userDataDir,
      execFileSync: (cmd, args) => { calls2.push([cmd, args]); return ''; }
    });
    check('已存在幂等标记且无 vbs 时跳过 schtasks 调用',
      res2.ok === true && res2.skipped === true && res2.reason === 'already_cleaned' && calls2.length === 0,
      { res2, calls2 });

    // 3. 即使已有标记，若 vbs 重新出现仍会删除
    fs.writeFileSync(env.vbsPath, 'reappeared', 'utf8');
    const res3 = cleanupLegacyMonitorAutostart({
      platform: 'win32',
      startupDir: env.startupDir,
      userDataDir: env.userDataDir,
      execFileSync: () => {
        const e = new Error('ERROR: The system cannot find the file specified.');
        e.status = 1;
        throw e;
      }
    });
    check('已有标记但 vbs 重新出现时仍执行清理',
      res3.ok === true && res3.vbsStatus === 'removed' && res3.taskStatus === 'not_found' && !fs.existsSync(env.vbsPath),
      res3);
  } finally {
    rmSafe(env.root);
  }
}

// 4. 两者均不存在时记录 not_found 并写标记
{
  const env = makeTempEnv();
  try {
    const res = cleanupLegacyMonitorAutostart({
      platform: 'win32',
      startupDir: env.startupDir,
      userDataDir: env.userDataDir,
      execFileSync: () => {
        const e = new Error('系统找不到指定的文件。');
        e.status = 1;
        throw e;
      }
    });
    check('vbs 与计划任务均不存在时返回 ok/not_found 并写标记',
      res.ok === true && res.vbsStatus === 'not_found' && res.taskStatus === 'not_found' && fs.existsSync(env.markerPath),
      res);
  } finally {
    rmSafe(env.root);
  }
}

// 5. 拒绝访问时返回 permission_denied 且不写标记（留待下次提权启动重试），同时仍移除 vbs
{
  const env = makeTempEnv();
  try {
    fs.writeFileSync(env.vbsPath, 'legacy', 'utf8');
    const res = cleanupLegacyMonitorAutostart({
      platform: 'win32',
      startupDir: env.startupDir,
      userDataDir: env.userDataDir,
      execFileSync: (cmd, args) => {
        if (args[0] === '/Query') return 'OK';
        const e = new Error('ERROR: Access is denied.');
        e.stderr = '拒绝访问';
        e.status = 1;
        throw e;
      }
    });
    check('计划任务删除拒绝访问时不写标记以便重试，且仍删除 vbs',
      res.ok === false && res.vbsStatus === 'removed' && res.taskStatus === 'permission_denied' &&
      !fs.existsSync(env.vbsPath) && !fs.existsSync(env.markerPath),
      res);
  } finally {
    rmSafe(env.root);
  }
}

// 5b. schtasks /Query 返回 status=1 但为通用错误或空错误时，必须标 error 且不写标记
{
  const env = makeTempEnv();
  try {
    const resGeneric = cleanupLegacyMonitorAutostart({
      platform: 'win32',
      startupDir: env.startupDir,
      userDataDir: env.userDataDir,
      execFileSync: () => {
        const e = new Error('ERROR: The task scheduler service is not running.');
        e.status = 1;
        throw e;
      }
    });
    check('schtasks /Query status=1 通用错误时标 error 且不写标记',
      resGeneric.ok === false && resGeneric.taskStatus === 'error' && !fs.existsSync(env.markerPath),
      resGeneric);

    const resEmpty = cleanupLegacyMonitorAutostart({
      platform: 'win32',
      startupDir: env.startupDir,
      userDataDir: env.userDataDir,
      execFileSync: () => {
        const e = new Error('');
        e.status = 1;
        throw e;
      }
    });
    check('schtasks /Query status=1 空错误时标 error 且不写标记',
      resEmpty.ok === false && resEmpty.taskStatus === 'error' && !fs.existsSync(env.markerPath),
      resEmpty);
  } finally {
    rmSafe(env.root);
  }
}

// 5c. logLegacyCleanupResult 日志级别：部分失败绝不能被 vbs=removed 掩盖为 INFO
{
  const LEVELS = { INFO: 'info', WARN: 'warn' };
  const makeRecorder = () => {
    const logs = [];
    return { logs, record: (tag, msg, opts) => logs.push({ tag, msg, level: opts && opts.level }) };
  };

  const r1 = makeRecorder();
  const ret1 = logLegacyCleanupResult({ ok: false, skipped: false, vbsStatus: 'removed', taskStatus: 'permission_denied', taskError: 'Access denied' }, r1.record, LEVELS);
  check('logLegacyCleanupResult: vbs=removed + task=permission_denied 输出 WARN 而非 INFO',
    ret1 === 'WARN' && r1.logs.length === 1 && r1.logs[0].level === 'warn',
    { ret1, logs: r1.logs });

  const r2 = makeRecorder();
  const ret2 = logLegacyCleanupResult({ ok: false, skipped: false, vbsStatus: 'removed', taskStatus: 'error', taskError: 'service down' }, r2.record, LEVELS);
  check('logLegacyCleanupResult: vbs=removed + task=error 输出 WARN 而非 INFO',
    ret2 === 'WARN' && r2.logs.length === 1 && r2.logs[0].level === 'warn',
    { ret2, logs: r2.logs });

  const r3 = makeRecorder();
  const ret3 = logLegacyCleanupResult({ ok: true, skipped: false, vbsStatus: 'removed', taskStatus: 'removed' }, r3.record, LEVELS);
  check('logLegacyCleanupResult: ok=true 且有清理动作时输出 INFO',
    ret3 === 'INFO' && r3.logs.length === 1 && r3.logs[0].level === 'info',
    { ret3, logs: r3.logs });

  const r4 = makeRecorder();
  const ret4 = logLegacyCleanupResult({ ok: true, skipped: false, vbsStatus: 'not_found', taskStatus: 'not_found' }, r4.record, LEVELS);
  check('logLegacyCleanupResult: 双方均 not_found 时不记录日志',
    ret4 === null && r4.logs.length === 0,
    { ret4, logs: r4.logs });

  const r5 = makeRecorder();
  const ret5 = logLegacyCleanupResult({ ok: true, skipped: true, reason: 'already_cleaned' }, r5.record, LEVELS);
  check('logLegacyCleanupResult: skipped=true 时不记录日志',
    ret5 === null && r5.logs.length === 0,
    { ret5, logs: r5.logs });
}

// 6. 非 win32 平台安全跳过
{
  const calls = [];
  const res = cleanupLegacyMonitorAutostart({
    platform: 'darwin',
    execFileSync: () => { calls.push(1); }
  });
  check('非 Windows 平台安全跳过且不调用 schtasks',
    res.ok === true && res.skipped === true && res.reason === 'non-win32' && calls.length === 0,
    res);
}

// 7. 静态检查：installer.nsh / package.json / src/main.js
{
  const appDir = path.join(__dirname, '..');
  const nsh = fs.readFileSync(path.join(appDir, 'scripts', 'installer.nsh'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
  const mainJs = fs.readFileSync(path.join(appDir, 'src', 'main.js'), 'utf8');
  check('installer.nsh 包含 AIFarmMonitor.vbs 与 schtasks /Delete /TN "AIFarmMonitor" /F',
    nsh.includes('Delete "$SMSTARTUP\\AIFarmMonitor.vbs"') &&
    nsh.includes('Delete "$APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\AIFarmMonitor.vbs"') &&
    nsh.includes('schtasks.exe" /Delete /TN "AIFarmMonitor" /F'));
  check('package.json 打包包含 legacy-cleanup.js 并配置 nsis.include=scripts/installer.nsh',
    Array.isArray(pkg.build.files) && pkg.build.files.includes('src/core/legacy-cleanup.js') &&
    pkg.build.nsis && pkg.build.nsis.include === 'scripts/installer.nsh');
  const legacyJs = fs.readFileSync(path.join(appDir, 'src', 'core', 'legacy-cleanup.js'), 'utf8');
  check('src/core/legacy-cleanup.js 不再将裸 err.status === 1 当作计划任务不存在',
    !legacyJs.includes('err.status === 1'));
  check('src/main.js 启动流程调用 cleanupLegacyMonitorAutostart 与 logLegacyCleanupResult',
    mainJs.includes('cleanupLegacyMonitorAutostart') && mainJs.includes('logLegacyCleanupResult'));
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
