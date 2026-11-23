'use strict';

const { randomUUID } = require('node:crypto');

const dayMilliseconds = 86_400_000;
const applicationNames = {
  teaching: '教学查房',
  'non-teaching': '非教学日查房',
  bedside: '床头带教',
  other: '其他教学活动'
};
const roles = ['admin', 'staff'];

function defaultApplications() {
  return Object.entries(applicationNames).map(([id, name]) => ({
    id, name, enabled: true, allowedRoles: [...roles]
  }));
}

function fail(status, message, code = 'CATALOG_VALIDATION') {
  throw Object.assign(new Error(message), { status, code });
}

function inputObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail(400, '请求内容格式不正确。');
  }
  return input;
}

function activeValue(value, fallback = true) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail(400, '启用状态须为布尔值。');
  return value;
}

function nameValue(value, fallback, label) {
  const name = value === undefined ? fallback : value;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
    fail(400, label + '须为 80 字以内的文字。');
  }
  return name.trim();
}

function existingItem(items, id, label) {
  if (id === undefined) return null;
  if (typeof id !== 'string' || !id) fail(400, label + '编号格式不正确。');
  const existing = items.find((item) => item.id === id);
  if (!existing) fail(404, '找不到这条' + label + '。', 'CATALOG_NOT_FOUND');
  return existing;
}

function duplicateName(items, candidate, departmentScoped = false) {
  const normalizedName = candidate.name.toLowerCase();
  return items.some((item) => item.id !== candidate.id
    && (!departmentScoped || item.deptId === candidate.deptId)
    && item.name.trim().toLowerCase() === normalizedName);
}

function requireDepartment(state, id, active) {
  const department = state.departments.find((item) => item.id === id);
  if (!department) fail(400, '请选择有效科室。');
  if (active && department.active === false) fail(400, '该科室已停用，请先启用科室。');
  return department;
}

function dateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const timestamp = Date.parse(value + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) return NaN;
  return timestamp;
}

function hasPendingTemporaryTask(state, field, id) {
  const reported = new Set((state.records || []).filter(record => !record.voidedAt).map(record => record.taskId));
  return (state.tasks || []).some(task => task.source === 'temporary' && task[field] === id
    && !task.cancelledAt && !reported.has(task.id));
}

