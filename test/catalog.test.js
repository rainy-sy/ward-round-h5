'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createCatalog, defaultApplications } = require('../backend/catalog');

function fixture() {
  let state = {
    departments: [
      { id: 'medicine', name: '内科' },
      { id: 'surgery', name: '外科', active: true },
      { id: 'retired', name: '旧科室', active: false }
    ],
    users: [
      { id: 'admin', name: '教务', deptId: 'surgery', role: 'admin', active: true },
      { id: 'staff', name: '科室人员', deptId: 'medicine', role: 'staff' }
    ],
    teachers: [{ id: 'teacher', name: '张老师', deptId: 'medicine' }],
    activityTypes: [
      { id: 'discussion', name: '病例讨论' },
      { id: 'lecture', name: '小讲座', active: true },
      { id: 'retired-type', name: '旧活动', active: false }
    ],
    rules: [{ id: 'rule', deptId: 'medicine', type: 'teaching', active: true }],
    tasks: [],
    records: []
  };
  let auditLogs = [];
  let revoked = [];
  let auditFailure = false;
  const admin = { id: 'admin' };
  const staff = { id: 'staff' };
  const clone = (value) => structuredClone(value);
  const read = () => clone(state);
  const userFor = (actor) => {
    const user = state.users.find((item) => item.id === actor?.id && item.active !== false);
    if (!user) throw Object.assign(new Error('请先登录。'), { status: 401 });
    return clone(user);
  };
  const context = {
    clock: () => new Date('2026-11-01T12:00:00+08:00'),
    read,
    write: (next) => { state = clone(next); },
    userFor,
    adminWrite(actor, operation) {
      const previous = clone({ state, auditLogs, revoked });
      try {
        if (userFor(actor).role !== 'admin') throw Object.assign(new Error('需要管理员权限。'), { status: 403 });
        return operation();
      } catch (error) {
        ({ state, auditLogs, revoked } = previous);
        throw error;
      }
    },
    auditEntry(actor, action, entityType, id, before, after) {
      if (auditFailure) throw new Error('模拟审计写入失败');
      auditLogs.push(clone({ actorId: actor.id, action, entityType, id, before, after }));
    },
    revokeSessions: (id) => { revoked.push(id); }
  };
  return {
    admin, staff, read, catalog: createCatalog(context),
    logs: () => clone(auditLogs),
    revoked: () => [...revoked],
    mutate: (change) => { change(state); },
    failAudit: () => { auditFailure = true; }
  };
}

test('所有目录写入均使用真实角色，科室名称去重且旧状态默认启用', () => {
  const f = fixture();
  const methods = {
    saveDepartment: { name: '新科室' },
    saveTeacher: { name: '教师', deptId: 'surgery' },
    saveActivityType: '新活动',
    saveActivityPlan: { deptId: 'medicine', activityTypeId: 'discussion', from: '2026-11-01', to: '2026-11-30', target: 2 },
    saveApplication: { id: 'teaching', enabled: false }
  };
  for (const [method, input] of Object.entries(methods)) {
    assert.throws(() => f.catalog[method]({ ...f.staff, role: 'admin' }, input), { status: 403 });
  }
  assert.throws(() => f.catalog.saveDepartment({ id: 'missing' }, { name: '无权限' }), { status: 401 });
  assert.throws(() => f.catalog.saveDepartment(f.admin, { name: ' 内科 ' }), { status: 409 });
  assert.throws(() => f.catalog.saveDepartment(f.admin, { name: '旧科室' }), { status: 409 });
  assert.throws(() => f.catalog.saveDepartment(f.admin, { name: ' ', active: true }), { status: 400 });
  assert.throws(() => f.catalog.saveDepartment(f.admin, { id: 'absent', name: '不存在' }), { status: 404 });
  const created = f.catalog.saveDepartment(f.admin, { name: ' 急诊科 ' });
  assert.equal(created.name, '急诊科');
  assert.equal(created.active, true);
  const changed = f.catalog.saveDepartment(f.admin, { id: created.id, name: '急诊医学科' });
  assert.equal(changed.id, created.id);
  assert.equal(changed.active, true);
  assert.equal(f.read().teachers[0].active, true);
  assert.equal(f.read().activityPlans.length, 0);
  assert.equal(f.read().applications.length, 4);
  assert.deepEqual(f.logs().map((entry) => entry.action), ['department.create', 'department.update']);
});

