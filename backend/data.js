'use strict';

const { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } = require('node:crypto');
const upsert = require('./upsert');
const RoundStore = require('../web/store.js');
const { createCatalog, defaultApplications } = require('./catalog');
const { createReminders } = require('./reminders');

const dayMs = 86_400_000;
const sessionLifeMs = 12 * 60 * 60 * 1000;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const defaultPasswords = Object.freeze({
  admin: '123456',
  'teacher1': '123456',
  'teacher2': '123456',
  'teacher3': '123456'
});

function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
}

function dateValue(date) {
  if (typeof date !== 'string' || !datePattern.test(date)) return NaN;
  const milliseconds = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString().slice(0, 10) !== date) return NaN;
  return milliseconds;
}

function queryRange(from, to, today) {
  const start = from ?? RoundStore.addDays(today, -35);
  const end = to ?? RoundStore.addDays(today, 56);
  const first = dateValue(start);
  const last = dateValue(end);
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) {
    fail(400, '请选择有效的查询日期范围。');
  }
  if (last - first >= 366 * dayMs) fail(400, '一次最多查询 366 天。');
  return { start, end };
}

function recordObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '请求内容格式不正确。');
  return input;
}

function textField(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    fail(400, label + '格式不正确。');
  }
  return value.trim();
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function hashPassword(password) {
  const salt = randomBytes(16);
  return { salt, hash: scryptSync(password, salt, 32) };
}

function applyStore(operation) {
  try {
    return operation();
  } catch (error) {
    if (error.status || error.cause || error.code || error.constructor !== Error) throw error;
    fail(400, error.message);
  }
}

