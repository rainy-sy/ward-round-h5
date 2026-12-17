'use strict';

const { randomUUID } = require('node:crypto');
const RoundStore = require('../web/store');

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

function mayReceive(state,user,task) {
  if (!user || user.active===false || user.role!=='staff' || user.deptId!==task.deptId) return false;
  const app = state.applications?.find(a=>a.id===task.type);
  if (app && (app.enabled===false || !(app.allowedRoles||['staff']).includes('staff'))) return false;
  if(!state.userApplications || !Object.hasOwn(state.userApplications,user.id))return true;
  const allowed=state.userApplications[user.id];
  return Array.isArray(allowed) && allowed.includes(task.type);
}

// Use stable identities, never guess based on a teacher's name.
function recipients(state,task) {
  if (!task) return [];
  const assigned = new Set(task.teacherIds || []);
  const users = (state.users||[]).filter(u=>mayReceive(state,u,task));
  const targets = users.filter(u=>assigned.has(u.id));
  if (!assigned.size || targets.length<assigned.size || targets.some(u=>u.canSubmit===false))
    return users.filter(u=>assigned.has(u.id) || u.canSubmit!==false);
  return targets;
}

function enqueue(state,task,userId,event,message,timestamp) {
  const now = new Date(timestamp).toISOString();
  const queue = state.notificationJobs ??= [];
  const today = RoundStore.today(timestamp);
  if (queue.length>=queueLimit) {
    const i=queue.findIndex(j=>j.reminderDate<today && !['sending','submitted'].includes(j.status));
    if (i<0) fail(409,'今日通知已达上限，请联系管理员。');
    queue.splice(i,1);
  }
  queue.push({id:'notification-'+randomUUID(),ruleId:'event:'+event,taskId:task.id,userId,
    event, message, type:task.type, deptId:task.deptId, reminderDate:today,
    scheduledAt:now,createdAt:now,status:'pending',channelStatus:'unconfigured',reason:channelReason});
}

function notifyChange(state, before, rules, input, timestamp, effective, cancelled) {
  const item = rules[0];
  const previous = recipients(state,before);
  const targets = recipients(state,item);
  const describe = r=>[state.departments.find(d=>d.id===r.deptId)?.name,RoundStore.labels[r.type],r.title].filter(Boolean).join(' · ');
  for (const job of state.notificationJobs||[]) {
    if (job.status!=='pending' || job.event==='cancel') continue;
    if (state.tasks.some(t=>t.id===job.taskId && t.cancelledAt)) Object.assign(job,{status:'cancelled',
      cancelledAt:new Date(timestamp).toISOString(),reason:'排班已调整'});
  }
  if (cancelled?.length) {
    const recipientsById = new Map(cancelled.flatMap(task=>recipients(state,task).map(u=>[u.id,u])));
    const message = describe(before)+' · 该组已取消未到期且未提交的场次，请查看最新排班。';
    for (const id of recipientsById.keys()) enqueue(state,before,id,'cancel',message,timestamp);
    return;
  }
  for (const u of previous) if (!targets.some(t=>t.id===u.id)) {
    const when = input.scope==='following' ? (effective || before.date)+' 起的安排' : before.date+' 的安排';
    enqueue(state,before,u.id,'cancel',describe(before)+' '+when+'已取消或改派。',timestamp);
  }
  if (!item) return;
  const schedule = item.cycle ? item.startDate+' 起，'+RoundStore.cycleLabels[item.cycle]+' '+item.weeklyTarget+' 次'
    : item.frequency==='once' ? rules.map(r=>r.startDate).join('、')
      : item.startDate+' 起，'+RoundStore.recurrenceLabel(rules);
  const first = state.tasks.find(t=>t.ruleId===item.id && !t.cancelledAt);
  if (!first) fail(400,'所选日期范围内没有可执行的任务。');
  for (const u of targets) {
    const changed = previous.some(p=>p.id===u.id);
    enqueue(state,first,u.id,changed?'change':'create',(changed?'任务调整':'新任务')+' · '+describe(item)+'，'+schedule+
      (item.endDate && item.frequency!=='once'?'，至 '+item.endDate:'')+'。请在教学工作台查看。',timestamp);
  }
}

