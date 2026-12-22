// afterPack 钩子：给打包出的 exe 注入应用图标
//
// 为什么需要：打包配置里 signAndEditExecutable=false（为绕开 winCodeSign 在受限账号下的
// 符号链接解压失败），代价是 electron-builder 不会调用 rcedit 改写 exe 资源，
// exe 里留的是 Electron 默认图标 —— 托盘图标是运行时从 PNG 加载所以正常，
// 但桌面快捷方式与任务栏图标都取自 exe 资源，因此显示为 Electron 图标。
// 这里在 pack 完成后手动调用 rcedit 补上图标。

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function findRcedit() {
  const cacheRoot = path.join(
    process.env.LOCALAPPDATA || path.join(process.env.HOME || '', 'AppData', 'Local'),
    'electron-builder', 'Cache', 'winCodeSign'
  );
  if (!fs.existsSync(cacheRoot)) return null;
  for (const dir of fs.readdirSync(cacheRoot)) {
    for (const name of ['rcedit-x64.exe', 'rcedit.exe']) {
      const p = path.join(cacheRoot, dir, name);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

module.exports = async function afterPack(context) {
  const rcedit = findRcedit();
  if (!rcedit) {
    console.warn('[afterPack] 未找到 rcedit，跳过 exe 图标注入（不影响打包，仅图标可能为默认）');
    return;
  }
  const iconPath = path.join(context.packager.projectDir, 'icon.ico');
  if (!fs.existsSync(iconPath)) {
    console.warn('[afterPack] 未找到 icon.ico，跳过图标注入');
    return;
  }

  const appDir = context.appOutDir;
  const exes = [];
  for (const f of fs.readdirSync(appDir)) {
    if (f.toLowerCase().endsWith('.exe')) exes.push(path.join(appDir, f));
  }
  // 只处理主程序（与产品名同名），不碰辅助 exe
  const target = exes.find(e => path.basename(e).includes(context.packager.appInfo.productName))
              || exes[0];
  if (!target) {
    console.warn('[afterPack] 未找到目标 exe');
    return;
  }

  try {
    execFileSync(rcedit, [target, '--set-icon', iconPath], { stdio: 'pipe' });
    console.log('[afterPack] 图标已注入：' + path.basename(target));
  } catch (e) {
    console.warn('[afterPack] 图标注入失败：' + (e.message || e));
  }
};
