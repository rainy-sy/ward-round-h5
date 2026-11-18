(function (global) {
  'use strict';

  const dayMs = 86_400_000;
  const types = new Set(['teaching', 'non-teaching', 'bedside', 'other']);
  let sequence = 0;

  function validDate(value) {
    const timestamp = Date.parse(value + 'T00:00:00Z');
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      && Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
  }

  function addDays(date, days) {
    return new Date(Date.parse(date + 'T00:00:00Z') + days * dayMs).toISOString().slice(0, 10);
  }

  function weekStart(date) {
    const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
    return addDays(date, -((weekday + 6) % 7));
  }

  function exportLink(params = {}) {
    const query = new URLSearchParams();
    for (const key of ['type', 'from', 'to', 'deptId', 'teacherId', 'activityTypeId', 'sort', 'dir']) {
      if (params[key] !== undefined && params[key] !== null && params[key] !== '') query.set(key, String(params[key]));
    }
    return '/api/exports/records.xlsx' + (query.size ? '?' + query : '');
  }

  function recordExportLink(id) {
    return '/api/records/' + encodeURIComponent(String(id)) + '/export';
  }

  function renderTrend(host, { state, type, from, to, deptId, teacherId, activityTypeId, app }) {
    const escape = value => app.escape(String(value ?? ''));
    const error = message => { host.innerHTML = '<p class="flow-error" role="alert">' + escape(message) + '</p>'; };
    if (!validDate(from) || !validDate(to) || from > to || Date.parse(to) - Date.parse(from) >= 366 * dayMs) {
      error('请选择有效的趋势日期范围，一次最多查看 366 天。');
      return;
    }
    if ((type && type !== 'all' && !types.has(type))
      || (deptId && !state.departments.some(item => item.id === deptId))
      || (teacherId && !state.teachers.some(item => item.id === teacherId && (!deptId || item.deptId === deptId)))
      || (activityTypeId && (!state.activityTypes.some(item => item.id === activityTypeId)
        || (type && type !== 'all' && type !== 'other')))) {
      error('所选条件不在当前可查看范围内。');
      return;
    }
    const allowedDepartments = new Set(state.departments.map(item => item.id));
    const records = state.records.filter(record => !record.voidedAt && allowedDepartments.has(record.deptId)
      && types.has(record.type) && validDate(record.date) && record.date >= from && record.date <= to
      && (!type || type === 'all' || record.type === type) && (!deptId || record.deptId === deptId)
      && (!teacherId || record.teacherId === teacherId)
      && (!activityTypeId || (record.type === 'other' && record.activityTypeId === activityTypeId)));
    const weekly = (Date.parse(to) - Date.parse(from)) / dayMs + 1 > 45;
    const step = weekly ? 7 : 1;
    const start = weekly ? weekStart(from) : from;
    const buckets = [];
    for (let date = start; date <= to; date = addDays(date, step)) {
      const firstDate = date < from ? from : date;
      const lastDate = addDays(date, step - 1) > to ? to : addDays(date, step - 1);
      buckets.push({
        key: date,
        label: weekly ? firstDate + ' 至 ' + lastDate : date,
        short: firstDate.slice(5),
        count: 0,
      });
    }
    const indexed = new Map(buckets.map(bucket => [bucket.key, bucket]));
    for (const record of records) indexed.get(weekly ? weekStart(record.date) : record.date).count++;
    const maximum = Math.max(1, ...buckets.map(bucket => bucket.count));
    const width = Math.max(560, buckets.length * 34 + 72);
    const height = 250;
    const plotHeight = 154;
    const left = 44;
    const bottom = 192;
    const available = width - left - 20;
    const stride = available / buckets.length;
    const barWidth = Math.min(24, stride * 0.65);
    const titleId = 'round-trend-title-' + (++sequence);
    const descriptionId = 'round-trend-description-' + sequence;
    const ticks = [...new Set([0, Math.ceil(maximum / 2), maximum])].sort((a, b) => a - b);
    const axes = ticks.map(tick => {
      const y = bottom - (tick / maximum) * plotHeight;
      return '<line x1="' + left + '" x2="' + (width - 20) + '" y1="' + y + '" y2="' + y + '" stroke="#dbe4ef"/>'
        + '<text x="' + (left - 8) + '" y="' + (y + 4) + '" text-anchor="end" fill="#52647a" font-size="12">' + tick + '</text>';
    }).join('');
    const labelEvery = Math.max(1, Math.ceil(buckets.length / 12));
    const bars = buckets.map((bucket, index) => {
      const x = left + index * stride + (stride - barWidth) / 2;
      const barHeight = (bucket.count / maximum) * plotHeight;
      return '<rect x="' + x.toFixed(2) + '" y="' + (bottom - barHeight).toFixed(2)
        + '" width="' + barWidth.toFixed(2) + '" height="' + barHeight.toFixed(2) + '" rx="2" fill="#2469bd"><title>'
        + escape(bucket.label + '，' + bucket.count + ' 次') + '</title></rect>'
        + (index % labelEvery === 0 || index === buckets.length - 1
          ? '<text x="' + (x + barWidth / 2).toFixed(2) + '" y="216" text-anchor="middle" fill="#52647a" font-size="11">'
            + escape(bucket.short) + '</text>' : '');
    }).join('');
    const heading = weekly ? '每周有效记录次数' : '每日有效记录次数';
    host.innerHTML = '<h2>' + heading + '</h2><p class="muted">按活动日期统计已保存且有效的记录，每条计一次。'
      + (weekly ? '每周从周一开始，首尾周按所选日期截取。' : '') + '合计 ' + records.length + ' 次。</p>'
      + '<div style="overflow-x:auto"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' ' + height
      + '" role="img" aria-labelledby="' + titleId + ' ' + descriptionId + '" style="display:block;width:100%;min-width:'
      + width + 'px;height:auto"><title id="' + titleId + '">' + heading + '</title><desc id="' + descriptionId + '">'
      + escape(from + ' 至 ' + to + '。纵轴为有效记录次数。' + buckets.map(bucket => bucket.label + '：' + bucket.count + ' 次').join('；'))
      + '</desc>' + axes + bars + '<text x="12" y="20" fill="#52647a" font-size="12">次数</text></svg></div>'
      + (!records.length ? '<p class="muted">所选条件暂无有效记录。</p>' : '')
      + '<details><summary>查看趋势数据</summary><div class="flow-table-scroll"><table class="flow-table">'
      + '<caption>' + heading + '</caption><thead><tr><th scope="col">日期范围</th><th scope="col">有效记录次数</th></tr></thead><tbody>'
      + buckets.map(bucket => '<tr><th scope="row">' + escape(bucket.label) + '</th><td>' + bucket.count + '</td></tr>').join('')
      + '</tbody></table></div></details>';
  }

  const api = { renderTrend, exportLink, recordExportLink };
  global.RoundInsights = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