function createData({ databasePath, mysql, passwords, clock = () => new Date(), initialState }) {
  const db = mysql ? require('./mysql').createMysql(mysql) : new (require('node:sqlite').DatabaseSync)(databasePath);

  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = operation();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  function time() {
    const now = new Date(clock()).getTime();
    if (!Number.isFinite(now)) throw new Error('服务端时间无效。');
    return now;
  }

  try {
    if (!mysql) db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS app_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS app_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS app_sessions_expiry ON app_sessions(expires_at);
      CREATE TABLE IF NOT EXISTS app_users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        dept_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'staff')),
        active INTEGER NOT NULL CHECK (active IN (0, 1))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS app_credentials (
        user_id TEXT PRIMARY KEY REFERENCES app_users(id),
        salt BLOB NOT NULL,
        password_hash BLOB NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS app_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_id TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        at TEXT NOT NULL,
        reason TEXT NOT NULL,
        before_json TEXT,
        after_json TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS app_late_grants (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        dept_id TEXT NOT NULL,
        authorized_by TEXT NOT NULL,
        authorized_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        reason TEXT NOT NULL,
        used_at TEXT,
        record_id TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS app_late_grants_task ON app_late_grants(task_id, expires_at);
    `);
    const getValue = db.prepare('SELECT value FROM app_state WHERE "key" = ?');
    const setValue = upsert(db,'app_state','key',['value']);
    const previousRuleChanges = db.prepare(`
      SELECT entity_id, at, before_json FROM app_audit
      WHERE entity_type = 'rule' AND action IN ('rule.update', 'rule.disable') AND before_json IS NOT NULL
      ORDER BY id
    `);
    const submittedBy = db.prepare(`
      SELECT entity_id AS recordId, actor_id AS userId, actor_name AS name
      FROM app_audit WHERE entity_type = 'record' AND action = 'record.submit' ORDER BY id
    `);
    function readPreviousRuleChanges() {
      return previousRuleChanges.all().flatMap(({ entity_id, at, before_json }) => {
        const time = Date.parse(at);
        if (!Number.isFinite(time)) return [];
        let before;
        try { before = JSON.parse(before_json); } catch { return []; }
        if (before?.id !== entity_id || !['teaching', 'bedside'].includes(before.type)
            || !Number.isFinite(dateValue(before.startDate)) || !/^[0-6]$/.test(String(before.weekday))
            || (before.generateFrom && !Number.isFinite(dateValue(before.generateFrom)))) return [];
        return [{ before, date: RoundStore.today(time) }];
      });
    }
    const store = RoundStore.create({
      getItem: (key) => getValue.get(key)?.value ?? null,
      setItem: (key, value) => setValue.run(key, value)
    }, clock, readPreviousRuleChanges, initialState);
    const selectUser = db.prepare('SELECT id, name, dept_id AS deptId, role, active FROM app_users WHERE id = ?');
    const allUsers = db.prepare('SELECT id, name, dept_id AS deptId, role, active FROM app_users ORDER BY ' + (mysql ? 'id' : 'rowid'));
    const upsertUser = upsert(db,'app_users','id',['name','dept_id','role','active']);
    const selectCredential = db.prepare('SELECT salt, password_hash FROM app_credentials WHERE user_id = ?');
    const upsertCredential = upsert(db,'app_credentials','user_id',['salt','password_hash']);

    function safeUser(row) {
      return row ? { ...row, active: Boolean(row.active) } : null;
    }

    function writeSnapshot(snapshot) {
      setValue.run('teaching-rounds-demo-v1', JSON.stringify(snapshot));
    }

    function saveHistoricalTeacherNames(snapshot) {
      const names = new Map((snapshot.users || []).map(user => [user.id, user.name]));
      for (const teacher of snapshot.teachers || []) names.set(teacher.id, teacher.name);
      const referenced = new Set();
      for (const record of snapshot.records || []) {
        for (const version of [record, ...(record.revisions || []).map(revision => revision.previous)]) {
          if (!version?.teacherId) continue;
          for (const id of RoundStore.teacherIds(version)) referenced.add(id);
          if (!version.teacherName && names.has(version.teacherId)) version.teacherName = names.get(version.teacherId);
        }
      }
      return referenced;
    }

    function saveHistoricalReporterNames(snapshot) {
      const records = (snapshot.records || []).filter(record => record.userId && !record.reporterName);
      if (!records.length) return;
      const submissions = new Map(submittedBy.all().map(entry => [entry.recordId, entry]));
      const users = new Map((snapshot.users || []).map(user => [user.id, user.name]));
      for (const record of records) {
        const submission = submissions.get(record.id);
        const name = (submission?.userId === record.userId && submission.name) || users.get(record.userId);
        if (name) record.reporterName = name;
      }
    }

    function syncUsers(snapshot, changedUser) {
      const referenced = saveHistoricalTeacherNames(snapshot);
      saveHistoricalReporterNames(snapshot);
      const eligibility = new Map((snapshot.users || []).map(user => [user.id, user.canTeach]));
      if (changedUser) eligibility.set(changedUser.id, changedUser.canTeach);
      const reporting = new Map((snapshot.users || []).map(user => [user.id, user.canSubmit]));
      if (changedUser) reporting.set(changedUser.id, changedUser.canSubmit);
      const users = allUsers.all().map(row => {
        const user = safeUser(row);
        if (user.role === 'staff' && reporting.get(user.id) === false) user.canSubmit = false;
        return user.role === 'staff' && eligibility.get(user.id) === false ? { ...user, canTeach: false } : user;
      });
      // Existing records keep their own teacher name and department even if the account moves.
      const current = users
        .filter((user) => user.role !== 'admin' && user.id !== 'phone' && user.canTeach !== false)
        .map((user) => ({...snapshot.teachers.find(t=>t.id===user.id),id:user.id,name:user.name,deptId:user.deptId,active:user.active!==false}));
      const currentIds = new Set(current.map(user => user.id));
      const accountIds = new Set(users.map(user => user.id));
      const seedAliases = new Map([['teacher-surgery', 'teacher2'], ['teacher-pediatrics', 'teacher3']]);
      for (const teacher of snapshot.teachers || []) {
        if (!teacher?.id || currentIds.has(teacher.id)) continue;
        const matchingSeedAccount = current.find(item => item.id === seedAliases.get(teacher.id)
          && item.name === teacher.name && item.deptId === teacher.deptId);
        if (accountIds.has(teacher.id) || matchingSeedAccount) {
          const account=users.find(u=>u.id===teacher.id);
          if (teacher.externalId && account?.role==='admin') current.push({...teacher,active:account.active!==false});
          else if (referenced.has(teacher.id)) current.push({ ...teacher, active: false });
        } else {
          current.push(teacher);
        }
      }
      snapshot.users = users;
      snapshot.teachers = current;
      writeSnapshot(snapshot);
    }

    function validPassword(password) {
      return typeof password === 'string' && password.trim().length > 0 && Buffer.byteLength(password) <= 1024;
    }

    transaction(() => {
      const initial = store.read();
      if (db.prepare('SELECT count(*) AS count FROM app_users').get().count === 0) {
        for (const user of initial.users) {
          upsertUser.run(user.id, user.name, user.deptId, user.role, user.active === false ? 0 : 1);
        }
      }
      if (!db.prepare('SELECT value FROM app_meta WHERE "key" = ?').get('credentials_initialized')) {
        const supplied = passwords instanceof Map ? passwords : Object.entries(passwords ?? {});
        for (const [username, password] of supplied) {
          if (!selectUser.get(username)) throw new Error('登录配置包含未知的用户。');
          if (!validPassword(password)) throw new Error('登录配置包含无效的密码。');
          if (!selectCredential.get(username)) {
            const { salt, hash } = hashPassword(password);
            upsertCredential.run(username, salt, hash);
          }
        }
        db.prepare('INSERT INTO app_meta ("key", value) VALUES (?, ?)').run('credentials_initialized','1');
      }
      syncUsers(initial);
      initial.activityPlans ??= [];
      initial.applications ??= defaultApplications();
      writeSnapshot(initial);
    });

    const dummyCredential = hashPassword(randomBytes(32));
    const selectSession = db.prepare('SELECT user_id FROM app_sessions WHERE token_hash = ? AND expires_at > ?');
    const insertSession = db.prepare('INSERT INTO app_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)');
    const deleteSession = db.prepare('DELETE FROM app_sessions WHERE token_hash = ?');
    const deleteExpired = db.prepare('DELETE FROM app_sessions WHERE expires_at <= ?');
    const deleteUserSessions = db.prepare('DELETE FROM app_sessions WHERE user_id = ?');
    const selectMeta = db.prepare('SELECT value FROM app_meta WHERE "key" = ?');
    const upsertMeta = upsert(db,'app_meta','key',['value']);
    const insertAudit = db.prepare(`
      INSERT INTO app_audit
        (actor_id, actor_name, action, entity_type, entity_id, at, reason, before_json, after_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    function auditEntry(actor, action, entityType, entityId, before, after, reason = '') {
      insertAudit.run(actor.id, actor.name, action, entityType, entityId, new Date(time()).toISOString(), reason,
        before === undefined ? null : JSON.stringify(before), after === undefined ? null : JSON.stringify(after));
    }

    function auditRows() {
      return db.prepare(`
        SELECT id, actor_id AS actorId, actor_name AS actorName, action, entity_type AS entityType,
          entity_id AS entityId, at, reason, before_json, after_json
        FROM app_audit ORDER BY id DESC LIMIT 100
      `).all().map(({ before_json, after_json, ...row }) => ({
        ...row, before: before_json === null ? null : JSON.parse(before_json),
        after: after_json === null ? null : JSON.parse(after_json)
      }));
    }

    function grantRows() {
      return db.prepare(`
        SELECT id, task_id AS taskId, dept_id AS deptId, authorized_by AS authorizedBy,
          authorized_at AS authorizedAt, expires_at AS expiresAt, reason,
          used_at AS usedAt, record_id AS recordId
        FROM app_late_grants ORDER BY authorized_at DESC, id
      `).all();
    }

    function login(username, password) {
      if (typeof username !== 'string' || typeof password !== 'string' || Buffer.byteLength(password) > 1024) return null;
      const credential = selectCredential.get(username);
      const comparison = credential
        ? { salt: credential.salt, hash: credential.password_hash } : dummyCredential;
      const hash = scryptSync(password, comparison.salt, comparison.hash.length);
      if (!timingSafeEqual(hash, comparison.hash) || !credential) return null;
      const user = safeUser(selectUser.get(username));
      if (!user?.active) return null;

      const token = randomBytes(32).toString('base64url');
      const now = time();
      const authenticated = transaction(() => {
        const currentCredential = selectCredential.get(username);
        const currentUser = safeUser(selectUser.get(username));
        if (!currentUser?.active || !currentCredential
            || !Buffer.from(currentCredential.password_hash).equals(Buffer.from(credential.password_hash))
            || !Buffer.from(currentCredential.salt).equals(Buffer.from(credential.salt))) return null;
        deleteExpired.run(now);
        insertSession.run(tokenHash(token), user.id, now + sessionLifeMs);
        return currentUser;
      });
      return authenticated ? { token, user: authenticated } : null;
    }

    function authenticate(token) {
      if (typeof token !== 'string' || !tokenPattern.test(token)) return null;
      const session = selectSession.get(tokenHash(token), time());
      if (!session || !selectCredential.get(session.user_id)) return null;
      const user = safeUser(selectUser.get(session.user_id));
      return user?.active ? user : null;
    }

    function dingtalkBindings() {
      const bindings = Object.create(null);
      try {
        const parsed = JSON.parse(selectMeta.get('dingtalk_bindings')?.value || '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [openId, value] of Object.entries(parsed)) {
            const binding = typeof value === 'string' ? { userId: value } : value;
            if (typeof binding?.userId === 'string') bindings[openId] = binding;
          }
        }
      } catch { /* An invalid saved value has no usable bindings. */ }
      return bindings;
    }

    function dingtalkNotificationRecipient(userId) {
      const directory=store.read().teachers.find(t=>t.id===userId && t.externalId && t.active!==false && !t.mock);
      return directory?.externalId || Object.values(dingtalkBindings()).find(binding => binding.userId === userId && binding.dingUserId)?.dingUserId || '';
    }

    function saveDingtalkBinding(actor, input) {
      return transaction(() => {
        const admin = authorizeAdmin(actor);
        const fields = recordObject(input);
        const openId = textField(fields.openId, '钉钉用户标识', 128);
        const userId = textField(fields.userId, '本系统登录账号', 64);
        const target = safeUser(selectUser.get(userId));
        if (!target) fail(404, '找不到要绑定的本系统账号。');
        const bindings = dingtalkBindings();
        const previous = bindings[openId];
        let dingUserId;
        if (fields.dingUserId === undefined) {
          dingUserId = previous?.userId === userId ? previous.dingUserId : undefined;
        } else if (fields.dingUserId != null && fields.dingUserId !== '') {
          dingUserId = textField(fields.dingUserId, '钉钉企业成员 ID', 128);
          if (/[,\s\x00-\x1f\x7f]/.test(dingUserId)) fail(400, '钉钉企业成员 ID 格式无效。');
        }
        if (dingUserId && Object.entries(bindings).some(([key, binding]) => key !== openId && binding.dingUserId &&
          (binding.userId === userId ? binding.dingUserId !== dingUserId : binding.dingUserId === dingUserId))) {
          fail(409, '钉钉企业成员 ID 与已有账号绑定冲突。');
        }
        bindings[openId] = { userId, dingUserId };
        upsertMeta.run('dingtalk_bindings', JSON.stringify(bindings));
        auditEntry(admin, 'integration.dingtalk.bind', 'user', userId, previous, { openId, dingUserId });
        return { openId, userId, dingUserId, name: target.name };
      });
    }

    function removeDingtalkBinding(actor, openId) {
      return transaction(() => {
        const admin = authorizeAdmin(actor);
        if (typeof openId !== 'string' || !openId) fail(400, '钉钉用户标识无效。');
        const bindings = dingtalkBindings();
        const removed = bindings[openId];
        if (!removed) fail(404, '找不到这条钉钉绑定。');
        delete bindings[openId];
        upsertMeta.run('dingtalk_bindings', JSON.stringify(bindings));
        auditEntry(admin, 'integration.dingtalk.unbind', 'user', removed.userId, { openId, dingUserId: removed.dingUserId }, undefined);
        return { openId, userId: removed.userId };
      });
    }

    function listDingtalkBindings(actor) {
      authorizeAdmin(actor);
      return Object.entries(dingtalkBindings()).map(([openId, { userId, dingUserId }]) => {
        const user = safeUser(selectUser.get(userId));
        return { openId, userId, dingUserId, name: user?.name || userId, active: user?.active ?? false };
      });
    }

    function loginByDingtalk(openId) {
      if (typeof openId !== 'string' || !openId || openId.length > 128) return null;
      const userId = dingtalkBindings()[openId]?.userId;
      if (!userId) return null;
      return employeeSession(userId);
    }

    function loginByEmployee(id){
      if(!id || typeof id!=='string')return null;
      const binding=Object.values(dingtalkBindings()).find(b=>b.dingUserId===id);
      const teacher=store.read().teachers.find(t=>t.active!==false && !t.mock && t.externalId===id);
      const userId=binding?.userId || teacher?.id;
      return userId ? employeeSession(userId) : null;
    }
    function employeeSession(userId){
      const bound = safeUser(selectUser.get(userId));
      if (!bound?.active || !selectCredential.get(userId)) return null;
      const token = randomBytes(32).toString('base64url');
      const now = time();
      const ok = transaction(() => {
        const current = safeUser(selectUser.get(userId));
        if (!current?.active || !selectCredential.get(userId)) return false;
        deleteExpired.run(now);
        insertSession.run(tokenHash(token), userId, now + sessionLifeMs);
        return true;
      });
      return ok ? { token, user: bound } : null;
    }

    function changeMember(actor,input) {
      const body = recordObject(input);
      const user=store.read().users.find(u=>u.id===body.id);
      if(body.role==='admin'||body.role==='staff'){
        authorizeAdmin(actor);
        if(!user?.active) fail(400,'请选择启用的组织成员。');
        return saveUser(actor,{id:user.id,name:user.name,deptId:user.deptId,role:body.role});
      }
      return adminWrite(actor,()=>{
        const state=store.read();
        if(!user && !state.teachers.some(t=>t.id===body.id))fail(404,'找不到该成员。');
        if(typeof body.title!=='string'||body.title.trim().length>50) fail(400,'职称最多 50 个字。');
        const title=body.title.trim();
        const old=state.memberTitles?.[body.id];
        state.memberTitles={...state.memberTitles,[body.id]:title};
        auditEntry(userFor(actor),'member.title','user',body.id,{title:old},{title});
        writeSnapshot(state);
        return {title};
      });
    }
    function hasDefaultCredentials(allowedUserIds) {
      if (allowedUserIds !== undefined
          && (!Array.isArray(allowedUserIds) || allowedUserIds.some((id) => typeof id !== 'string'))) {
        throw new Error('访问账号列表格式不正确。');
      }
      const allowed = allowedUserIds === undefined ? null : new Set(allowedUserIds);
      return Object.entries(defaultPasswords).some(([id, password]) => {
        if (allowed && !allowed.has(id)) return false;
        if (!selectUser.get(id)?.active) return false;
        const credential = selectCredential.get(id);
        if (!credential) return false;
        const hash = scryptSync(password, credential.salt, credential.password_hash.length);
        return timingSafeEqual(hash, credential.password_hash);
      });
    }

    function logout(token) {
      if (typeof token === 'string' && tokenPattern.test(token)) deleteSession.run(tokenHash(token));
    }

    function userFor(actor) {
      const user = typeof actor?.id === 'string' ? safeUser(selectUser.get(actor.id)) : null;
      if (!user?.active || !selectCredential.get(user.id)) fail(401, '请先登录。');
      return user;
    }

    function canUse(user, type) {
      if (user.role === 'admin') return true;
      const snapshot = store.read();
      const application = (snapshot.applications || defaultApplications()).find(item => item.id === type);
      const personal = personalApplications(snapshot, user.id);
      return Boolean(application && application.enabled !== false && (application.allowedRoles || ['admin', 'staff']).includes(user.role)
        && (!personal || personal.includes(type)));
    }

    function personalApplications(snapshot, id) {
      if (!snapshot.userApplications || !Object.hasOwn(snapshot.userApplications, id)) return undefined;
      return Array.isArray(snapshot.userApplications[id]) ? snapshot.userApplications[id] : [];
    }

    function requireReporting(user) {
      if (user.role !== 'admin' && store.read().users.find(u => u.id === user.id)?.canSubmit === false)
        fail(403, '当前账号只能查看，请联系本科室有上报权限的老师。');
    }

    function requireApplication(user, type) {
      if (!['teaching', 'non-teaching', 'bedside', 'other'].includes(type)) fail(400, '请选择有效的业务类型。');
      requireReporting(user);
      if (!canUse(user, type)) fail(403, '当前账号没有此应用的使用权限。');
    }

    function state(actor, from, to, statsType) {
      const { start, end } = queryRange(from, to, RoundStore.today(time()));
      return transaction(() => {
        const user = userFor(actor, store.read());
        const includeRanks=RoundStore.scheduledTypes.includes(statsType) && canUse(user,statsType);
        store.ensureTasks(includeRanks?RoundStore.addDays(start,-13):start,end);
        const snapshot = store.read();
        saveHistoricalTeacherNames(snapshot);
        saveHistoricalReporterNames(snapshot);
        const { departments, users, teachers, activityTypes, rules:allRules, tasks:allTasks, records, applications = defaultApplications(), userApplications = {},
          reminderRules = [], notificationJobs = [], notificationQueueInfo = null } = snapshot;
        // Older count-based plans and unscheduled activity assignments remain in the archive.
        const visible = item=>RoundStore.scheduledTypes.includes(item.type) && !item.weeklyTarget;
        const rules = allRules.filter(visible), tasks=allTasks.filter(visible), activityPlans=[];
        const byId=new Map(tasks.map(t=>[t.id,t]));
        for(const record of records){
          record.completion=RoundStore.recordCompletion(record,byId.get(record.taskId));
        }
        const lateGrants = [];
        const asOf = new Date(time()).toISOString();
        if (snapshot.watermarks) for (const record of records) {
          for (const version of [record, ...(record.revisions || []).map(r => r.previous)]) {
            for (const ref of version.attachments || []) {
              const job = snapshot.watermarks[ref.id];
              if (job) {ref.watermarkStatus=job.status;ref.watermarkError=job.error;}
            }
          }
        }
        const ranking=includeRanks ? RoundStore.assessment(snapshot,statsType,start,end,asOf) : undefined;
        const personalData = {ranking,goals:snapshot.goals||RoundStore.defaultGoals, watermarkFields:snapshot.watermarkFields || RoundStore.defaultWatermark, materials:{}, allowAlbum: snapshot.allowAlbum !== false, drafts: (snapshot.drafts || [])
          .filter(d => d.userId === user.id && (user.role === 'admin' || (d.deptId === user.deptId && canUse(user,d.type))))
          .map(d=>d.taskId && byId.get(d.taskId)?.cancelledAt ? {...d,taskCancelled:true} : d) };
        if (user.role === 'admin') {
          return { ...personalData, memberTitles:snapshot.memberTitles || {}, departments, users, teachers, activityTypes, rules, tasks, records,
            activityPlans, applications, userApplications, auditLogs: auditRows(), lateGrants, asOf,
            reminderRules: require('./reminders').rulesFor(snapshot),
            notificationJobs: [...notificationJobs]
              .sort((first, second) => String(second.createdAt).localeCompare(String(first.createdAt))
                || String(second.id).localeCompare(String(first.id))).slice(0, 100),
            notificationQueueInfo };
        }

        const inDept = (item) => item.deptId === user.deptId;
        const personal = personalApplications({ userApplications }, user.id);
        const permittedType = type => (!personal || personal.includes(type))
          && applications.some(app => app.id === type && app.enabled !== false && app.allowedRoles.includes(user.role));
        return {
          ...personalData,
          departments: departments.filter((item) => item.id === user.deptId),
          users: users.filter(inDept),
          teachers: teachers.filter(inDept),
          activityTypes,
          rules: rules.filter(item => inDept(item) && permittedType(item.type)).map(({ history, ...rule }) => rule),
          tasks: tasks.filter(item => inDept(item) && permittedType(item.type)),
          records: records.filter(item => inDept(item) && permittedType(item.type)),
          activityPlans: activityPlans.filter(item => inDept(item) && permittedType(item.type || 'other')), applications,
          userApplications: { [user.id]: personal || applications.map(item => item.id) },
          auditLogs: [],
          lateGrants: lateGrants.filter(inDept),
          asOf
        };
      });
    }

    function adminWrite(actor, operation) {
      return transaction(() => {
        if (userFor(actor, store.read()).role !== 'admin') fail(403, '此操作需要教务管理员权限。');
        return applyStore(operation);
      });
    }

    function saveRule(actor, input) {
      return adminWrite(actor, () => {
        const { id, type, deptId, weekday, startDate, endDate, frequency, activityTypeId,
          weeklyTarget, windowStart, windowEnd, intervalWeeks, teacherIds } = recordObject(input);
        if (!store.read().departments.some(item => item.id === deptId && item.active !== false)) fail(400, '请选择启用的科室。');
        const before = id ? store.read().rules.find((rule) => rule.id === id) : undefined;
        const rule = store.saveRule({ id, type, deptId, weekday, startDate, endDate, frequency, activityTypeId,
          weeklyTarget, windowStart, windowEnd, intervalWeeks, teacherIds });
        auditEntry(userFor(actor), id ? 'rule.update' : 'rule.create', 'rule', rule.id, before, rule);
        return rule;
      });
    }

    function saveRules(actor, input) {
      return adminWrite(actor, () => {
        const { type, deptIds, weekdays, startDate, endDate, frequency, activityTypeId, intervalWeeks, teacherIds } = recordObject(input);
        if (!Array.isArray(deptIds) || !deptIds.length || deptIds.length > 100 || !Array.isArray(weekdays) || !weekdays.length || weekdays.length > 7
            || deptIds.some(id => typeof id !== 'string') || weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) fail(400, '请选择科室及执行星期。');
        const rules = [], skipped = [];
        for (const deptId of new Set(deptIds)) for (const weekday of new Set(weekdays)) {
          if (!store.read().departments.some(item => item.id === deptId && item.active !== false)) fail(400, '请选择启用的科室。');
          try {
            const rule = store.saveRule({ type, deptId, weekday, startDate, endDate, frequency, activityTypeId, intervalWeeks, teacherIds });
            rules.push(rule);
            auditEntry(userFor(actor), 'rule.create', 'rule', rule.id, undefined, rule);
          } catch (error) {
            if (error.code !== 'RULE_CONFLICT') throw error;
            skipped.push({ deptId, weekday });
          }
        }
        return { rules, skipped };
      });
    }

    function disableRule(actor, id) {
      return adminWrite(actor, () => {
        const before = store.read().rules.find((rule) => rule.id === id);
        const rule = store.disableRule(id);
        if (before?.active) auditEntry(userFor(actor), 'rule.disable', 'rule', rule.id, before, rule);
        return rule;
      });
    }

    function saveTemporaryTask(actor, input) {
      return adminWrite(actor, () => {
        const fields = recordObject(input);
        const before = fields.id && store.read().tasks.find(task => task.id === fields.id && task.source === 'temporary');
        const task = store.saveTemporaryTask(fields);
        if (!(fields.cancel && before?.cancelledAt)) {
          const action = fields.cancel ? 'cancel' : before ? 'update' : 'create';
          auditEntry(userFor(actor), 'temporary-task.' + action, 'temporary-task', task.id, before || undefined, task);
        }
        return task;
      });
    }

    const catalog = createCatalog({ read: store.read, write: writeSnapshot, adminWrite, userFor, auditEntry, clock,
      revokeSessions: id => deleteUserSessions.run(id) });

    const reminders = createReminders({
      read: store.read, write: writeSnapshot, adminWrite, userFor, auditEntry, clock, directoryFor: dingtalkNotificationRecipient,
      prepareTasks() {
        const today = RoundStore.today(time());
        store.ensureTasks(RoundStore.addDays(today, -7), RoundStore.addDays(today, 7));
      }
    });

    function saveUser(actor, input) {
      return adminWrite(actor, () => {
        const snapshot = store.read();
        const actingUser = userFor(actor);
        const fields = recordObject(input);
        const existing = fields.id ? safeUser(selectUser.get(fields.id)) : null;
        if (fields.id && !existing) fail(404, '找不到这名用户。');
        let id = existing?.id;
        if (existing && fields.username !== undefined && fields.username !== existing.id) {
          fail(400, '已有用户的登录账号不能修改。');
        }
        if (!existing) {
          if (fields.username === undefined) id = 'user-' + randomUUID();
          else {
            if (typeof fields.username !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(fields.username)) {
              fail(400, '登录账号须为 3–64 位字母、数字、点、下划线或连字符，并以字母或数字开头。');
            }
            id = fields.username;
          }
          if (selectUser.get(id)) fail(409, '该登录账号已存在。');
        }
        const name = typeof fields.name === 'string' ? fields.name.trim() : '';
        if (!name || name.length > 80) fail(400, '请填写 80 字以内的姓名。');
        if (!['admin', 'staff'].includes(fields.role)) fail(400, '请选择有效角色。');
        if (fields.canTeach !== undefined && typeof fields.canTeach !== 'boolean') fail(400, '带教资格配置无效。');
        if (fields.active !== undefined && typeof fields.active !== 'boolean') fail(400, '用户启用状态格式不正确。');
        const active = fields.active ?? existing?.active ?? true;
        if (!snapshot.departments.some((item) => item.id === fields.deptId && (item.active !== false || (!active && existing?.deptId === item.id)))) fail(400, '请选择启用的科室。');
        if (fields.applicationIds !== undefined && (!Array.isArray(fields.applicationIds) || fields.applicationIds.length > 4
          || fields.applicationIds.some(id => !['teaching', 'non-teaching', 'bedside', 'other'].includes(id)))) fail(400, '应用权限配置无效。');
        const permissionsChanged = fields.applicationIds !== undefined
          && JSON.stringify([...(personalApplications(snapshot, id) || defaultApplications().map(item => item.id))].sort()) !== JSON.stringify([...new Set(fields.applicationIds)].sort());
        if (fields.applicationIds !== undefined) {
          snapshot.userApplications ??= {};
          snapshot.userApplications[id] = [...new Set(fields.applicationIds)];
        }
        const changePassword = fields.password !== undefined && fields.password !== '';
        if ((!existing || changePassword) && !validPassword(fields.password)) {
          fail(400, '请填写有效的登录密码。');
        }
        if (existing?.active && existing.role === 'admin' && (!active || fields.role !== 'admin')) {
          const admins = db.prepare("SELECT count(*) AS count FROM app_users WHERE role = 'admin' AND active = 1").get().count;
          if (admins <= 1) fail(409, '至少保留一名启用的教务管理员。');
        }
        const user = { id, name, deptId: fields.deptId, role: fields.role, active };
        if (fields.canSubmit !== undefined && typeof fields.canSubmit !== 'boolean') fail(400, '上报权限无效。');
        if (user.role === 'staff' && (fields.canSubmit ?? snapshot.users.find(item => item.id === id)?.canSubmit) === false)
          user.canSubmit = false;
        const previousCanTeach = snapshot.users.find(item => item.id === id)?.canTeach;
        if (user.role === 'staff' && (fields.canTeach ?? previousCanTeach) === false) user.canTeach = false;
        upsertUser.run(user.id, user.name, user.deptId, user.role, active ? 1 : 0);
        if (!existing || changePassword) {
          const { salt, hash } = hashPassword(fields.password);
          upsertCredential.run(user.id, salt, hash);
        }
        if (existing && (changePassword || permissionsChanged || !active || existing.role !== user.role || existing.deptId !== user.deptId)) {
          deleteUserSessions.run(user.id);
        }
        syncUsers(snapshot, user);
        auditEntry(actingUser, existing ? 'user.update' : 'user.create', 'user', user.id,
          existing ? { ...existing, canTeach: existing.role === 'staff' && previousCanTeach !== false } : undefined,
          { ...user, canTeach: user.role === 'staff' && user.canTeach !== false, applicationIds: personalApplications(snapshot, id), passwordChanged: !existing || changePassword });
        return user;
      });
    }

    function reasonFrom(input) {
      const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
      if (!reason || reason.length > 1000) fail(400, '请填写 1000 字以内的操作原因。');
      return reason;
    }

    function recordSummary(record) {
      return {
        id: record.id, type: record.type, deptId: record.deptId, taskId: record.taskId,
        date: record.date, plannedDate: record.plannedDate, teacherId: record.teacherId, teacherName: record.teacherName, topic: record.topic,
        activityTypeId: record.activityTypeId, participants: record.participants,
        attachmentIds: record.attachments.map((item) => item.id),
        submittedAt: record.submittedAt, completion: record.completion,
        voidedAt: record.voidedAt || null
      };
    }

    function canonicalAttachments(refs, user, resolveAttachments, context) {
      if (!Array.isArray(refs)) fail(400, '附件列表格式不正确。');
      if (!refs.length) return [];
      if (typeof resolveAttachments !== 'function') fail(400, '请先上传附件，再提交记录。');
      const canonical = resolveAttachments(refs, user, context);
      if (!Array.isArray(canonical) || canonical.length !== refs.length) {
        throw new Error('附件校验没有返回完整的文件引用。');
      }
      return applyStore(() => RoundStore.validateAttachments(canonical));
    }

    function updateRecord(actor, id, patch, resolveAttachments, { autoTranscribe = false } = {}) {
      return transaction(() => {
        let snapshot = store.read();
        const user = userFor(actor);
        let record = snapshot.records.find((item) => item.id === id);
        if (!record) fail(404, '找不到这条上报记录。');
        if (user.role !== 'admin' && (record.deptId !== user.deptId || record.userId !== user.id)) fail(403, '仅原上报人和教务可以更正记录。');
        requireApplication(user, record.type);
        if (record.voidedAt) fail(409, '已撤销的记录不能更正。');
        const fields = recordObject(patch);
        const reason = reasonFrom(fields);
        if (Object.hasOwn(fields, 'expectedRevision')) {
          if (!Number.isInteger(fields.expectedRevision) || fields.expectedRevision < 0) {
            fail(400, '记录版本号无效。');
          }
          if (fields.expectedRevision !== (record.revisions || []).length) {
            fail(409, '记录已被其他人更新，请重新打开核对后再保存。', 'RECORD_VERSION_CHANGED');
          }
          delete fields.expectedRevision;
        }
        if (fields.draftId) {
          consumeDraft(snapshot, user, fields, record.type, record.deptId);
          delete fields.draftId; delete fields.draftVersion;
        }
        const editable = ['topic', 'teacherId', 'notes', 'participants', 'activityTypeId', 'date', 'attachments'];
        if (Object.hasOwn(fields, 'appendAttachments')) {
          if (!Array.isArray(fields.appendAttachments) || !fields.appendAttachments.length || Object.hasOwn(fields, 'attachments')) {
            fail(400, '请选取要追加的材料。');
          }
          const existing = new Set(record.attachments.map(item => item.id));
          fields.attachments = [...record.attachments, ...fields.appendAttachments.filter(item => !existing.has(item?.id))];
          delete fields.appendAttachments;
        }
        if (Object.keys(fields).some((key) => key !== 'reason' && !editable.includes(key))) {
          fail(400, '请只提交允许更正的记录字段。');
        }
        const changed = editable.filter((key) => Object.hasOwn(fields, key));
        if (!changed.length) fail(400, '请选择需要更正的字段。');
        const next = { ...record };
        for (const key of changed.filter((item) => item !== 'attachments')) next[key] = fields[key];
        if (typeof next.topic !== 'string' || !next.topic.trim() || next.topic.length > 100) {
          fail(400, '请填写 100 字以内的主题。');
        }
        next.topic = next.topic.trim();
        if (typeof next.notes !== 'string' || next.notes.length > 2000) fail(400, '活动说明须为 2000 字以内的文字。');
        next.notes = next.notes.trim();
        const originalTeacherName = record.teacherName || RoundStore.recordTeacherName(snapshot, record)
          || snapshot.users.find(item => item.id === record.teacherId)?.name;
        if (next.teacherId !== record.teacherId) {
          const teacher = snapshot.teachers.find(item => item.id === next.teacherId && item.deptId === record.deptId && item.active !== false);
          if (!teacher) fail(400, '请选择本科室的带教教师。');
          next.teacherName = teacher.name;
          if (next.coTeachers) next.coTeachers = next.coTeachers.filter(t => t.id !== next.teacherId);
        } else if (originalTeacherName) next.teacherName = originalTeacherName;
        if (!Number.isFinite(dateValue(next.date)) || next.date > RoundStore.today(time())) {
          fail(400, '请选择有效的活动日期，日期不能晚于今天。');
        }
        if (record.type === 'teaching' && record.unscheduled === true && !record.taskId && next.date !== record.date) {
          store.ensureTasks(next.date, next.date);
          snapshot = store.read();
          record = snapshot.records.find((item) => item.id === id);
          const scheduled = snapshot.tasks.some(item => item.type === 'teaching' && item.deptId === record.deptId
            && (item.weeklyTarget ? item.startDate <= next.date && next.date <= item.endDate : item.date === next.date)
            && item.active !== false && !item.cancelledAt);
          if (scheduled) fail(409, '当天已有本科室教学查房排班，不能将无排班记录改到此日期。');
        }
        const task = record.taskId ? snapshot.tasks.find((item) => item.id === record.taskId) : null;
        if (record.taskId && !task) fail(409, '原上报任务不可用，请联系教务管理员。');
        if (record.periodLinked) {
          if (task && (next.date < (task.startDate || task.date) || next.date>RoundStore.today(Date.parse(record.submittedAt))
            || (task.type==='other' && next.activityTypeId!==task.activityTypeId))) fail(400,'更正后的日期或活动类型与原任务不符。');
        } else {
          if (task?.weeklyTarget && (next.date < task.startDate || next.date > task.endDate)) {
          fail(400, '活动日期须在原任务规定的日期范围内。');
        }
        if (task?.type === 'teaching' && !task.weeklyTarget) {
          if (record.plannedDate) {
            if (next.date < task.date || next.date > RoundStore.today(Date.parse(record.submittedAt))) {
              fail(400, '实际查房日期须在原计划日期与首次提交日期之间。');
            }
          } else if (next.date !== task.date) fail(400, '历史记录的日期须与原计划日期一致。');
        }
        if (task?.type === 'non-teaching' && !task.weeklyTarget && next.date !== task.date) fail(400, '活动日期须与原周期任务日期一致。');
        if (task?.type === 'other' && ((!task.weeklyTarget && next.date !== task.date) || next.activityTypeId !== task.activityTypeId)) {
          fail(400, task.source === 'temporary' ? '活动日期和活动类型须与原临时任务一致。' : '活动日期和活动类型须与原周期任务一致。');
        }
        if (record.type === 'bedside' && RoundStore.weekStart(next.date) !== record.week) {
          fail(400, '带教日期须在原记录所属周内。');
        }
        }
        if (Array.isArray(next.participants)) {
          if (next.participants.some((item) => typeof item !== 'string')) fail(400, '参与人员格式不正确。');
          next.participants = next.participants.map((item) => item.trim()).filter(Boolean).join('、');
        }
        if (typeof next.participants !== 'string' || next.participants.length > 240) fail(400, '参与人员须为 240 字以内的文字。');
        next.participants = next.participants.trim();
        if (record.type === 'other') {
          if (!snapshot.activityTypes.some((type) => type.id === next.activityTypeId)) fail(400, '请选择有效的活动类型。');
        } else if (next.activityTypeId !== record.activityTypeId) {
          fail(400, '此类记录不能修改活动类型。');
        }
        if (Object.hasOwn(fields, 'attachments')) {
          next.attachments = canonicalAttachments(fields.attachments, user, resolveAttachments, { recordId: id, record, state: snapshot });
          if (next.transcription && !(next.transcription.attachmentIds || [next.transcription.attachmentId])
            .every(id => next.attachments.some(item => item.id === id))) {
            delete next.transcription;
          }
        }
        applyStore(()=>RoundStore.checkMaterials(record.materialPolicy || RoundStore.materialPolicy(snapshot,record.type),next.attachments,next.notes));
        if (autoTranscribe && !next.memo?.transcript && next.memo?.status !== 'confirmed') {
          const previousIds = new Set(record.attachments.map(item => item.id));
          const addedIds = next.attachments.filter(item => !previousIds.has(item.id) && item.type.startsWith('audio/'))
            .map(item => item.id);
          if (addedIds.length) {
            const pendingIds = next.transcription?.status === 'queued'
              ? next.transcription.attachmentIds || [next.transcription.attachmentId] : [];
            const audioIds = [...new Set([...pendingIds, ...addedIds])];
            next.transcription = { status: 'queued', attachmentId: audioIds[0],
              ...(audioIds.length > 1 ? { attachmentIds: audioIds } : {}) };
          }
        }
        const before = Object.fromEntries(editable.map((key) => [key, record[key]]));
        if (record.coTeachers) before.coTeachers = record.coTeachers;
        if (originalTeacherName) before.teacherName = originalTeacherName;
        const revision = { id: randomUUID(), actorId: user.id, at: new Date(time()).toISOString(), reason, previous: before };
        next.week = RoundStore.weekStart(next.date);
        next.revisions = [...(record.revisions || []), revision];
        next.updatedBy = user.id;
        next.updatedAt = revision.at;
        snapshot.records[snapshot.records.indexOf(record)] = next;
        writeSnapshot(snapshot);
        auditEntry(user, 'record.update', 'record', id, recordSummary(record), recordSummary(next), reason);
        return next;
      });
    }

    function voidRecord(actor, id, input) {
      return adminWrite(actor, () => {
        const snapshot = store.read();
        const user = userFor(actor);
        const record = snapshot.records.find((item) => item.id === id);
        if (!record) fail(404, '找不到这条上报记录。');
        if (record.voidedAt) return record;
        const reason = reasonFrom(recordObject(input));
        const before = recordSummary(record);
        record.voidedAt = new Date(time()).toISOString();
        record.voidedBy = user.id;
        record.voidReason = reason;
        if (record.transcription?.status === 'queued') delete record.transcription;
        writeSnapshot(snapshot);
        auditEntry(user, 'record.void', 'record', id, before, recordSummary(record), reason);
        return record;
      });
    }

    function authorizeLate(actor, taskId, input) {
      return adminWrite(actor, () => {
        const snapshot = store.read();
        const user = userFor(actor);
        const task = snapshot.tasks.find((item) => item.id === taskId);
        if (!task) fail(404,'找不到这条排班任务。');
        if (task.type === 'non-teaching' || store.status(task,snapshot)!=='overdue') {
          fail(409,'只能为已逾期、尚未完成的任务开放补交。');
        }
        const fields = recordObject(input);
        const reason = reasonFrom(fields);
        const now = time();
        const expires = now + 24 * 3600000;
        if (fields.expiresAt !== undefined && Date.parse(fields.expiresAt)!==expires) fail(400,'授权到期时间固定为24小时后。');
        const existing = grantRows().find(g=>g.taskId===taskId);
        if (existing) {
          if (!existing.usedAt && Date.parse(existing.expiresAt)>now) return existing;
          fail(409,'该任务已经开放过一次补交。','GRANT_ALREADY_USED');
        }
        const grant = {
          id: 'late-' + randomUUID(), taskId, deptId: task.deptId, authorizedBy: user.id,
          authorizedAt: new Date(now).toISOString(), expiresAt: new Date(expires).toISOString(), reason,
          usedAt: null, recordId: null
        };
        db.prepare(`
          INSERT INTO app_late_grants
            (id, task_id, dept_id, authorized_by, authorized_at, expires_at, reason)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(grant.id, taskId, task.deptId, user.id, grant.authorizedAt, grant.expiresAt, reason);
        auditEntry(user, 'record.authorize-late', 'task', taskId, undefined, grant, reason);
        return grant;
      });
    }

    function submit(actor, input, resolveAttachments, { autoTranscribe = false } = {}) {
      return transaction(() => {
        const snapshot = store.read();
        const user = userFor(actor, snapshot);
        const fields = recordObject(input);
        // 教务管理员可以代科室新建记录：必须显式指定上报科室，上报人仍记为本人。
        const delegated = user.role === 'admin';
        if (!delegated && user.role !== 'staff') fail(403, '请使用科室人员账号上报。');
        if (fields.userId !== undefined && fields.userId !== user.id) fail(403, '不能为其他上报人提交记录。');
        if (!delegated && fields.deptId !== undefined && fields.deptId !== user.deptId) {
          fail(403, '不能为其他上报人或科室提交记录。');
        }
        const { type, taskId, date, teacherId, topic, activityTypeId, participants, notes, requestId, unscheduled } = fields;
        const task = taskId ? snapshot.tasks.find((item) => item.id === taskId) : null;
        if (taskId && !task) fail(404, '找不到这条上报任务。');
        const deptId = delegated ? task?.deptId || fields.deptId : user.deptId;
        if (delegated && (typeof deptId !== 'string' || !deptId.trim())) fail(400, '请选择上报科室。');
        requireApplication(user, type);
        if (unscheduled !== undefined && typeof unscheduled !== 'boolean') fail(400, '无排班标记格式不正确。');
        if (task && task.deptId !== deptId) fail(403, '当前科室不能上报这项任务。');
        if (requestId !== undefined && (typeof requestId !== 'string' || requestId.length > 128)) {
          fail(400, '上报请求编号格式不正确。');
        }
        const assigned = RoundStore.assignedTeacher(snapshot,task,user);
        const inputRecord = {
          type, taskId, date, performedDate: fields.performedDate, teacherId:assigned?.id || teacherId, coTeacherIds: fields.coTeacherIds, topic, activityTypeId, participants, notes, requestId, memo: fields.memo,
          unscheduled: unscheduled === true, confirmDistinct: fields.confirmDistinct,
          distinctReason: fields.distinctReason,
          userId: user.id, deptId, attachments: []
        };
        const previous = requestId?.trim()
          && snapshot.records.some((item) => item.requestId === requestId.trim() && item.userId === user.id);
        if (previous) {
          const saved=applyStore(()=>store.submit(inputRecord));
          return {...saved,completion:RoundStore.recordCompletion(saved,task)};
        }
        if (RoundStore.scheduledTypes.includes(type) && (!taskId || task?.weeklyTarget)) {
          const message = type==='teaching' ? '请从科室排班进入上报。额外查房请在非教学日查房中登记。' : '请从床头带教排班进入上报。';
          fail(409,message,'TASK_REQUIRED');
        }

        if (!snapshot.departments.some(item => item.id === deptId && item.active !== false)) fail(400, '请选择启用的上报科室。');
        if (!assigned && !snapshot.teachers.some(item => item.id === teacherId && item.deptId === deptId && item.active !== false)) fail(400, '请选择启用的带教教师。');
        if (type === 'other' && !snapshot.activityTypes.some(item => item.id === activityTypeId && item.active !== false)) fail(400, '请选择启用的活动类型。');

        inputRecord.attachments = canonicalAttachments(fields.attachments ?? [], user, resolveAttachments, { state: snapshot, deptId, draftId: fields.draftId });
        if (inputRecord.memo === undefined && fields.draftId) {
          const draft = snapshot.drafts?.find(d => d.id===fields.draftId && d.userId===user.id &&
            d.version===fields.draftVersion && d.type===type && d.deptId===deptId && (d.taskId||null)===(taskId||null));
          const audio = inputRecord.attachments.filter(item=>item.type.startsWith('audio/'));
          if (audio.length===1 && draft?.recordingMemo?.attachmentId===audio[0].id) inputRecord.memo = draft.recordingMemo;
        }
        const saved = applyStore(() => store.submit(inputRecord));
        const audioIds = autoTranscribe && !saved.memo?.transcript && saved.memo?.status !== 'confirmed'
          ? saved.attachments.filter(item => item.type.startsWith('audio/')).map(item => item.id) : [];
        if (audioIds.length) saved.transcription = { status: 'queued', attachmentId: audioIds[0],
          ...(audioIds.length > 1 ? { attachmentIds: audioIds } : {}) };
        if (audioIds.length) {
          const next = store.read();
          next.records[next.records.findIndex((item) => item.id === saved.id)] = saved;
          writeSnapshot(next);
        }
        const updated = store.read();
        const linked = updated.tasks.find(t=>t.id===saved.taskId);
        if (linked && ['done','expired'].includes(store.status(linked,updated))) {
          for (const job of updated.notificationJobs || []) if (job.taskId===linked.id && job.status==='pending' && job.event!=='cancel') {
            Object.assign(job,{status:'cancelled',cancelledAt:saved.submittedAt,reason:'任务已上报'});
          }
          writeSnapshot(updated);
        }
        if (fields.draftId) {
          const after = store.read();
          consumeDraft(after, user, fields, type, deptId);
          writeSnapshot(after);
        }
        auditEntry(user, 'record.submit', 'record', saved.id, undefined, recordSummary(saved),
          saved.distinctReason || '');
        if (saved.memo) {
          const { status, transcript, text } = saved.memo;
          auditEntry(user, 'memo.save', 'record', saved.id, { status: null },
            { status, transcriptLength: transcript.length, textLength: text.length });
        }
        return saved;
      });
    }

    function finishTranscription({ id, transcription: job }, { transcript, summary, summaryStatus, failedIds = [] }) {
      return transaction(() => {
        const snapshot = store.read();
        const record = snapshot.records.find(item => item.id === id);
        if (record?.transcription?.status !== 'queued' || record.transcription.attachmentId !== job.attachmentId) return;
        const ids = job.attachmentIds || [job.attachmentId];
        const currentIds = record.transcription.attachmentIds || [record.transcription.attachmentId];
        if (JSON.stringify(ids) !== JSON.stringify(currentIds)) return;
        if (record.voidedAt || !ids.every(id => record.attachments.some(item => item.id === id))) {
          delete record.transcription;
        } else if (record.memo?.transcript || record.memo?.status === 'confirmed') {
          record.transcription.status = 'skipped';
        } else {
          const summaryTooLong = (summary?.length || 0) > RoundStore.memoLimits.text;
          const text = record.memo?.text || (summaryTooLong ? '' : summary || '');
          if (failedIds.length) record.transcription.failedIds = failedIds;
          const tooLong = transcript.length > RoundStore.memoLimits.transcript;
          if (!transcript || tooLong) {
            record.transcription.status = 'failed';
            if (tooLong) record.transcription.error = 'too-long';
          } else {
            record.transcription.status = failedIds.length ? 'partial' : 'completed';
            if (summaryStatus && !record.memo?.text) record.transcription.summaryStatus = summaryTooLong ? 'failed' : summaryStatus;
            record.memo = { ...RoundStore.memoFields({ transcript, text, status: 'draft' }), version: (record.memo?.version || 0) + 1,
              updatedBy: 'system', updatedAt: new Date(time()).toISOString() };
            auditEntry({ id: 'system', name: '系统' }, 'memo.transcribe', 'record', id, undefined,
              { attachmentIds: ids, failedIds, transcriptLength: transcript.length, summaryLength: text.length });
          }
        }
        writeSnapshot(snapshot);
      });
    }

    function updateMemo(actor, id, input) {
      return transaction(() => {
        const snapshot = store.read();
        const user = userFor(actor, snapshot);
        const record = snapshot.records.find((item) => item.id === id);
        if (!record) fail(404, '找不到这条上报记录。');
        if (user.role !== 'admin' && (record.deptId !== user.deptId || record.userId !== user.id)) fail(403, '仅原上报人和教务可以修改纪要。');
        requireApplication(user, record.type);
        if (record.memo?.status==='confirmed') fail(409, '已确认的纪要不可更改。');
        const { transcript, text, status } = RoundStore.memoFields(recordObject(input), { previous: record.memo });
        if (record.voidedAt) fail(409, '已撤销的记录不能修改纪要。');
        const saved = applyStore(() => store.updateMemo(id, {
          transcript,
          text,
          status,
          expectedVersion: input.expectedVersion,
          reason: input.reason,
          updatedBy: user.id,
          updatedAt: new Date(time()).toISOString()
        }));
        auditEntry(user, status === 'confirmed' ? 'memo.confirm' : 'memo.save', 'record', id,
          { status: record.memo?.status || null }, { status, version: saved.memo.version, transcriptLength: transcript.length, textLength: text.length },
          record.memo?.status === 'confirmed' ? input.reason : '');
        return saved;
      });
    }

    function audit(actor) {
      if (userFor(actor).role !== 'admin') fail(403, '此操作需要教务管理员权限。');
      return auditRows();
    }

    function close() {
      db.close();
    }

    function authorizeAdmin(actor) {
      const user = userFor(actor);
      if (user.role !== 'admin') fail(403, '此操作需要教务管理员权限。');
      return user;
    }

    const { saveGoals, saveDraft, deleteDraft, consumeDraft, saveUploadSettings, calendarRules, syncDirectory, directoryTeachers } = require('./teaching')({
      store, writeSnapshot, transaction, userFor, requireApplication, adminWrite, time,
      enroll(state,teacher){
        const {id,name,deptId,active}=teacher;
        const previous=selectUser.get(id);
        if (active===false && previous?.role==='admin' && previous.active &&
            db.prepare("SELECT count(*) AS count FROM app_users WHERE role = 'admin' AND active = 1").get().count<=1)
          fail(409,'请先设置另一名应用管理员，再同步停用当前管理员。');
        upsertUser.run(id,name,deptId,previous?.role||'staff',active===false?0:1);
        if (!previous) {
          const {salt,hash}=hashPassword(randomBytes(32).toString('base64url'));
          upsertCredential.run(id,salt,hash);
        } else if (!active || previous.deptId!==deptId) deleteUserSessions.run(id);
        const local=state.users.find(u=>u.id===id);
        if (local) Object.assign(local,{name,deptId,active});
        else state.users.push({id,name,deptId,active,role:'staff'});
      }, auditEntry, canonicalAttachments, fail, applyStore
    });

    function mediaTransaction(fn) {
      const change = () => {
        const s=store.read();
        fn(s);
        writeSnapshot(s);
      };
      return db.isTransaction ? change() : transaction(change);
    }

    function authorizeUpload(actor) {
      const user = userFor(actor);
      requireReporting(user);
      if (!defaultApplications().some(item => canUse(user, item.id))) fail(403, '当前账号没有可上传材料的应用权限。');
      return user;
    }

    return {
      db, read: store.read, login, loginByDingtalk, authenticate, logout, hasDefaultCredentials, state, saveRule, disableRule, saveTemporaryTask,
      loginByEmployee,dingtalkNotificationRecipient,changeMember,saveDingtalkBinding, removeDingtalkBinding, listDingtalkBindings,
      ...catalog, saveReminder: reminders.saveReminder, runReminders: reminders.run, deliverReminders: reminders.deliver,
      saveGoals, saveDraft, deleteDraft, saveUploadSettings, calendarRules, syncDirectory, directoryTeachers,
      saveRules, saveUser, submit, updateRecord, voidRecord, authorizeLate, updateMemo, finishTranscription, audit, close,
      mediaTransaction, authorizeAdmin, authorizeUpload,
      authorizeRecordingPreview: (actor, type) => {
        requireApplication(userFor(actor), type);
        const policy = RoundStore.materialPolicy(store.read(),type);
        if (!policy.audio || policy.summary === 'hidden') fail(403, '此活动未启用录音总结。');
      }, auditBackup: (actor, action, id) => auditEntry(actor, action, 'backup', id)
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

module.exports = { createData };