test('科室停用受启用用户和规则约束，成功时保留数据并撤销遗留会话', () => {
  const f = fixture();
  assert.throws(() => f.catalog.saveDepartment(f.admin, { id: 'medicine', active: false }), { status: 409 });
  f.mutate((state) => { state.users.find((user) => user.id === 'staff').active = false; });
  assert.throws(() => f.catalog.saveDepartment(f.admin, { id: 'medicine', active: false }), { status: 409 });
  f.mutate((state) => { state.rules[0].active = false; });
  const disabled = f.catalog.saveDepartment(f.admin, { id: 'medicine', active: false });
  assert.equal(disabled.active, false);
  assert.equal(f.read().teachers[0].deptId, 'medicine');
  assert.equal(f.read().rules.length, 1);
  assert.deepEqual(f.revoked(), ['staff']);
  assert.throws(() => f.catalog.saveTeacher(f.admin, { name: '新教师', deptId: 'medicine' }), { status: 400 });
  assert.equal(f.catalog.saveDepartment(f.admin, { id: 'medicine', active: true }).active, true);
});

test('教师调科保护当前和修订历史，允许停用并在新科室重建', () => {
  const f = fixture();
  f.mutate((state) => {
    state.records = [{ id: 'record', teacherId: 'teacher', deptId: 'medicine', attachments: [] }];
  });
  assert.throws(() => f.catalog.saveTeacher(f.admin, { id: 'teacher', deptId: 'surgery' }), {
    status: 409, code: 'TEACHER_HAS_HISTORY'
  });
  const renamed = f.catalog.saveTeacher(f.admin, { id: 'teacher', name: '张主任' });
  assert.equal(renamed.deptId, 'medicine');
  assert.equal(renamed.active, true);
  f.mutate((state) => {
    state.records = [{
      id: 'record', teacherId: 'someone-else', voidedAt: '2026-11-18T00:00:00Z',
      revisions: [{ previous: { teacherId: 'teacher' } }]
    }];
  });
  assert.throws(() => f.catalog.saveTeacher(f.admin, { id: 'teacher', deptId: 'surgery' }), { status: 409 });
  assert.equal(f.catalog.saveTeacher(f.admin, { id: 'teacher', active: false }).active, false);
  const replacement = f.catalog.saveTeacher(f.admin, { name: '张主任', deptId: 'surgery' });
  assert.notEqual(replacement.id, 'teacher');
  assert.equal(replacement.active, true);
  assert.throws(() => f.catalog.saveTeacher(f.admin, { name: ' 张主任 ', deptId: 'surgery' }), { status: 409 });
  assert.throws(() => f.catalog.saveTeacher(f.admin, { name: '王老师', deptId: 'missing' }), { status: 400 });
});

test('未被引用的教师可调科，去重以科室和姓名为范围', () => {
  const f = fixture();
  const moved = f.catalog.saveTeacher(f.admin, { id: 'teacher', deptId: 'surgery' });
  assert.equal(moved.deptId, 'surgery');
  assert.equal(f.catalog.saveTeacher(f.admin, { name: '张老师', deptId: 'medicine' }).deptId, 'medicine');
  assert.throws(() => f.catalog.saveTeacher(f.admin, { name: '张老师', deptId: 'surgery' }), { status: 409 });
});

test('活动类型兼容名称字符串，停用保留计划和记录且不可重复建立', () => {
  const f = fixture();
  const type = f.catalog.saveActivityType(f.admin, ' 技能教学 ');
  assert.equal(type.name, '技能教学');
  assert.equal(type.active, true);
  f.mutate((state) => {
    state.records = [{ id: 'record', activityTypeId: type.id }];
    state.activityPlans = [{
      id: 'past-plan', deptId: 'medicine', activityTypeId: type.id,
      from: '2026-01-01', to: '2026-01-31', target: 1, active: true
    }];
  });
  assert.equal(f.catalog.saveActivityType(f.admin, { id: type.id, active: false }).active, false);
  assert.equal(f.read().records[0].activityTypeId, type.id);
  assert.equal(f.read().activityPlans[0].activityTypeId, type.id);
  assert.throws(() => f.catalog.saveActivityType(f.admin, '技能教学'), { status: 409 });
  assert.throws(() => f.catalog.saveActivityPlan(f.admin, {
    deptId: 'medicine', activityTypeId: type.id, from: '2026-12-01', to: '2026-12-31', target: 2
  }), { status: 400 });
  assert.equal(f.catalog.saveActivityPlan(f.admin, { id: 'past-plan', active: false }).active, false);
  assert.equal(f.catalog.saveActivityType(f.admin, { id: type.id, active: true }).active, true);
});

