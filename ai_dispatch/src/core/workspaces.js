// 双成员隔离：角色（admin / member）与工作区（engineering / accounting / shared）
//
// 权限规则：
//   - admin                         → 可见 engineering / accounting / shared
//   - member + workspace=engineering → 可见 engineering / shared（看不到 accounting）
//   - member + workspace=accounting  → 可见 accounting / shared（看不到 engineering）
//   - member + workspace=shared      → 仅可见 shared
'use strict';

const ACCOUNT_ROLE = Object.freeze({
  ADMIN: 'admin',
  MEMBER: 'member'
});

const WORKSPACE = Object.freeze({
  ENGINEERING: 'engineering',
  ACCOUNTING: 'accounting',
  SHARED: 'shared'
});

const VALID_ROLES = new Set(Object.values(ACCOUNT_ROLE));
const VALID_WORKSPACES = new Set(Object.values(WORKSPACE));

function normalizeAccessRole(val) {
  const r = String(val || ACCOUNT_ROLE.ADMIN).trim().toLowerCase();
  return VALID_ROLES.has(r) ? r : ACCOUNT_ROLE.MEMBER;
}

function normalizeWorkspace(val) {
  const w = String(val || WORKSPACE.SHARED).trim().toLowerCase();
  return VALID_WORKSPACES.has(w) ? w : WORKSPACE.SHARED;
}

/** 计算某个成员/角色允许访问的工作区集合 */
function allowedWorkspacesFor(viewer) {
  const v = viewer || {};
  const role = normalizeAccessRole(v.accessRole || v.role);
  if (role === ACCOUNT_ROLE.ADMIN) {
    return [WORKSPACE.ENGINEERING, WORKSPACE.ACCOUNTING, WORKSPACE.SHARED];
  }
  const ws = normalizeWorkspace(v.workspace);
  if (ws === WORKSPACE.SHARED) return [WORKSPACE.SHARED];
  return [ws, WORKSPACE.SHARED];
}

/** 判断某个成员是否可访问指定工作区的任务/模板 */
function canAccessWorkspace(viewer, targetWorkspace) {
  const target = normalizeWorkspace(targetWorkspace);
  return allowedWorkspacesFor(viewer).includes(target);
}

/** 按成员权限过滤任务列表 */
function filterTasksForMember(tasks, viewer) {
  const list = Array.isArray(tasks) ? tasks : [];
  const allowed = new Set(allowedWorkspacesFor(viewer));
  return list.filter(t => allowed.has(normalizeWorkspace(t && t.workspace)));
}

module.exports = {
  ACCOUNT_ROLE,
  WORKSPACE,
  normalizeAccessRole,
  normalizeWorkspace,
  allowedWorkspacesFor,
  canAccessWorkspace,
  filterTasksForMember
};
