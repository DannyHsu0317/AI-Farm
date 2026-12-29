// 渲染进程与主进程之间的安全桥接
//
// 暴露的接口全部是显式白名单，渲染进程无法直接访问 Node API。
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // 数据
  load: opts => ipcRenderer.invoke('data:load', opts),

  // 配置
  saveMembers: m => ipcRenderer.invoke('members:save', m),
  createMember: spec => ipcRenderer.invoke('member:create', spec),
  updateMember: (name, patch) => ipcRenderer.invoke('member:update', { name, patch }),
  deleteMember: name => ipcRenderer.invoke('member:delete', { name }),
  pickAvatar: () => ipcRenderer.invoke('member:pickAvatar'),
  saveProjects: p => ipcRenderer.invoke('projects:save', p),
  saveMcp: m => ipcRenderer.invoke('mcp:save', m),
  selectProject: id => ipcRenderer.invoke('project:select', id),
  createProject: spec => ipcRenderer.invoke('project:create', spec),
  renameProject: payload => ipcRenderer.invoke('project:rename', payload),
  archiveProject: payload => ipcRenderer.invoke('project:archive', payload),
  setProjectMemberEnabled: payload => ipcRenderer.invoke('project:setMemberEnabled', payload),
  deleteProject: id => ipcRenderer.invoke('project:delete', id),

  // 任务
  createTask: spec => ipcRenderer.invoke('task:create', spec),
  updateTask: (projectId, taskId, patch) =>
    ipcRenderer.invoke('task:update', { taskId, patch }),
  deleteTask: taskId => ipcRenderer.invoke('task:delete', taskId),
  splitTask: payload => ipcRenderer.invoke('task:split', payload),
  transferTask: payload => ipcRenderer.invoke('task:transfer', payload),
  retryTask: payload => ipcRenderer.invoke('task:retry', payload),
  reopenTask: payload => ipcRenderer.invoke('task:reopen', payload),
  aggregateProject: () => ipcRenderer.invoke('project:aggregate'),
  schedulerGet: () => ipcRenderer.invoke('scheduler:get'),
  schedulerSave: patch => ipcRenderer.invoke('scheduler:save', patch),
  schedulerRecommend: payload => ipcRenderer.invoke('scheduler:recommend', payload),
  platformsList: () => ipcRenderer.invoke('platforms:list'),
  platformsAdd: raw => ipcRenderer.invoke('platforms:add', raw),

  // 交接与执行
  handoffPrompt: (projectId, taskId, member, execMode, viewer) =>
    ipcRenderer.invoke('handoff:prompt', { taskId, member, execMode, viewer }),
  dispatchPreview: (projectId, taskId, member, channel, prompt, viewer, tierOverride) =>
    ipcRenderer.invoke('handoff:preview', { taskId, member, channel, prompt, viewer, tierOverride }),
  markHandoff: (projectId, taskId, member, execMode, viewer, opts) =>
    ipcRenderer.invoke('handoff:mark', Object.assign({ taskId, member, execMode, viewer }, opts || {})),
  dispatch: (projectId, taskId, member, prompt, execMode, viewer, opts) =>
    ipcRenderer.invoke('member:dispatch', Object.assign({ taskId, member, prompt, execMode, viewer }, opts || {})),
  workflowGet: (taskId, viewer) => ipcRenderer.invoke('workflow:get', { taskId, viewer }),

  // 结果
  importResult: (projectId, taskId, member, content, outputPath, authRecord, viewer) =>
    ipcRenderer.invoke('result:import', { taskId, member, content, outputPath, authRecord, viewer }),
  review: (projectId, taskId, verdict, reason, viewer) =>
    ipcRenderer.invoke('result:review', { taskId, verdict, reason, viewer }),

  // 文件与目录（经由本机能力接口）
  writeOutput: (projectId, relPath, content) =>
    ipcRenderer.invoke('file:write', { relPath, content }),
  listDir: (projectId, which) => ipcRenderer.invoke('file:list', { which }),
  openFolder: (projectId, which) => ipcRenderer.invoke('folder:open', { which }),

  // 接入探测（真实探测成员通道）
  probe: () => ipcRenderer.invoke('probe:all'),

  // 客户端
  openClient: client => ipcRenderer.invoke('client:open', { client }),
  openWeb: url => ipcRenderer.invoke('web:open', { url }),
  detectClients: () => ipcRenderer.invoke('client:detect'),

  // MCP
  registerMcp: cap => ipcRenderer.invoke('mcp:register', cap),
  updateMcp: (id, patch) => ipcRenderer.invoke('mcp:update', { id, patch }),
  resetMcp: () => ipcRenderer.invoke('mcp:reset'),

  // 配置导入导出与备份
  exportConfig: opts => ipcRenderer.invoke('config:export', opts),
  importConfig: (bundle, mode, opts) => ipcRenderer.invoke('config:import', Object.assign({ bundle, mode }, opts || {})),
  resetMembers: () => ipcRenderer.invoke('config:resetMembers'),
  resetProjects: () => ipcRenderer.invoke('config:resetProjects'),
  backup: opts => ipcRenderer.invoke('config:backup', opts),
  backupList: () => ipcRenderer.invoke('config:backupList'),

  // AI
  ask: (name, prompt) => ipcRenderer.invoke('ask', name, prompt),

  // 统一 Agent Adapter（AI Farm 2.0）
  agentsAdapter: () => ipcRenderer.invoke('agents:adapter'),

  // 模型服务（Model Provider 层）
  modelsList: () => ipcRenderer.invoke('models:list'),
  modelsProbe: () => ipcRenderer.invoke('models:probe'),
  modelsCall: params => ipcRenderer.invoke('models:call', params),
  modelsSave: patch => ipcRenderer.invoke('models:save', patch),
  modelsUsage: () => ipcRenderer.invoke('models:usage'),
  modelsRoute: payload => ipcRenderer.invoke('models:route', payload),
  modelsRace: payload => ipcRenderer.invoke('models:race', payload),

  // 模板 / 工作区过滤 / 逐段批注
  templatesList: viewer => ipcRenderer.invoke('templates:list', viewer),
  templatesPrompt: payload => ipcRenderer.invoke('templates:prompt', payload),
  tasksByWorkspace: payload => ipcRenderer.invoke('task:listByWorkspace', payload),
  taskAnnotate: payload => ipcRenderer.invoke('task:annotate', payload),
  taskRaceSelect: payload => ipcRenderer.invoke('task:raceSelect', payload),
  taskAnnotateReturn: payload => ipcRenderer.invoke('task:annotateReturn', payload),

  // 云端队列面板与执行器管理
  cloudConfigGet: () => ipcRenderer.invoke('cloud:configGet'),
  cloudConfigSave: patch => ipcRenderer.invoke('cloud:configSave', patch),
  cloudTestConnection: payload => ipcRenderer.invoke('cloud:testConnection', payload),
  cloudStatus: () => ipcRenderer.invoke('cloud:status'),
  cloudAlertAck: payload => ipcRenderer.invoke('cloud:alertAck', payload),
  cloudTaskApprove: payload => ipcRenderer.invoke('cloud:taskApprove', payload),
  cloudTaskReject: payload => ipcRenderer.invoke('cloud:taskReject', payload),
  cloudTaskVerify: payload => ipcRenderer.invoke('cloud:taskVerify', payload),
  cloudWatchdogSelfTest: () => ipcRenderer.invoke('cloud:watchdogSelfTest'),
  cloudWatchdogSelfTestRun: payload => ipcRenderer.invoke('cloud:watchdogSelfTestRun', payload),
  cloudDispatch: payload => ipcRenderer.invoke('cloud:dispatch', payload),
  cloudSetDispatchMode: payload => ipcRenderer.invoke('cloud:setDispatchMode', payload),
  cloudScreenshots: opts => ipcRenderer.invoke('cloud:screenshots', opts),
  cloudScreenshotImage: opts => ipcRenderer.invoke('cloud:screenshotImage', opts),
  cloudLocalScreenState: () => ipcRenderer.invoke('cloud:localScreenState'),
  cloudExecutorStatus: () => ipcRenderer.invoke('cloud:executorStatus'),
  cloudExecutorStart: opts => ipcRenderer.invoke('cloud:executorStart', opts),
  cloudExecutorStop: () => ipcRenderer.invoke('cloud:executorStop'),

  // 奶蛙桌面悬浮窗
  naiwaGetState: () => ipcRenderer.invoke('naiwa:getState'),
  naiwaSync: patch => ipcRenderer.invoke('naiwa:sync', patch),
  naiwaSetPrefs: patch => ipcRenderer.invoke('naiwa:setPrefs', patch),
  naiwaSetDockEdge: (edge, peeked) => ipcRenderer.invoke('naiwa:setDockEdge', { edge, peeked }),
  naiwaToggleMain: () => ipcRenderer.invoke('naiwa:toggleMain'),

  // iPad 同 Wi-Fi 只读监看
  readonlyMonitorStatus: () => ipcRenderer.invoke('readonlyMonitor:status'),
  readonlyMonitorStart: opts => ipcRenderer.invoke('readonlyMonitor:start', opts),
  readonlyMonitorStop: () => ipcRenderer.invoke('readonlyMonitor:stop'),

  // 轻活 / 重活分档路由
  tierRoutingGet: () => ipcRenderer.invoke('tierRouting:get'),
  tierRoutingSave: patch => ipcRenderer.invoke('tierRouting:save', patch),
  tierRoutingClassify: payload => ipcRenderer.invoke('tierRouting:classify', payload),

  // 执行器 Gemini API 配置与月上限
  executorGeminiGet: () => ipcRenderer.invoke('executorGemini:get'),
  executorGeminiSave: patch => ipcRenderer.invoke('executorGemini:save', patch),
  executorGeminiTest: opts => ipcRenderer.invoke('executorGemini:test', opts),

  // 模型供应商实时管理面板
  providerPanelGet: () => ipcRenderer.invoke('providerPanel:get'),
  providerPanelSave: patch => ipcRenderer.invoke('providerPanel:save', patch),
  providerPanelRefresh: opts => ipcRenderer.invoke('providerPanel:refresh', opts),
  providerPanelPing: opts => ipcRenderer.invoke('providerPanel:ping', opts),

  // Antigravity（agy CLI）直派通道
  agyDirectRun: payload => ipcRenderer.invoke('agyDirect:run', payload),

  // 系统
  systemInfo: () => ipcRenderer.invoke('system:info'),

  // 窗口
  fold: () => ipcRenderer.invoke('win:fold'),
  expand: () => ipcRenderer.invoke('win:expand'),
  pin: () => ipcRenderer.invoke('win:pin'),
  hide: () => ipcRenderer.invoke('win:hide'),
  maximize: () => ipcRenderer.invoke('win:maximize'),
  setTitleBarTheme: isDark => ipcRenderer.invoke('win:setTitleBarTheme', { isDark: isDark === true }),
  quit: () => ipcRenderer.invoke('win:quit'),
  winState: () => ipcRenderer.invoke('win:state'),

  // 事件订阅
  onFolded: cb => ipcRenderer.on('view:folded', (e, v) => cb(v)),
  onMemberUpdate: cb => ipcRenderer.on('member:update', (e, v) => cb(v)),
  onProbeDone: cb => ipcRenderer.on('probe:done', (e, v) => cb(v)),
  onExecutorStatus: cb => ipcRenderer.on('executor:status', (e, v) => cb(v))
});
