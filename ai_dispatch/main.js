// AI 调度台 · 应用入口
//
// 这里只做两件事：启动主进程、注册 IPC。
// 真正的实现见 src/ 目录：
//   src/main.js       窗口 / 托盘 / 生命周期
//   src/ipc.js        全部 IPC 接口
//   src/project.js    项目与任务数据
//   src/core/*.js     成员 / 任务 / 结果 / 日志 / MCP / 本机能力 / AI 调用
'use strict';

require('./src/main');
require('./src/ipc');