function defaultRules() {
  return RoundStore.scheduledTypes.flatMap(type=>[0,1].map(offsetDays=>({
    id:'default:'+type+':'+offsetDays, type, deptId:'', at:'09:00', offsetDays, enabled:true, deadline:true, builtin:true
  })));
}

function rulesFor(state) {
  const saved=(state.reminderRules || []).filter(r=>RoundStore.scheduledTypes.includes(r.type)
    && !(r.type==='bedside' && r.offsetDays>1));
  return [...saved,...defaultRules().filter(rule=>!saved.some(s=>s.id===rule.id))];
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
      const existing = fields.id ? rulesFor(state).find((item) => item.id === fields.id) : null;
      if (fields.id && !existing) fail(404, '找不到这条提醒规则。');
      const rule = {
        id: existing?.id || 'reminder-' + randomUUID(),
        type: fields.type === undefined ? existing?.type : fields.type,
        deptId: fields.deptId === undefined ? existing?.deptId ?? '' : fields.deptId,
        at: fields.at === undefined ? existing?.at : fields.at,
        offsetDays: fields.offsetDays === undefined ? existing?.offsetDays : fields.offsetDays,
        enabled: fields.enabled === undefined ? existing?.enabled ?? true : fields.enabled
      };
      if (!RoundStore.scheduledTypes.includes(rule.type)) fail(400, '仅教学查房和床头带教可设置任务提醒。');
      if (rule.type === 'non-teaching' && (!existing || rule.enabled)) fail(400, '非教学日查房不设任务提醒。');
      const atWindowEnd = fields.atWindowEnd ?? existing?.atWindowEnd ?? false;
      if (typeof atWindowEnd !== 'boolean') fail(400, '提醒日期模式无效。');
      if (atWindowEnd) rule.atWindowEnd = true;
      if (typeof rule.enabled !== 'boolean') fail(400, '提醒启用状态格式不正确。');
      if (typeof rule.at !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.at)) {
        fail(400, '提醒时间须使用 00:00 至 23:59 的格式。');
      }
      if (existing?.builtin) {
        if (rule.type!==existing.type || rule.deptId || rule.offsetDays!==existing.offsetDays || atWindowEnd) fail(400,'默认提醒仅支持修改时间和启用状态。');
        rule.builtin = rule.deadline = true;
      }
      if (!Number.isInteger(rule.offsetDays) || rule.offsetDays < -7 || rule.offsetDays > 1) {
        fail(400,'提醒日期须在任务日期前 7 天至次日。');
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
      if (existing && state.reminderRules.includes(existing)) state.reminderRules[state.reminderRules.indexOf(existing)] = rule;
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


  function reminderDate(rule, task) {
    if (!validDate(task.date) || task.weeklyTarget) return null;
    return RoundStore.addDays(task.date, rule.atWindowEnd ? 0 : rule.offsetDays);
  }

  function taskContext(state, task, timestamp) {
    if (!task || !RoundStore.scheduledTypes.includes(task.type) || task.weeklyTarget
        || task.active === false || task.cancelledAt) return '任务已取消或不再有效';
    if (task.type === 'non-teaching') return '非教学日查房不设任务提醒';
    if (!(state.departments || []).some((item) => item.id === task.deptId && item.active !== false)) {
      return '任务科室已停用';
    }
    if (!validDate(task.date)) return '任务日期无效';
    if (['done','expired'].includes(statusStore.status(task, state, new Date(timestamp)))) return '任务已上报，取消待处理提醒';
    const cutoff = RoundStore.taskTime(task).end;
    if (timestamp < cutoff) return '';
    return '已超过计入完成的时限';
  }

  function obsoleteJob(state, job, task, rule, recipient, timestamp) {
    if (job.event) {
      if (RoundStore.today(timestamp)!==job.reminderDate) return '已过通知日期';
      if (!recipient || recipient.active===false) return '接收账号不可用';
      if (job.event==='digest') return recipient.role==='admin' ? '' : '已无教务权限';
      if (!mayReceive(state,recipient,job)) return '接收范围已变更';
      if (job.event==='cancel') return '';
      if (!task || task.cancelledAt || !recipients(state,task).some(u=>u.id===recipient.id)) return '安排已变更';
      return '';
    }
    const invalid = taskContext(state, task, timestamp);
    if (invalid) return invalid;
    // 排班次日开始后，不能再投递截止日前积压的普通提醒。次日有独立的提醒。
    const { normalEnd } = RoundStore.taskTime(task);
    if (timestamp >= normalEnd && dateStart(job.reminderDate) < normalEnd) return '已到排班次日，原提醒失效';
    if (!rule?.enabled || rule.type !== task.type || (rule.deptId && rule.deptId !== task.deptId)
        || reminderDate(rule, task) !== job.reminderDate) return '提醒规则已停用或已调整';
    if (!recipients(state,task).some(u=>u.id===recipient?.id)) return '接收人员已停用或应用权限已变更';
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
      const ruleById = new Map(rulesFor(state).map((rule) => [rule.id, rule]));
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
      let digests = 0;
      if (timestamp>=dateStart(today)+9*3600000) {
        const missed = state.tasks.filter(t=>(t.ruleId || t.source) && RoundStore.scheduledTypes.includes(t.type) && !t.weeklyTarget && !t.cancelledAt && RoundStore.taskTime(t).end===dateStart(today)
          && statusStore.status(t,state,new Date(timestamp))==='overdue');
        const departments = [...new Set(missed.map(t=>state.departments.find(d=>d.id===t.deptId)?.name))];
        for (const admin of state.users.filter(u=>u.role==='admin' && u.active!==false)) {
          if (!missed.length || state.notificationJobs.some(j=>j.event==='digest' && j.userId===admin.id && j.reminderDate===today)) continue;
          enqueue(state,{id:'digest:'+today},admin.id,'digest','今日新增逾期 '+missed.length+' 项，涉及'+departments.slice(0,10).join('、')+'。请到「管理设置 → 排班」查看。',timestamp);
          digests++;
        }
      }
      const seen = new Set(state.notificationJobs.filter(job => job.status !== 'cancelled').map(jobKey));
      const todayJobs = state.notificationJobs.filter((job) => job.reminderDate === today);
      let created = digests;
      let skipped = 0;
      for (const rule of rulesFor(state).filter((item) => item.enabled)) {
        for (const task of state.tasks || []) {
          if (task.type !== rule.type || (rule.deptId && rule.deptId !== task.deptId)) continue;
          if (rule.builtin && !task.mode && !task.ruleId) continue;
          const date = reminderDate(rule, task);
          if (date !== today || timestamp < Date.parse(date + 'T' + rule.at + ':00+08:00')
              || taskContext(state, task, timestamp)) continue;
          if (rule.builtin && [...ruleById.values()].some(r=>!r.builtin && r.enabled && r.type===rule.type
            && (!r.deptId || r.deptId===task.deptId) && reminderDate(r,task)===date)) continue;
          for (const recipient of recipients(state,task)) {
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
      const rules = new Map(rulesFor(state).map(rule => [rule.id, rule]));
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
          const type = RoundStore.labels[job.type];
          const title = task?.title ? '「' + task.title + '」' : '';
          let message = job.message;
          if (!message) {
            const window = RoundStore.taskTime(task);
            const timing = RoundStore.isCountTask(task)
              ? `${task.startDate} 至 ${task.endDate}，目标 ${task.weeklyTarget || 1} 次`
              : `计划日期 ${task.date}`;
            const action = timestamp >= window.normalEnd ? '请在今天结束前提交，超时只留记录。' : '';
            message = `${departments.get(job.deptId) || '本科室'}有一项${type}任务${title}（${timing}）。${action}请在医院教学查房系统查看待办。`;
          }
          Object.assign(job, { status: 'sending', channelStatus: 'sending', attemptId: randomUUID(),
            attemptedAt: new Date(timestamp).toISOString(), attempts: (job.attempts || 0) + 1, reason: '' });
          jobs.push({ id: job.id, attemptId: job.attemptId, recipient, message, wardTaskId: job.taskId });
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

module.exports = { createReminders, notifyChange, rulesFor };
