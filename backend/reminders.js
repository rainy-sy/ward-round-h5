'use strict';

const { createHash, randomUUID } = require('node:crypto');
const RoundStore = require('../demo/store');

const queueLimit = 5000;
const channelReason = '尚未配置钉钉工作通知';
const retentionPolicy = '最多保留 5000 条，优先淘汰往日最旧记录；当日达到上限后停止新增。';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function dateStart(date) {
  return Date.parse(date + 'T00:00:00+08:00');
}

function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const timestamp = dateStart(date);
  return Number.isFinite(timestamp) && RoundStore.today(timestamp) === date;
}

function inputObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '提醒配置格式不正确。');
  return input;
}

function jobKey(job) {
  return JSON.stringify([job.ruleId, job.taskId, job.userId, job.reminderDate]);
}

function createReminders({
  read, write, adminWrite, userFor, auditEntry, clock = () => new Date(), prepareTasks = () => {}
}) {
  const statusStore = RoundStore.create({}, clock);

  function now() {
    const value = new Date(clock()).getTime();
    if (!Number.isFinite(value)) throw new Error('提醒服务时间无效。');
    return value;
  }

  function currentState() {
    const state = read();
    state.reminderRules ??= [];
    state.notificationJobs ??= [];
    return state;
  }

  function cancel(job, reason, timestamp) {
    job.status = 'cancelled';
    job.cancelledAt = new Date(timestamp).toISOString();
    job.reason = reason;
  }

  function saveReminder(actor, input) {
    return adminWrite(actor, () => {
      const user = userFor(actor);
      const state = currentState();
      const fields = inputObject(input);
      if (fields.id !== undefined && (typeof fields.id !== 'string' || !fields.id)) fail(400, '提醒规则编号无效。');
      const existing = fields.id ? state.reminderRules.find((item) => item.id === fields.id) : null;
      if (fields.id && !existing) fail(404, '找不到这条提醒规则。');
      const rule = {
        id: existing?.id || 'reminder-' + randomUUID(),
        type: fields.type === undefined ? existing?.type : fields.type,
        deptId: fields.deptId === undefined ? existing?.deptId ?? '' : fields.deptId,
        at: fields.at === undefined ? existing?.at : fields.at,
        offsetDays: fields.offsetDays === undefined ? existing?.offsetDays : fields.offsetDays,
        enabled: fields.enabled === undefined ? existing?.enabled ?? true : fields.enabled
      };
      if (!['teaching', 'bedside'].includes(rule.type)) fail(400, '只有教学查房和床头带教可设置任务提醒。');
      if (typeof rule.enabled !== 'boolean') fail(400, '提醒启用状态格式不正确。');
      if (typeof rule.at !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.at)) {
        fail(400, '提醒时间须使用 00:00 至 23:59 的格式。');
      }
      const minimum = rule.type === 'teaching' ? -7 : 0;
      const maximum = rule.type === 'teaching' ? 1 : 6;
      if (!Number.isInteger(rule.offsetDays) || rule.offsetDays < minimum || rule.offsetDays > maximum) {
        fail(400, rule.type === 'teaching' ? '教学查房提醒日期须在计划日前 7 天至次日。' : '床头带教提醒日期须在周一至周日。');
      }
      if (typeof rule.deptId !== 'string') fail(400, '请选择有效的提醒科室。');
      const department = rule.deptId && (state.departments || []).find((item) => item.id === rule.deptId);
      if (rule.deptId && (!department || (rule.enabled && department.active === false))) {
        fail(400, '请选择启用的提醒科室。');
      }
      if (rule.enabled && state.reminderRules.some((item) => item.id !== rule.id && item.enabled
          && item.type === rule.type && item.deptId === rule.deptId
          && item.at === rule.at && item.offsetDays === rule.offsetDays)) {
        fail(409, '相同的启用提醒规则已存在。');
      }
      const changed = existing && ['type', 'deptId', 'at', 'offsetDays'].some((key) => existing[key] !== rule[key]);
      if (existing) state.reminderRules[state.reminderRules.indexOf(existing)] = rule;
      else state.reminderRules.push(rule);
      if (!rule.enabled || changed) {
        for (const job of state.notificationJobs.filter((item) => item.ruleId === rule.id && item.status === 'pending')) {
          cancel(job, rule.enabled ? '提醒规则已调整，取消原待处理提醒' : '提醒规则已停用', now());
        }
      }
      write(state);
      auditEntry(user, existing ? 'reminder.update' : 'reminder.create', 'reminder', rule.id,
        existing || undefined, rule);
      return rule;
    });
  }

  function eligibleUser(state, user, task) {
    if (!user || user.active === false || user.role !== 'staff' || user.deptId !== task.deptId) return false;
    const application = state.applications?.find((item) => item.id === task.type);
    if (application && (application.enabled === false
        || !(application.allowedRoles || ['admin', 'staff']).includes(user.role))) return false;
    if (!state.userApplications || !Object.hasOwn(state.userApplications, user.id)) return true;
    const personal = state.userApplications[user.id];
    return Array.isArray(personal) && personal.includes(task.type);
  }

  function reminderDate(rule, task) {
    const base = task.type === 'bedside' ? task.week : task.date;
    return validDate(base) ? RoundStore.addDays(base, rule.offsetDays) : null;
  }

  function taskContext(state, task, timestamp) {
    if (!task || !['teaching', 'bedside'].includes(task.type)
        || task.active === false || task.cancelledAt) return '任务已取消或不再有效';
    if (!(state.departments || []).some((item) => item.id === task.deptId && item.active !== false)) {
      return '任务科室已停用';
    }
    if (!validDate(task.date) || (task.type === 'bedside' && !validDate(task.week))) return '任务日期无效';
    if (['done', 'late'].includes(statusStore.status(task, state, new Date(timestamp)))) return '任务已完成，取消待处理提醒';
    const cutoff = task.type === 'teaching'
      ? dateStart(RoundStore.addDays(task.date, 2))
      : dateStart(RoundStore.addDays(task.week, 7));
    return timestamp >= cutoff ? '任务上报期限已结束' : '';
  }

  function run(actor) {
    return adminWrite(actor, () => {
      const user = userFor(actor);
      prepareTasks();
      const state = currentState();
      const timestamp = now();
      const checkedAt = new Date(timestamp).toISOString();
      const today = RoundStore.today(timestamp);
      const taskById = new Map((state.tasks || []).map((task) => [task.id, task]));
      const ruleById = new Map(state.reminderRules.map((rule) => [rule.id, rule]));
      const userById = new Map((state.users || []).map((member) => [member.id, member]));
      let cancelled = 0;
      for (const job of state.notificationJobs.filter((item) => item.status === 'pending')) {
        const task = taskById.get(job.taskId);
        const rule = ruleById.get(job.ruleId);
        const invalidTask = taskContext(state, task, timestamp);
        let reason = invalidTask;
        if (!reason && (!rule?.enabled || rule.type !== task.type
            || (rule.deptId && rule.deptId !== task.deptId)
            || reminderDate(rule, task) !== job.reminderDate)) reason = '提醒规则已停用或已调整';
        if (!reason && !eligibleUser(state, userById.get(job.userId), task)) reason = '接收人员已停用或应用权限已变更';
        if (reason) {
          cancel(job, reason, timestamp);
          cancelled++;
        }
      }
      const seen = new Set(state.notificationJobs.map(jobKey));
      const todayJobs = state.notificationJobs.filter((job) => job.reminderDate === today);
      let created = 0;
      let skipped = 0;
      for (const rule of state.reminderRules.filter((item) => item.enabled)) {
        for (const task of state.tasks || []) {
          if (task.type !== rule.type || (rule.deptId && rule.deptId !== task.deptId)) continue;
          const date = reminderDate(rule, task);
          if (date !== today || timestamp < Date.parse(date + 'T' + rule.at + ':00+08:00')
              || taskContext(state, task, timestamp)) continue;
          for (const recipient of (state.users || []).filter((member) => eligibleUser(state, member, task))) {
            const fields = { ruleId: rule.id, taskId: task.id, userId: recipient.id, reminderDate: date };
            const key = jobKey(fields);
            if (seen.has(key)) continue;
            if (todayJobs.length >= queueLimit) {
              skipped++;
              continue;
            }
            seen.add(key);
            todayJobs.push({
              id: 'notification-' + createHash('sha256').update(key).digest('hex'),
              ...fields, deptId: task.deptId, type: task.type,
              scheduledAt: new Date(Date.parse(date + 'T' + rule.at + ':00+08:00')).toISOString(),
              createdAt: checkedAt, status: 'pending', channelStatus: 'unconfigured', reason: channelReason
            });
            created++;
          }
        }
      }
      const older = state.notificationJobs.filter((job) => job.reminderDate !== today)
        .sort((first, second) => second.createdAt.localeCompare(first.createdAt) || second.id.localeCompare(first.id));
      const retainedToday = todayJobs.slice(-queueLimit);
      const retainedOlder = older.slice(0, queueLimit - retainedToday.length);
      const trimmed = todayJobs.length - retainedToday.length + older.length - retainedOlder.length;
      state.notificationJobs = [...retainedOlder, ...retainedToday];
      const info = {
        limit: queueLimit, policy: retentionPolicy,
        droppedTotal: (state.notificationQueueInfo?.droppedTotal || 0) + trimmed,
        skippedToday: skipped, date: today
      };
      const infoChanged = JSON.stringify(info) !== JSON.stringify(state.notificationQueueInfo);
      state.notificationQueueInfo = info;
      if (created || cancelled || trimmed || infoChanged) write(state);
      const result = {
        created, cancelled, pending: state.notificationJobs.filter((job) => job.status === 'pending').length,
        total: state.notificationJobs.length, skipped, trimmed, checkedAt, channelStatus: 'unconfigured'
      };
      if (created || cancelled || trimmed) {
        auditEntry(user, 'reminder.check', 'reminder', 'queue', undefined, result);
      }
      return result;
    });
  }

  return { saveReminder, run };
}

module.exports = { createReminders };
