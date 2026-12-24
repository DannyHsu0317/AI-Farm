// 结果管理模块：结果回收、产物登记、审核流转
//
// 结果回收链路（手动交接）：
//   1. 成员客户端执行完毕，人工把回复粘贴回调度台
//   2. 调度台把回复落盘到 03_交接记录
//   3. 若指定了产物路径，同时写入 02_输出_可写
//   4. 任务状态转为「等待人工确认」，审核状态保持「待确认」
//   5. 人工审核通过 → 审核状态「已确认」，任务状态「已完成」
'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const { TASK } = require('./config');
const { applyPatch } = require('./tasks');
const { sanitizeFileSegment } = require('./net-guard');
const bridge = require('./bridge');

/** 审核状态 */
const REVIEW = {
  PENDING: '待确认',
  APPROVED: '已确认',
  RETURNED: '退回'
};

/**
 * 登记一次结果回收。
 * 返回 { ok, file, outputPath, status, error }
 */
function importResult(project, task, memberName, content, outputPath, baseDir) {
  const rawHandoff = project && project.handoffDir != null ? String(project.handoffDir).trim() : '';
  if (!rawHandoff) {
    return { ok: false, error: '项目交接目录（handoffDir）不能为空，已拒绝写入' };
  }
  const base = path.resolve(baseDir || '');
  const handoffDir = path.resolve(base, rawHandoff);
  if (handoffDir === base) {
    return { ok: false, error: '项目交接目录不能指向数据根目录，已拒绝写入' };
  }
  try {
    if (!fs.existsSync(handoffDir)) fs.mkdirSync(handoffDir, { recursive: true });
    const safeTaskId = sanitizeFileSegment(task && task.id, 'task');
    const safeMember = sanitizeFileSegment(memberName, 'member');
    let fname = `${safeTaskId}_${safeMember}_result_${Date.now()}.md`;
    let fullPath = path.resolve(handoffDir, fname);
    if (!bridge.isWithinRealRoots(fullPath, [handoffDir])) {
      return { ok: false, error: '结果文件路径越界或包含符号链接，已拒绝写入' };
    }
    try {
      fs.writeFileSync(fullPath, content || '', { encoding: 'utf8', flag: 'wx' });
    } catch (e) {
      if (e && e.code === 'EEXIST') {
        fname = `${safeTaskId}_${safeMember}_result_${Date.now()}_${crypto.randomBytes(2).toString('hex')}.md`;
        fullPath = path.resolve(handoffDir, fname);
        if (!bridge.isWithinRealRoots(fullPath, [handoffDir])) {
          return { ok: false, error: '结果文件路径越界或包含符号链接，已拒绝写入' };
        }
        fs.writeFileSync(fullPath, content || '', { encoding: 'utf8', flag: 'wx' });
      } else {
        throw e;
      }
    }
    applyPatch(task, {
      output: outputPath || '',
      status: TASK.CONFIRM,
      finishedAt: Date.now(),
      returnReason: '',
      log: '结果已回收，等待人工确认'
    });
    return {
      ok: true,
      file: path.join(project.handoffDir, fname),
      outputPath: outputPath || '',
      status: task.status
    };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

/**
 * 审核动作。
 * 通过 → 审核状态「已确认」且任务状态「已完成」
 * 退回 → 审核状态「待确认」，任务回到「等待交接」等待返工；
 *        退回原因写入 returnReason，供下一轮交接提示词携带。
 */
function applyReview(task, verdict, opts) {
  const o = opts || {};
  if (verdict === REVIEW.APPROVED) {
    task.reviewCount = (task.reviewCount || 0) + 1;
    applyPatch(task, {
      review: REVIEW.APPROVED, status: TASK.DONE,
      returnReason: '', log: '审核通过，任务已完成'
    });
    return { ok: true, review: task.review, status: task.status };
  }
  if (verdict === REVIEW.RETURNED) {
    task.reviewCount = (task.reviewCount || 0) + 1;
    applyPatch(task, {
      review: REVIEW.PENDING, status: TASK.HANDOFF,
      returnReason: String(o.reason || '审核退回，请按验收标准返工').slice(0, 500),
      log: '审核退回，等待返工'
    });
    return { ok: true, review: task.review, status: task.status, returnReason: task.returnReason };
  }
  return { ok: false, error: '未知的审核结论：' + verdict };
}

/**
 * 检查产物是否具备验收条件。
 * 没有依据来源的结论必须标为「待确认」，不能直接判为通过。
 */
function checkDeliverable(task) {
  const issues = [];
  if (!task.output) issues.push('未登记产物路径');
  if (!task.basis) issues.push('未填写依据（标准版本条款，或原始资料文件名与页码）');
  if (task.review === REVIEW.PENDING) issues.push('审核状态仍为「待确认」');
  return { ready: issues.length === 0, issues };
}

/**
 * 从任务集合中提取待审核条目。
 */
function pendingReviews(tasks) {
  return (tasks || []).filter(t => t.output || (t.review && t.review !== REVIEW.APPROVED));
}

/**
 * 汇总结果记录（按成员归集），供成员卡片展示。
 */
function recordsByOwner(tasks) {
  const map = {};
  for (const t of tasks || []) {
    const k = t.owner || '未分配';
    if (!map[k]) map[k] = [];
    map[k].push({
      taskId: t.id,
      title: t.title,
      output: t.output || '',
      review: t.review || REVIEW.PENDING,
      status: t.status,
      updatedAt: t.updatedAt
    });
  }
  return map;
}

module.exports = {
  REVIEW, importResult, applyReview, checkDeliverable, pendingReviews, recordsByOwner
};