function createCatalog({ read, write, adminWrite, userFor, auditEntry, revokeSessions }) {
  function snapshot() {
    const state = read();
    for (const collection of ['departments', 'teachers', 'activityTypes']) {
      state[collection] = (state[collection] || []).map((item) => ({
        ...item, active: item.active ?? true
      }));
    }
    state.activityPlans = state.activityPlans || [];
    const configured = state.applications || [];
    state.applications = defaultApplications().map((defaults) => {
      const current = configured.find((item) => item.id === defaults.id);
      return {
        ...defaults, ...current,
        enabled: current?.enabled ?? true,
        allowedRoles: current?.allowedRoles ?? [...roles]
      };
    });
    return state;
  }

  function persist(state, collection, existing, next, user, entityType) {
    if (existing) state[collection][state[collection].indexOf(existing)] = next;
    else state[collection].push(next);
    write(state);
    auditEntry(user, entityType + (existing ? '.update' : '.create'), entityType, next.id,
      existing || undefined, next);
    return next;
  }

  function saveDepartment(actor, input) {
    return adminWrite(actor, () => {
      const user = userFor(actor);
      const fields = inputObject(input);
      const state = snapshot();
      const existing = existingItem(state.departments, fields.id, '科室');
      const department = {
        ...existing,
        id: existing?.id || 'department-' + randomUUID(),
        name: nameValue(fields.name, existing?.name, '科室名称'),
        active: activeValue(fields.active, existing?.active ?? true)
      };
      if (duplicateName(state.departments, department)) {
        fail(409, '该科室名称已存在，请编辑或重新启用原科室。', 'DEPARTMENT_EXISTS');
      }
      if (!department.active) {
        const hasUsers = (state.users || []).some((item) => item.deptId === department.id && item.active !== false);
        const hasRules = (state.rules || []).some((item) => item.deptId === department.id && item.active !== false);
        if (hasUsers || hasRules) {
          fail(409, '该科室仍有启用的用户或排班，请先调整后再停用。', 'DEPARTMENT_IN_USE');
        }
        if (existing?.active !== false && hasPendingTemporaryTask(state, 'deptId', department.id)) {
          fail(409, '该科室仍有未完成的临时任务，请先调整任务。', 'DEPARTMENT_IN_USE');
        }
        for (const member of (state.users || []).filter((item) => item.deptId === department.id)) {
          revokeSessions(member.id);
        }
      }
      return persist(state, 'departments', existing, department, user, 'department');
    });
  }

  function saveTeacher(actor, input) {
    return adminWrite(actor, () => {
      const user = userFor(actor);
      const fields = inputObject(input);
      const state = snapshot();
      const existing = existingItem(state.teachers, fields.id, '教师');
      const teacher = {
        ...existing,
        id: existing?.id || 'teacher-' + randomUUID(),
        name: nameValue(fields.name, existing?.name, '教师姓名'),
        deptId: fields.deptId === undefined ? existing?.deptId : fields.deptId,
        active: activeValue(fields.active, existing?.active ?? true)
      };
      requireDepartment(state, teacher.deptId, teacher.active);
      if (existing && existing.deptId !== teacher.deptId) {
        const referenced = (state.records || []).some((record) => record.teacherId === teacher.id
          || (record.revisions || []).some((revision) => revision.previous?.teacherId === teacher.id));
        if (referenced) {
          fail(409, '该教师已被历史记录引用，请停用原教师后在新科室新建教师。', 'TEACHER_HAS_HISTORY');
        }
      }
      if (duplicateName(state.teachers, teacher, true)) {
        fail(409, '该科室已有同名教师，请编辑或重新启用原教师。', 'TEACHER_EXISTS');
      }
      return persist(state, 'teachers', existing, teacher, user, 'teacher');
    });
  }

  function saveActivityType(actor, input) {
    return adminWrite(actor, () => {
      const user = userFor(actor);
      const fields = typeof input === 'string' ? { name: input } : inputObject(input);
      const state = snapshot();
      const existing = existingItem(state.activityTypes, fields.id, '活动类型');
      const type = {
        ...existing,
        id: existing?.id || 'activity-' + randomUUID(),
        name: nameValue(fields.name, existing?.name, '活动类型名称'),
        active: activeValue(fields.active, existing?.active ?? true)
      };
      if (duplicateName(state.activityTypes, type)) {
        fail(409, '该活动类型已存在，请编辑或重新启用原类型。', 'ACTIVITY_TYPE_EXISTS');
      }
      if (!type.active && existing?.active !== false && hasPendingTemporaryTask(state, 'activityTypeId', type.id)) {
        fail(409, '该类型仍有未完成的临时任务，请先调整任务。', 'ACTIVITY_TYPE_IN_USE');
      }
      return persist(state, 'activityTypes', existing, type, user, 'activity-type');
    });
  }

  function saveActivityPlan(actor, input) {
    return adminWrite(actor, () => {
      const user = userFor(actor);
      const fields = inputObject(input);
      const state = snapshot();
      const existing = existingItem(state.activityPlans, fields.id, '活动计划');
      const plan = {
        ...existing,
        id: existing?.id || 'activity-plan-' + randomUUID(),
        deptId: fields.deptId === undefined ? existing?.deptId : fields.deptId,
        activityTypeId: fields.activityTypeId === undefined ? existing?.activityTypeId : fields.activityTypeId,
        from: fields.from === undefined ? existing?.from : fields.from,
        to: fields.to === undefined ? existing?.to : fields.to,
        target: fields.target === undefined ? existing?.target : fields.target,
        active: activeValue(fields.active, existing?.active ?? true)
      };
      requireDepartment(state, plan.deptId, plan.active);
      const type = state.activityTypes.find((item) => item.id === plan.activityTypeId);
      if (!type) fail(400, '请选择有效的活动类型。');
      if (plan.active && type.active === false) fail(400, '该活动类型已停用，请先启用活动类型。');
      const first = dateValue(plan.from);
      const last = dateValue(plan.to);
      if (!Number.isFinite(first) || !Number.isFinite(last) || first > last || last - first >= 366 * dayMilliseconds) {
        fail(400, '活动计划须为有效日期范围，含首尾最多 366 天。');
      }
      if (!Number.isSafeInteger(plan.target) || plan.target < 0 || plan.target > 100000) {
        fail(400, '计划次数须为 0–100000 的整数。');
      }
      if (plan.active && state.activityPlans.some((item) => item.id !== plan.id && item.active !== false
          && item.deptId === plan.deptId && item.activityTypeId === plan.activityTypeId
          && item.from <= plan.to && item.to >= plan.from)) {
        fail(409, '该科室与活动类型已有重叠的启用计划，请调整日期范围。', 'ACTIVITY_PLAN_OVERLAP');
      }
      return persist(state, 'activityPlans', existing, plan, user, 'activity-plan');
    });
  }

  function saveApplication(actor, input) {
    return adminWrite(actor, () => {
      const user = userFor(actor);
      const fields = inputObject(input);
      if (typeof fields.id !== 'string' || !Object.hasOwn(applicationNames, fields.id)) {
        fail(404, '找不到这项业务应用。', 'APPLICATION_NOT_FOUND');
      }
      const state = snapshot();
      const existing = state.applications.find((item) => item.id === fields.id);
      const allowedRoles = fields.allowedRoles === undefined ? existing.allowedRoles : fields.allowedRoles;
      if (!Array.isArray(allowedRoles) || allowedRoles.some((role) => !roles.includes(role))) {
        fail(400, '应用角色须从教务管理员和科室人员中选择。');
      }
      const application = {
        ...existing,
        name: nameValue(fields.name, existing.name, '应用名称'),
        enabled: activeValue(fields.enabled, existing.enabled),
        allowedRoles: [...new Set(allowedRoles)]
      };
      return persist(state, 'applications', existing, application, user, 'application');
    });
  }

  return { saveDepartment, saveTeacher, saveActivityType, saveActivityPlan, saveApplication };
}

module.exports = { createCatalog, defaultApplications };
