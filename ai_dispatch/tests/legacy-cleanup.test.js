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
  cleanupLegacyMonitorAutostart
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
  check('src/main.js 启动流程调用 cleanupLegacyMonitorAutostart',
    mainJs.includes('cleanupLegacyMonitorAutostart'));
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
