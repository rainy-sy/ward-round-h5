'use strict';

const { randomUUID } = require('node:crypto');
const RoundStore = require('../demo/store');

const labels = Object.freeze({
  teaching: '教学查房', 'non-teaching': '非教学日查房', bedside: '床头带教', other: '其他教学活动',
});
const dayMs = 86_400_000;
const archiveLimit = 200 * 1024 * 1024;
const attachmentExtensions = Object.freeze({
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/bmp': 'bmp',
  'image/tiff': 'tiff', 'image/avif': 'avif', 'image/heic': 'heic', 'image/heif': 'heif',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/wav': 'wav',
  'audio/flac': 'flac', 'audio/aac': 'aac', 'audio/aiff': 'aiff', 'audio/amr': 'amr',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-matroska': 'mkv',
  'video/ogg': 'ogv', 'video/x-msvideo': 'avi', 'video/mpeg': 'mpeg',
});
const internalAttachmentPath = /^attachments\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(?:jpg|png|webp|gif|bmp|tiff|avif|heic|heif|mp3|m4a|webm|ogg|wav|flac|aac|aiff|amr|mp4|mov|mkv|ogv|avi|mpeg|bin)$/i;

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code });
}

function validDate(value) {
  const timestamp = Date.parse(value + 'T00:00:00Z');
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function escapeXml(value) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]);
}

function named(items, id) {
  return items?.find(item => item.id === id)?.name || id || '';
}

function chinaTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return String(value);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}（北京时间）`;
}

function selectRecords(options) {
  const { state, from, to, deptId, teacherId, activityTypeId } = options;
  if (!state || !Array.isArray(state.records) || !Array.isArray(state.departments)) {
    fail(400, 'EXPORT_STATE_INVALID', '导出数据格式不正确。');
  }
  const type = options.type === 'all' ? '' : options.type;
  if (type && !Object.hasOwn(labels, type)) fail(400, 'EXPORT_TYPE_INVALID', '请选择有效的业务类型。');
  if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
    fail(400, 'EXPORT_DATE_INVALID', '请选择有效的导出日期范围。');
  }
  if (from && to && Date.parse(to) - Date.parse(from) >= 366 * dayMs) {
    fail(400, 'EXPORT_RANGE_TOO_LONG', '一次最多导出 366 天。');
  }
  if (deptId && !state.departments.some(item => item.id === deptId)) {
    fail(400, 'EXPORT_DEPARTMENT_INVALID', '所选科室不在当前可导出范围内。');
  }
  if (teacherId && !RoundStore.recordTeacherOptions(state, deptId).some(item => item.id === teacherId)) {
    fail(400, 'EXPORT_TEACHER_INVALID', '所选教师不在当前科室范围内。');
  }
  if (activityTypeId && (!state.activityTypes?.some(item => item.id === activityTypeId) || (type && type !== 'other'))) {
    fail(400, 'EXPORT_ACTIVITY_INVALID', '请选择有效的其他教学活动类型。');
  }
  const allowedDepartments = new Set(state.departments.map(item => item.id));
  return state.records.filter(record => !record.voidedAt && allowedDepartments.has(record.deptId)
    && Object.hasOwn(labels, record.type) && validDate(record.date)
    && (!from || record.date >= from) && (!to || record.date <= to)
    && (!type || record.type === type) && (!deptId || record.deptId === deptId)
    && (!teacherId || record.teacherId === teacherId)
    && (!activityTypeId || (record.type === 'other' && record.activityTypeId === activityTypeId)))
    .sort((first, second) => String(first.date).localeCompare(String(second.date))
      || String(first.submittedAt).localeCompare(String(second.submittedAt))
      || String(first.id).localeCompare(String(second.id)));
}

const crcTable = new Uint32Array(256);
for (let index = 0; index < 256; index++) {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  crcTable[index] = value >>> 0;
}

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function zip(entries) {
  if (entries.length > 65535) fail(413, 'EXPORT_TOO_MANY_FILES', '归档材料数量超过 ZIP 限制，请减少材料后重试。');
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [file, content] of entries) {
    const name = Buffer.from(file, 'utf8');
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const checksum = crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(33, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(bytes.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    localParts.push(local, name, bytes);
    centralParts.push(central, name);
    offset += local.length + name.length + bytes.length;
    if (offset > 0xffffffff) fail(413, 'EXPORT_TOO_LARGE', '导出文件过大，请缩小筛选范围。');
  }
  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, central, end]);
}

function columnName(index) {
  let result = '';
  for (let value = index + 1; value; value = Math.floor((value - 1) / 26)) {
    result = String.fromCharCode(65 + (value - 1) % 26) + result;
  }
  return result;
}

function worksheet(rows, widths) {
  if (rows.length > 1_048_576) fail(413, 'EXPORT_TOO_MANY_ROWS', '记录数超过工作表限制，请缩小筛选范围。');
  const contents = rows.map((row, rowIndex) => '<row r="' + (rowIndex + 1) + '">' + row.map((value, index) => {
    const reference = columnName(index) + (rowIndex + 1);
    const style = rowIndex === 0 ? 1 : 2;
    if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${reference}" s="${style}"><v>${value}</v></c>`;
    const text = String(value ?? '');
    if (text.length > 32767) fail(422, 'EXPORT_CELL_TOO_LONG', '记录文字超过 Excel 单元格限制，请缩短后重试。');
    return `<c r="${reference}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
  }).join('') + '</row>').join('');
  const lastCell = columnName(widths.length - 1) + rows.length;
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<dimension ref="A1:' + lastCell + '"/>'
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + '<cols>' + widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('') + '</cols>'
    + '<sheetData>' + contents + '</sheetData><autoFilter ref="A1:' + lastCell + '"/></worksheet>';
}

function summaryRows(options, records, instant, includeTemporary) {
  const { state, from, to, deptId, teacherId, activityTypeId } = options;
  const type = options.type === 'all' ? '' : options.type;
  const scheduled = new Set(['teaching', 'bedside']);
  const departments = state.departments.filter(item => !deptId || item.id === deptId);
  const types = type ? [type] : activityTypeId ? ['other'] : Object.keys(labels);
  const recordTotals = new Map();
  for (const record of records) recordTotals.set(record.type, (recordTotals.get(record.type) || 0) + 1);
  const withinRange = date => validDate(date) && (!from || date >= from) && (!to || date <= to);
  const timestamp = new Date(instant).getTime();
  const taskStore = RoundStore.create({
    getItem: () => JSON.stringify(state),
    setItem: () => { throw new Error('导出期间不能修改业务数据。'); },
  }, () => new Date(timestamp));
  const rate = (done, total) => total ? Math.round(done / total * 100) + '%' : '—';
  const scoped = [];
  const selectedTeachers = teacherId ? RoundStore.recordTeacherOptions(state, deptId) : [];
  for (const department of departments) {
    for (const activity of types) {
      const selected = records.filter(record => record.deptId === department.id && record.type === activity);
      const temporaryMetrics = activity === 'other' && !teacherId;
      const goalMetrics = !teacherId;
      const taskScope = goalMetrics ? (state.tasks || []).filter(task =>
        task.type === activity && task.deptId === department.id
        && task.active !== false && !task.cancelledAt
        && (!activityTypeId || task.activityTypeId === activityTypeId)
        && withinRange(RoundStore.taskStatisticsDate(task)))
        .map(task => ({ ...task, status: taskStore.status(task, state) })) : [];
      const singles = temporaryMetrics ? taskScope.filter(task => task.source === 'temporary') : [];
      const tasks = temporaryMetrics ? taskScope.filter(task => task.source === 'recurring') : taskScope;
      const scheduledMetrics = !teacherId && (scheduled.has(activity) || tasks.length > 0);
      const done = task => task.status === 'done' || task.status === 'late';
      const ended = scheduledMetrics ? tasks.filter(task => RoundStore.taskTime(task).end <= timestamp) : [];
      const plans = goalMetrics ? (state.activityPlans || []).filter(plan =>
        RoundStore.countsInPlanStatistics(plan) && plan.deptId === department.id && validDate(plan.from) && validDate(plan.to)
        && (plan.type || 'other') === activity
        && (!from || plan.from >= from) && (!to || plan.to <= to)
        && (!activityTypeId || plan.activityTypeId === activityTypeId)) : [];
      const { target: planTarget, completed: planDone } = RoundStore.activityPlanProgress(plans, selected);
      const recordTotal = recordTotals.get(activity) || 0;
      const row = {
        department, activity, count: selected.length, total: tasks.length,
        done: tasks.filter(done).length,
        wait: tasks.filter(task => ['waiting', 'due', 'grace'].includes(task.status)).length,
        missed: tasks.filter(task => task.status === 'overdue').length,
        ended: ended.length, endedDone: ended.filter(done).length,
        teachers: RoundStore.recordTeacherCount(selected),
        share: recordTotal ? selected.length / recordTotal : -1,
        fullRate: tasks.length ? tasks.filter(done).length / tasks.length : -1,
        expiredRate: ended.length ? ended.filter(done).length / ended.length : -1,
        planTarget, planDone, planRate: planTarget ? planDone / planTarget : -1,
        weekly: RoundStore.weeklyTaskProgress(tasks, state, timestamp),
      };
      const taskValues = scheduledMetrics
        ? [row.total, row.done, row.wait, row.missed, rate(row.done, row.total),
          row.ended, row.endedDone, rate(row.endedDone, row.ended)]
        : Array(8).fill('');
      const planValues = goalMetrics && planTarget
        ? [planTarget, planDone, rate(planDone, planTarget)] : Array(3).fill('');
      const participationValues = scheduled.has(activity) ? ['', ''] : [row.teachers, rate(row.count, recordTotal)];
      row.cells = [department.name, labels[activity], row.count,
        from || '', to || '', teacherId ? named(selectedTeachers, teacherId) : '全部',
        activityTypeId ? named(state.activityTypes, activityTypeId) : '全部', chinaTime(instant),
        ...taskValues, ...planValues, ...participationValues];
      if (includeTemporary) {
        row.cells.push(...(temporaryMetrics
          ? [singles.length, singles.filter(done).length, singles.filter(task => ['waiting', 'due', 'grace'].includes(task.status)).length,
            singles.filter(task => task.status === 'overdue').length, singles.filter(task => task.status === 'late').length]
          : Array(5).fill('')));
      }
      const late = tasks.filter(task => task.status === 'late').length;
      row.cells.push(...(scheduledMetrics ? [row.done - late, late] : ['', '']));
      scoped.push(row);
    }
  }
  const taskMetrics = scheduled.has(type) && !teacherId;
  const activityCycleMetrics = RoundStore.directReportTypes.includes(type) && !teacherId && scoped.some(row => row.total > 0);
  const allowedSorts = new Set(['department', 'count',
    ...(taskMetrics ? ['total', 'done', 'wait', 'missed', 'fullRate', 'ended', 'endedDone', 'expiredRate'] : []),
    ...(activityCycleMetrics ? ['fullRate'] : []),
    ...(type && !scheduled.has(type) ? ['teachers', 'share'] : []),
    ...(RoundStore.types.includes(type) && !teacherId ? ['planTarget', 'planDone', 'planRate'] : [])]);
  const wantedSort = options.sort === 'rate' ? 'fullRate' : options.sort;
  const sort = allowedSorts.has(wantedSort) ? wantedSort : taskMetrics ? 'fullRate' : 'count';
  scoped.sort((first, second) => {
    const difference = sort === 'department' ? first.department.name.localeCompare(second.department.name, 'zh')
      : first[sort] - second[sort];
    return options.dir === 'asc' ? difference : -difference;
  });
  const hasWeekly = scoped.some(row => row.weekly.target);
  return [
    ['科室', '教学活动', '有效记录次数', '开始日期', '结束日期', '教师筛选', '活动类型筛选', '统计时点',
      '应做任务数', '完成任务数（含补报）', '等待任务数', '逾期未完成任务数', '整周期完成进度',
      '已到期应做任务数', '已到期完成任务数', '已到期任务完成率', '活动计划次数', '计划内完成次数', '活动计划达成率',
      '参与教师数', '科室占比', ...(includeTemporary ? [
        '临时任务总数', '临时任务完成数（含补报）', '临时任务待完成数', '临时任务逾期未完成数', '临时任务补报完成数',
      ] : []), '正常完成任务数', '补报完成任务数', ...(hasWeekly ? ['每周目标次数合计', '每周完成次数合计'] : [])],
    ...scoped.map(row => hasWeekly ? [...row.cells, row.weekly.target || '', row.weekly.target ? row.weekly.completed : ''] : row.cells),
  ];
}

function buildWorkbook(options) {
  const records = selectRecords(options);
  const { state } = options;
  const instant = options.asOf ?? state.asOf ?? new Date().toISOString();
  if (!Number.isFinite(new Date(instant).getTime())) fail(400, 'EXPORT_TIME_INVALID', '统计时点无效。');
  const includeTemporary = !options.type || options.type === 'all' || options.type === 'other';
  const summary = summaryRows(options, records, instant, includeTemporary);
  const summaryWidths = [20, 22, 18, 15, 15, 20, 24, 34, 18, 24, 18, 24, 22, 22, 22, 24, 20, 22, 22, 18, 18];
  if (includeTemporary) summaryWidths.push(18, 28, 22, 26, 24);
  summaryWidths.push(23, 23);
  if (summary[0].length > summaryWidths.length) summaryWidths.push(22, 22);
  const detail = [['记录编号', '活动日期', '科室', '带教教师', '教学活动', '活动类型', '主题', '参与人员',
    '上报人', '提交时间', '活动说明', '纪要状态', '原始转写', '纪要正文', '附件数', '计划任务编号', '计划查房日', '单独登记的实际查房日']];
  for (const record of records) {
    detail.push([record.id, record.date, named(state.departments, record.deptId), RoundStore.recordTeacherName(state, record) || record.teacherId || '',
      labels[record.type], record.type === 'other' ? named(state.activityTypes, record.activityTypeId) : '',
      record.topic, Array.isArray(record.participants) ? record.participants.join('、') : record.participants,
      RoundStore.recordReporterName(state, record) || record.userId, chinaTime(record.submittedAt), record.notes,
      ({ draft: '草稿', confirmed: '已确认' })[record.memo?.status] || '未填写',
      record.memo?.transcript, record.memo?.text, record.attachments?.length || 0, record.taskId, record.plannedDate || '', record.plannedDate ? record.date : '']);
  }
  const xmlHead = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  return zip([
    ['[Content_Types].xml', xmlHead + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
    ['_rels/.rels', xmlHead + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', xmlHead + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + '<sheets><sheet name="汇总" sheetId="1" r:id="rId1"/><sheet name="记录明细" sheetId="2" r:id="rId2"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', xmlHead + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>'
      + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', xmlHead + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<fonts count="2"><font><sz val="11"/><name val="Microsoft YaHei"/></font><font><b/><sz val="11"/><name val="Microsoft YaHei"/></font></fonts>'
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
      + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment vertical="top" wrapText="1"/></xf>'
      + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs>'
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'],
    ['xl/worksheets/sheet1.xml', worksheet(summary, summaryWidths)],
    ['xl/worksheets/sheet2.xml', worksheet(detail, [20, 15, 20, 18, 22, 22, 42, 28, 18, 34, 42, 15, 60, 60, 12, 24])],
  ]);
}

function recordForExport(record, state) {
  const source = state?.records?.find(item => item.id === record?.id);
  if (!source || !state.departments?.some(item => item.id === source.deptId)) {
    fail(404, 'EXPORT_RECORD_NOT_FOUND', '找不到可导出的记录。');
  }
  return source;
}

function recordFacts(source, state) {
  const facts = [
    ['记录编号', source.id], ['教学活动', labels[source.type] || source.type], ['活动日期', source.date],
    ['科室', named(state.departments, source.deptId)], ['带教教师', RoundStore.recordTeacherName(state, source) || source.teacherId || ''],
    ['上报人', RoundStore.recordReporterName(state, source) || source.userId], ['提交时间', chinaTime(source.submittedAt)],
    ['状态', source.voidedAt ? '已撤销' : source.completion === 'late' ? '补报完成' : '已上报'],
    ['参与人员', Array.isArray(source.participants) ? source.participants.join('、') : source.participants],
  ];
  if (source.type === 'other') facts.push(['活动类型', named(state.activityTypes, source.activityTypeId)]);
  if (source.plannedDate) facts.splice(2, 1, ['计划查房日', source.plannedDate], ['实际查房日', source.date]);
  return facts;
}

function buildRecordHtml({ record, state, baseUrl, attachmentLinks }) {
  let origin = '';
  if (baseUrl !== undefined) {
    let parsed;
    try { parsed = new URL(baseUrl); } catch { fail(400, 'EXPORT_ORIGIN_INVALID', '导出系统地址无效。'); }
    if (typeof baseUrl !== 'string' || !['http:', 'https:'].includes(parsed.protocol)
      || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash
      || (baseUrl !== parsed.origin && baseUrl !== parsed.origin + '/')) {
      fail(400, 'EXPORT_ORIGIN_INVALID', '导出系统地址必须是完整的 HTTP 或 HTTPS 站点地址。');
    }
    origin = parsed.origin;
  }
  const source = recordForExport(record, state);
  const archive = attachmentLinks !== undefined;
  const attachments = source.attachments || [];
  if (archive) {
    if (!attachmentLinks || typeof attachmentLinks !== 'object' || Array.isArray(attachmentLinks)
      || Object.keys(attachmentLinks).length !== attachments.length
      || attachments.some(attachment => !Object.hasOwn(attachmentLinks, attachment.id)
        || typeof attachmentLinks[attachment.id] !== 'string' || !internalAttachmentPath.test(attachmentLinks[attachment.id]))) {
      fail(400, 'EXPORT_ATTACHMENT_PATH_INVALID', '归档材料路径无效。');
    }
  }
  const block = (title, value) => '<section><h2>' + escapeXml(title) + '</h2><p class="text">' + escapeXml(value || '未填写') + '</p></section>';
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + escapeXml(source.topic || '教学活动记录') + '</title>'
    + '<style>body{font:15px/1.65 "Microsoft YaHei",sans-serif;color:#17283a;max-width:920px;margin:32px auto;padding:0 24px}'
    + 'h1{font-size:26px}h2{font-size:18px;margin:24px 0 8px}dl{display:grid;grid-template-columns:140px 1fr;margin:20px 0}'
    + 'dt,dd{margin:0;padding:7px 0;border-bottom:1px solid #dbe3eb}dt{color:#526273}.text{white-space:pre-wrap;overflow-wrap:anywhere}'
    + 'a{color:#175da5;overflow-wrap:anywhere}.hint{color:#526273;font-size:13px}li{margin:8px 0}'
    + '@media print{body{margin:0;max-width:none;padding:0;font-size:11pt}a{color:inherit}section{break-inside:avoid}h1,h2{break-after:avoid}}</style></head><body>'
    + '<h1>' + escapeXml(source.topic || '教学活动记录') + '</h1><p class="hint">'
    + (archive ? '本归档含当前记录版本的文字和材料。解压后打开 record.html 可离线查看，也可使用浏览器打印。更正历史中的旧版材料请回系统查阅。'
      : '可使用浏览器打印功能打印此记录。文字可离线保存，附件需另行下载。') + '</p>'
    + '<dl>' + recordFacts(source, state).map(([title, value]) => '<dt>' + escapeXml(title) + '</dt><dd>' + escapeXml(value || '—') + '</dd>').join('') + '</dl>'
    + block('活动说明', source.notes) + block('原始转写', source.memo?.transcript)
    + block('纪要' + (source.memo?.status === 'confirmed' ? '（已确认）' : '（草稿）'), source.memo?.text)
    + '<section><h2>现场材料</h2><p class="hint">'
    + (archive ? '材料位于 attachments 目录，保留材料文件与本页的相对位置即可离线打开。'
      : '以下链接需在系统登录状态下访问。离线查看时，请使用另行保存的附件。') + '</p>'
    + (attachments.length ? '<ul>' + attachments.map(attachment => '<li><a href="'
      + escapeXml(archive ? attachmentLinks[attachment.id] : origin + '/api/attachments/' + encodeURIComponent(attachment.id))
      + '" download="' + escapeXml(archive ? attachmentLinks[attachment.id].slice('attachments/'.length) : attachment.name) + '">'
      + escapeXml(attachment.name) + '</a> · ' + escapeXml(attachment.type) + '</li>').join('') + '</ul>' : '<p>暂无附件</p>')
    + '</section></body></html>';
}

function buildRecordPdfHtml({ record, state, photoUrls }) {
  const source = recordForExport(record, state);
  const title = escapeXml(source.topic || '教学活动记录');
  const confirmed = source.memo?.status === 'confirmed' && Boolean(source.memo.text?.trim());
  const materials = source.attachments || [];
  const photos = materials.filter(item => item.type?.startsWith('image/'));
  const otherFiles = materials.filter(item => !item.type?.startsWith('image/'));
  const info = recordFacts(source, state).filter(([label, value]) => label !== '参与人员' || value);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src file:; base-uri 'none'; form-action 'none'">
    <title>${title}</title>
    <style>
      @page { size: A4; margin: 15mm; }
      body { margin: 0; color: #17283a; font: 11pt/1.65 "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; overflow-wrap: anywhere; }
      header { border-bottom: 2px solid #27578c; padding-bottom: 4mm; }
      h1 { margin: 1mm 0 0; font-size: 21pt; line-height: 1.35; }
      h2 { font-size: 13pt; margin: 5mm 0 2mm; }
      h1, h2, dt { break-after: avoid; }
      p { margin: 0 0 2mm; }
      .secondary, dt, figcaption { color: #526273; }
      dl { display: grid; grid-template-columns: 1fr 1fr; gap: 1.8mm 6mm; margin: 4mm 0; }
      dl div { border-bottom: 1px solid #dbe3eb; padding: 1mm 0; break-inside: avoid; }
      dt, figcaption { font-size: 9pt; }
      dd { margin: 0; }
      .text { white-space: pre-wrap; }
      figure { display: inline-block; vertical-align: top; width: 47%; margin: 0 2% 4mm 0; break-inside: avoid; }
      img { display: block; max-width: 100%; max-height: 62mm; object-fit: contain; margin-bottom: 1mm; }
      ul { margin-top: 0; }
    </style></head><body>
    <header><div class="secondary">教学活动记录</div><h1>${title}</h1></header>
    <dl>${info.map(([label, value]) => `<div><dt>${escapeXml(label)}</dt><dd>${escapeXml(value || '—')}</dd></div>`).join('')}</dl>
    ${source.notes ? `<section><h2>活动说明</h2><p class="text">${escapeXml(source.notes)}</p></section>` : ''}
    <section><h2>纪要</h2>${confirmed ? `<p class="text">${escapeXml(source.memo.text)}</p>`
      : '<p class="secondary">纪要待确认</p>'}</section>
    <section><h2>现场照片</h2>${photos.length ? photos.map(photo => {
      const url = photoUrls.get(photo.id);
      return url ? `<figure><img src="${escapeXml(url)}" alt=""><figcaption>${escapeXml(photo.name)}</figcaption></figure>`
        : `<p class="secondary">${escapeXml(photo.name)}（图片文件不可用）</p>`;
    }).join('') : '<p class="secondary">未上传照片</p>'}</section>
    ${otherFiles.length ? `<section><h2>其他材料</h2><ul>${otherFiles.map(item => `<li>${escapeXml(item.name)}</li>`).join('')}</ul></section>` : ''}
    </body></html>`;
}

