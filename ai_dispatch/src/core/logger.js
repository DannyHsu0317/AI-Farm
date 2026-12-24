// 日志模块：统一的事件记录、文件日志与查询
//
// 两类日志：
//   1. 事件流（history.json）—— 面向用户，在「历史记录」页展示
//   2. 运行日志（logs/app-YYYY-MM-DD.log）—— 面向排障，不进界面
//
// 事件条目结构：{ type, content, at, member, taskId, projectId, level }
'use strict';

const fs = require('fs');
const path = require('path');

/** 日志级别 */
const LEVEL = {
  INFO: '信息',
  WARN: '警告',
  ERROR: '错误',
  ACTION: '操作'
};

/** 事件流内存副本 */
let events = [];
let eventsFile = null;
let logDir = null;

/** 初始化日志模块 */
function init(opts) {
  const o = opts || {};
  eventsFile = o.eventsFile;
  logDir = o.logDir;
  events = [];
  try {
    if (eventsFile && fs.existsSync(eventsFile)) {
      const raw = JSON.parse(fs.readFileSync(eventsFile, 'utf8'));
      events = Array.isArray(raw) ? raw : [];
    }
  } catch (e) {
    events = [];
  }
}

/**
 * 记录一条事件（同时写事件流与运行日志）。
 */
function record(type, content, extra) {
  const x = extra || {};
  const entry = {
    type: type,
    content: String(content == null ? '' : content),
    at: Date.now(),
    level: x.level || LEVEL.ACTION,
    member: x.member || '',
    taskId: x.taskId || '',
    projectId: x.projectId || '',
    workspace: x.workspace || ''
  };
  events.push(entry);
  if (eventsFile) {
    try {
      fs.writeFileSync(eventsFile, JSON.stringify(events, null, 2), 'utf8');
    } catch (e) {
      writeLine(LEVEL.ERROR, '写入事件流失败：' + e.message);
    }
  }
  writeLine(entry.level, '[' + entry.type + '] ' + entry.content +
    (entry.member ? ' @' + entry.member : '') +
    (entry.taskId ? ' #' + entry.taskId : ''));
  return entry;
}

/** 写一行到当天的运行日志文件 */
function writeLine(level, text) {
  if (!logDir) return;
  try {
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const d = new Date();
    const p = path.join(logDir, 'app-' + d.getFullYear() +
      String(d.getMonth() + 1).padStart(2, '0') +
      String(d.getDate()).padStart(2, '0') + '.log');
    const ts = d.toISOString();
    fs.appendFileSync(p, '[' + ts + '] [' + level + '] ' + text + '\n', 'utf8');
  } catch (e) {
    // 日志写入失败不应影响主流程
  }
}

/** 仅写运行日志，不进事件流 */
function debug(text) {
  writeLine(LEVEL.INFO, text);
}

/** 读取全部事件（倒序，最新在前） */
function allEvents() {
  return events.slice().reverse();
}

/** 按类型筛选事件 */
function filterEvents(type) {
  return allEvents().filter(e => e.type === type);
}

/** 按成员筛选事件 */
function eventsByMember(member) {
  return allEvents().filter(e => e.member === member);
}

/** 按任务筛选事件 */
function eventsByTask(taskId) {
  return allEvents().filter(e => e.taskId === taskId);
}

/**
 * 汇总成员维度的任务历史（供成员卡片展示）。
 */
function taskHistoryByMember() {
  const map = {};
  for (const e of events) {
    if (!e.member) continue;
    if (!map[e.member]) map[e.member] = [];
    map[e.member].push({
      type: e.type,
      content: e.content.slice(0, 160),
      at: e.at,
      taskId: e.taskId
    });
  }
  return map;
}

/** 清空事件流（恢复默认用） */
function clearEvents() {
  events = [];
  if (eventsFile) {
    try { fs.writeFileSync(eventsFile, '[]', 'utf8'); } catch (e) { /* 忽略 */ }
  }
}

/** 导出事件流（备份用） */
function exportEvents() {
  return events.slice();
}

module.exports = {
  LEVEL, init, record, debug, allEvents, filterEvents,
  eventsByMember, eventsByTask, taskHistoryByMember, clearEvents, exportEvents
};