test('活动计划按含首尾日期防止同科同类型重叠，允许相邻、停用和零目标', () => {
  const f = fixture();
  const fields = { deptId: 'medicine', activityTypeId: 'discussion', from: '2026-11-01', to: '2026-11-15', target: 0 };
  const first = f.catalog.saveActivityPlan(f.admin, fields);
  assert.equal(first.target, 0);
  assert.throws(() => f.catalog.saveActivityPlan(f.admin, { ...fields, from: '2026-11-15', to: '2026-11-20' }), {
    status: 409, code: 'ACTIVITY_PLAN_OVERLAP'
  });
  const next = f.catalog.saveActivityPlan(f.admin, { ...fields, from: '2026-11-16', to: '2026-11-30', target: 3 });
  assert.ok(next.id);
  assert.ok(f.catalog.saveActivityPlan(f.admin, { ...fields, deptId: 'surgery' }).id);
  assert.ok(f.catalog.saveActivityPlan(f.admin, { ...fields, activityTypeId: 'lecture' }).id);
  assert.throws(()=>f.catalog.saveActivityPlan(f.admin,{id:first.id,target:4}),{code:'PLAN_PERIOD_STARTED'});
  assert.equal(f.catalog.saveActivityPlan(f.admin,{id:next.id,target:4}).target,4);
  assert.equal(f.catalog.saveActivityPlan(f.admin, { id: first.id, active: false }).active, false);
  const covering = f.catalog.saveActivityPlan(f.admin, { ...fields, to: '2026-11-15', target: 1 });
  assert.ok(covering.id);
  assert.throws(() => f.catalog.saveActivityPlan(f.admin, { id: first.id, active: true }), { status: 409 });
  assert.equal(f.read().activityPlans.find((item) => item.id === first.id).active, false);
});

test('计划日期检查闰日及366天上限，目标拒绝字符串、小数和超限值', () => {
  const fields = { deptId: 'medicine', activityTypeId: 'discussion', from: '2026-01-01', to: '2027-01-01', target: 100000 };
  const f = fixture();
  assert.ok(f.catalog.saveActivityPlan(f.admin, fields).id);
  const invalid = [
    { from: '2026-01-01', to: '2027-01-02' },
    { from: '2026-11-30', to: '2026-11-01' },
    { from: '2026-02-29', to: '2026-03-01' },
    { from: '2026-1-01' },
    { target: -1 }, { target: 1.5 }, { target: '2' }, { target: 100001 }
  ];
  for (const patch of invalid) {
    assert.throws(() => f.catalog.saveActivityPlan(f.admin, { ...fields, ...patch }), { status: 400 });
  }
  assert.ok(f.catalog.saveActivityPlan(f.admin, {
    ...fields, activityTypeId: 'lecture', from: '2024-02-29', to: '2024-02-29', target: 1
  }).id);
});

test('应用默认四入口，设置只更新所选应用并验证角色与开关', () => {
  const f = fixture();
  const changed = f.catalog.saveApplication(f.admin, {
    id: 'teaching', name: '教学查房上报', allowedRoles: ['staff', 'staff'], enabled: false
  });
  assert.equal(changed.id, 'teaching');
  assert.deepEqual(changed.allowedRoles, ['staff']);
  assert.equal(changed.enabled, false);
  const applications = f.read().applications;
  assert.equal(applications.length, 4);
  assert.ok(applications.filter((item) => item.id !== 'teaching').every((item) => item.enabled));
  assert.deepEqual(applications.find((item) => item.id === 'bedside').allowedRoles, ['admin', 'staff']);
  assert.equal(f.catalog.saveApplication(f.admin, { id: 'teaching', enabled: true }).name, changed.name);
  assert.deepEqual(f.catalog.saveApplication(f.admin, { id: 'other', allowedRoles: [] }).allowedRoles, []);
  assert.throws(() => f.catalog.saveApplication(f.admin, { id: 'unknown' }), { status: 404 });
  assert.throws(() => f.catalog.saveApplication(f.admin, { id: 'other', enabled: 'false' }), { status: 400 });
  assert.throws(() => f.catalog.saveApplication(f.admin, { id: 'other', allowedRoles: ['owner'] }), { status: 400 });
  assert.throws(() => f.catalog.saveApplication(f.admin, { id: 'other', allowedRoles: 'staff' }), { status: 400 });
  const defaults = defaultApplications();
  defaults[0].allowedRoles.push('changed');
  assert.deepEqual(defaultApplications()[0].allowedRoles, ['admin', 'staff']);
});

test('目录写入、审计和撤销会话在同一事务内失败回滚', () => {
  const f = fixture();
  f.mutate((state) => {
    state.users.find((user) => user.id === 'staff').active = false;
    state.rules[0].active = false;
  });
  const before = f.read();
  f.failAudit();
  assert.throws(() => f.catalog.saveDepartment(f.admin, { id: 'medicine', active: false }), /模拟审计写入失败/);
  assert.deepEqual(f.read(), before);
  assert.deepEqual(f.logs(), []);
  assert.deepEqual(f.revoked(), []);
});