function buildRecordArchive({ record, state, attachments }) {
  const source = recordForExport(record, state);
  const references = source.attachments || [];
  if (!Array.isArray(attachments) || attachments.length !== references.length) {
    fail(400, 'EXPORT_ATTACHMENTS_INCOMPLETE', '归档材料不完整，请重新下载。');
  }
  const resolved = new Map();
  for (const attachment of attachments) {
    if (!attachment || typeof attachment.id !== 'string' || resolved.has(attachment.id)
      || !references.some(reference => reference.id === attachment.id)) {
      fail(400, 'EXPORT_ATTACHMENT_MISMATCH', '归档材料编号无效或不属于此记录。');
    }
    if (!Buffer.isBuffer(attachment.bytes) || !attachment.bytes.length) {
      fail(400, 'EXPORT_ATTACHMENT_BYTES_MISSING', '归档材料缺少文件内容，请重新下载。');
    }
    resolved.set(attachment.id, attachment);
  }
  const links = Object.create(null);
  const manifest = [];
  const files = [];
  let totalBytes = 0;
  for (const reference of references) {
    const attachment = resolved.get(reference.id);
    if (!attachment) fail(400, 'EXPORT_ATTACHMENTS_INCOMPLETE', '归档材料不完整，请重新下载。');
    totalBytes += attachment.bytes.length;
    if (totalBytes >= archiveLimit) fail(413, 'EXPORT_ARCHIVE_TOO_LARGE', '完整归档超过 200 MiB，请减少材料后重试。');
    const type = String(attachment.type || '').split(';')[0].trim().toLowerCase();
    const extension = Object.hasOwn(attachmentExtensions, type) ? attachmentExtensions[type] : 'bin';
    const file = 'attachments/' + randomUUID() + '.' + extension;
    links[reference.id] = file;
    manifest.push({ id: reference.id, name: String(attachment.name || reference.name || ''), type,
      size: attachment.bytes.length, path: file });
    files.push([file, attachment.bytes]);
  }
  const document = buildRecordHtml({ record: source, state, attachmentLinks: links });
  const json = JSON.stringify({
    formatVersion: 1,
    scope: 'current-record-version',
    historyAttachmentsIncluded: false,
    record: {
      ...source,
      departmentName: named(state.departments, source.deptId),
      teacherName: RoundStore.recordTeacherName(state, source) || source.teacherId || '',
      uploaderName: RoundStore.recordReporterName(state, source) || source.userId,
      activityTypeName: source.type === 'other' ? named(state.activityTypes, source.activityTypeId) : '',
    },
    attachments: manifest,
  }, null, 2);
  const entries = [['record.html', document], ['record.json', json], ...files];
  const packageSize = 22 + entries.reduce((size, [name, content]) =>
    size + (Buffer.isBuffer(content) ? content.length : Buffer.byteLength(content)) + 76 + Buffer.byteLength(name) * 2, 0);
  if (packageSize > archiveLimit) fail(413, 'EXPORT_ARCHIVE_TOO_LARGE', '完整归档超过 200 MiB，请减少材料后重试。');
  return zip(entries);
}

module.exports = { buildWorkbook, buildRecordHtml, buildRecordPdfHtml, buildRecordArchive };
