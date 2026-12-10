'use strict';

const { randomUUID } = require('node:crypto');
const RoundStore = require('../demo/store');

const queueLimit = 5000;
const channelReason = '尚未配置钉钉工作通知';
const retentionPolicy = '最多保留 5000 条，优先淘汰往日最旧记录；当日达到上限后停止新增。';
const deliveryBatch = 8;
const pollDelay = 30000;
const receiptLimit = 30 * 60000;
const sendLease = 2 * 60000;
const maxAttempts = 3;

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
  read, write, adminWrite, userFor, auditEntry, clock = () => new Date(), prepareTasks = () => {}, directoryFor = () => ''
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
      if (!RoundStore.types.includes(rule.type)) fail(400, '请选择有效的教学活动。');
      const atWindowEnd = fields.atWindowEnd ?? existing?.atWindowEnd ?? false;
      if (typeof atWindowEnd !== 'boolean') fail(400, '提醒日期模式无效。');
      if (atWindowEnd) rule.atWindowEnd = true;
      if (typeof rule.enabled !== 'boolean') fail(400, '提醒启用状态格式不正确。');
      if (typeof rule.at !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.at)) {
        fail(400, '提醒时间须使用 00:00 至 23:59 的格式。');
      }
      const weekly = rule.type === 'bedside';
      const minimum = weekly ? 0 : -7;
      const maximum = weekly ? 6 : 1;
      if (!Number.isInteger(rule.offsetDays) || rule.offsetDays < minimum || rule.offsetDays > maximum) {
        fail(400, weekly ? '床头带教提醒日期须在周一至周日。' : '提醒日期须在任务日期前 7 天至次日。');
      }
      if (typeof rule.deptId !== 'string') fail(400, '请选择有效的提醒科室。');
      const department = rule.deptId && (state.departments || []).find((item) => item.id === rule.deptId);
      if (rule.deptId && (!department || (rule.enabled && department.active === false))) {
        fail(400, '请选择启用的提醒科室。');
      }
      if (rule.enabled && state.reminderRules.some((item) => item.id !== rule.id && item.enabled
          && item.type === rule.type && item.deptId === rule.deptId
          && item.at === rule.at && item.offsetDays === rule.offsetDays && Boolean(item.atWindowEnd) === atWindowEnd)) {
        fail(409, '相同的启用提醒规则已存在。');
      }
      const changed = existing && ['type', 'deptId', 'at', 'offsetDays', 'atWindowEnd'].some((key) => existing[key] !== rule[key]);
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
    if (rule.atWindowEnd) return validDate(task.endDate || task.date) ? task.endDate || task.date : null;
    const base = task.type === 'bedside' ? task.week : task.date;
    if (!validDate(base)) return null;
    const date = RoundStore.addDays(base, rule.offsetDays);
    return task.weeklyTarget && date > task.endDate ? null : date;
  }

  function taskContext(state, task, timestamp) {
    if (!task || !RoundStore.types.includes(task.type)
        || task.active === false || task.cancelledAt) return '任务已取消或不再有效';
    if (!(state.departments || []).some((item) => item.id === task.deptId && item.active !== false)) {
      return '任务科室已停用';
    }
    if (!validDate(task.date) || (task.type === 'bedside' && !validDate(task.week))) return '任务日期无效';
    if (['done', 'late'].includes(statusStore.status(task, state, new Date(timestamp)))) return '任务已完成，取消待处理提醒';
    const cutoff = task.weeklyTarget ? RoundStore.taskTime(task).end : task.type === 'bedside'
      ? dateStart(RoundStore.addDays(task.week, 7))
      : dateStart(RoundStore.addDays(task.date, 2));
    if (timestamp < cutoff) return '';
    return RoundStore.directReportTypes.includes(task.type) ? '已过该任务的提醒时段' : '任务上报期限已结束';
  }

  function obsoleteJob(state, job, task, rule, recipient, timestamp) {
    const invalid = taskContext(state, task, timestamp);
    if (invalid) return invalid;
    if (!rule?.enabled || rule.type !== task.type || (rule.deptId && rule.deptId !== task.deptId)
        || reminderDate(rule, task) !== job.reminderDate) return '提醒规则已停用或已调整';
    if (!eligibleUser(state, recipient, task)) return '接收人员已停用或应用权限已变更';
    return '';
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
        const reason = obsoleteJob(state, job, task, rule, userById.get(job.userId), timestamp);
        if (reason) {
          cancel(job, reason, timestamp);
          cancelled++;
        }
      }
      const seen = new Set(state.notificationJobs.filter(job => job.status !== 'cancelled').map(jobKey));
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
              id: 'notification-' + randomUUID(),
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

  function claim(actor) {
    return adminWrite(actor, () => {
      const state = currentState();
      const timestamp = now();
      const tasks = new Map((state.tasks || []).map(task => [task.id, task]));
      const rules = new Map(state.reminderRules.map(rule => [rule.id, rule]));
      const users = new Map((state.users || []).map(user => [user.id, user]));
      const departments = new Map((state.departments || []).map(dept => [dept.id, dept.name]));
      const jobs = [];
      let changed = false;
      for (const job of state.notificationJobs) {
        if (job.status === 'sending' && timestamp >= Date.parse(job.attemptedAt) + sendLease) {
          setUnconfirmed(job, '发送中断，未收到可确认的钉钉回执。');
          changed = true;
        }
        if (job.status === 'submitted' && timestamp >= Date.parse(job.acceptedAt) + receiptLimit) {
          setUnconfirmed(job, '暂未取得钉钉发送结果，已停止自动查询。');
          changed = true;
        }
        if (jobs.length >= deliveryBatch || (job.nextAttemptAt && timestamp < Date.parse(job.nextAttemptAt))) continue;
        if (job.status === 'submitted') {
          job.nextAttemptAt = new Date(timestamp + pollDelay).toISOString();
          jobs.push({ id: job.id, attemptId: job.attemptId, taskId: job.providerTaskId, recipient: job.providerRecipient });
          changed = true;
        } else if (job.status === 'pending') {
          const task = tasks.get(job.taskId);
          const obsolete = obsoleteJob(state, job, task, rules.get(job.ruleId), users.get(job.userId), timestamp);
          if (obsolete) {
            cancel(job, obsolete, timestamp);
            changed = true;
            continue;
          }
          const recipient = directoryFor(job.userId);
          if (!recipient) {
            if (job.channelStatus !== 'unbound') {
              Object.assign(job, { channelStatus: 'unbound', reason: '接收人员尚未绑定钉钉员工 ID。' });
              changed = true;
            }
            continue;
          }
          const type = RoundStore.labels[task.type];
          const title = task.title ? '「' + task.title + '」' : '';
          const message = `${departments.get(job.deptId) || '本科室'}有一项${type}任务${title}（计划日期 ${task.date}）。请在医院教学查房系统查看待办。`;
          Object.assign(job, { status: 'sending', channelStatus: 'sending', attemptId: randomUUID(),
            attemptedAt: new Date(timestamp).toISOString(), attempts: (job.attempts || 0) + 1, reason: '' });
          jobs.push({ id: job.id, attemptId: job.attemptId, recipient, message, wardTaskId: task.id });
          changed = true;
        }
      }
      if (changed) write(state);
      return jobs;
    });
  }

  function setUnconfirmed(job, reason) {
    Object.assign(job, { status: 'unconfirmed', channelStatus: 'unconfirmed', reason });
  }

  function recordDelivery(actor, claimed, result) {
    return adminWrite(actor, () => {
      const state = currentState();
      const job = state.notificationJobs.find(item => item.id === claimed.id && item.attemptId === claimed.attemptId);
      if (!job || !['sending', 'submitted'].includes(job.status)) return;
      const timestamp = now();
      const checkedAt = new Date(timestamp).toISOString();
      if (result.status === 'accepted') {
        Object.assign(job, { status: 'submitted', channelStatus: 'processing', providerTaskId: result.taskId,
          providerRecipient: claimed.recipient, acceptedAt: checkedAt, reason: '钉钉已受理，等待发送结果。',
          nextAttemptAt: new Date(timestamp + pollDelay).toISOString() });
      } else if (result.status === 'sent') {
        Object.assign(job, { status: 'sent', channelStatus: 'sent', sentAt: checkedAt, reason: '钉钉回执确认已发送。' });
      } else if (result.status === 'processing') {
        job.reason = result.reason || '钉钉已受理，等待发送结果。';
      } else if (result.status === 'uncertain') {
        setUnconfirmed(job, result.reason);
      } else if (result.status === 'retry' && job.attempts < maxAttempts) {
        Object.assign(job, { status: 'pending', channelStatus: 'retry', reason: result.reason,
          nextAttemptAt: new Date(timestamp + pollDelay * (2 ** (job.attempts - 1))).toISOString() });
        delete job.providerTaskId;
        delete job.providerRecipient;
      } else {
        Object.assign(job, { status: 'failed', channelStatus: 'failed', reason: result.reason });
      }
      write(state);
    });
  }

  async function deliver(actor, delivery) {
    if (!delivery.configured) return {};
    const jobs = claim(actor);
    const outcomes = await Promise.all(jobs.map(async job => {
      let result;
      try {
        result = job.taskId ? await delivery.result(job)
          : { status: 'accepted', taskId: await delivery.send(job) };
      } catch (cause) {
        result = { status: job.taskId ? 'processing' : (cause.disposition || 'uncertain'),
          reason: cause.disposition ? cause.message : '服务暂未返回可确认的发送结果。' };
      }
      recordDelivery(actor, job, result);
      return result.status;
    }));
    const current = currentState().notificationJobs;
    return {
      channelStatus: 'configured', pending: current.filter(job => job.status === 'pending').length,
      submitted: outcomes.filter(status => status === 'accepted').length,
      sent: outcomes.filter(status => status === 'sent').length
    };
  }

  return { saveReminder, run, deliver };
}

module.exports = { createReminders };
