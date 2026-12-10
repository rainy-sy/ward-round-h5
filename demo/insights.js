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

  function renderTrend(host, { state, type, from, to, deptId, teacherId, activityTypeId, app, tasks }) {
    const escape = value => app.escape(String(value ?? ''));
    const error = message => { host.innerHTML = '<p class="flow-error" role="alert">' + escape(message) + '</p>'; };
    if (!validDate(from) || !validDate(to) || from > to || Date.parse(to) - Date.parse(from) >= 366 * dayMs) {
      error('请选择有效的趋势日期范围，一次最多查看 366 天。');
      return;
    }
    if ((type && type !== 'all' && !types.has(type))
      || (deptId && !state.departments.some(item => item.id === deptId))
      || (teacherId && !RoundStore.recordTeacherOptions(state, deptId).some(item => item.id === teacherId))
      || (activityTypeId && (!state.activityTypes.some(item => item.id === activityTypeId)
        || (type && type !== 'all' && type !== 'other')))) {
      error('所选条件不在当前可查看范围内。');
      return;
    }
    const taskTrend = Array.isArray(tasks);
    const bedside = taskTrend && type === 'bedside';
    const weekly = bedside || (Date.parse(to) - Date.parse(from)) / dayMs + 1 > 45;
    const heading = taskTrend
      ? (bedside ? '床头带教任务趋势' : '教学查房任务趋势')
      : (weekly ? '每周有效记录次数' : '每日有效记录次数');
    const series = taskTrend
      ? [{ label: '计划任务', color: '#2469bd' }, { label: bedside ? '已达标' : '已完成', color: '#148264' }]
      : [{ label: '有效记录次数', color: '#2469bd' }];
    const unit = taskTrend ? '项' : '次';
    const allowedDepartments = new Set(state.departments.map(item => item.id));
    const data = taskTrend ? tasks.filter(task => {
      const date = bedside && !task.weeklyTarget ? task.week : task.date;
      return validDate(date) && date >= from && date <= to;
    }) : state.records.filter(record => !record.voidedAt && allowedDepartments.has(record.deptId)
      && types.has(record.type) && validDate(record.date) && record.date >= from && record.date <= to
      && (!type || type === 'all' || record.type === type) && (!deptId || record.deptId === deptId)
      && (!teacherId || record.teacherId === teacherId)
      && (!activityTypeId || (record.type === 'other' && record.activityTypeId === activityTypeId)));
    if (!data.length) {
      host.innerHTML = '<h2>' + heading + '</h2><p class="empty" data-trend-empty>'
        + (taskTrend ? '所选条件暂无计划任务。' : '所选条件暂无有效记录。') + '</p>';
      return;
    }
    const step = weekly ? 7 : 1;
    const firstWeek = weekly ? weekStart(from) : from;
    const containsFirstWeek = bedside && data.some(task => task.weeklyTarget && weekStart(task.date) === firstWeek);
    const start = bedside && firstWeek < from && !containsFirstWeek ? addDays(firstWeek, 7) : firstWeek;
    const buckets = [];
    for (let date = start; date <= to; date = addDays(date, step)) {
      const firstDate = !bedside && date < from ? from : date;
      const bucketEnd = addDays(date, step - 1);
      const lastDate = !bedside && bucketEnd > to ? to : bucketEnd;
      buckets.push({
        key: date,
        label: weekly ? firstDate + ' 至 ' + lastDate : date,
        short: firstDate.slice(5),
        counts: series.map(() => 0),
      });
    }
    const indexed = new Map(buckets.map(bucket => [bucket.key, bucket]));
    let completed = 0;
    for (const item of data) {
      const date = bedside ? item.week : item.date;
      const bucket = indexed.get(weekly ? weekStart(date) : date);
      bucket.counts[0]++;
      if (taskTrend && (item.status === 'done' || item.status === 'late')) {
        bucket.counts[1]++;
        completed++;
      }
    }
    const maximum = Math.max(1, ...buckets.flatMap(bucket => bucket.counts));
    const width = Math.max(320, buckets.length * (taskTrend ? 48 : 34) + 72);
    const height = 250;
    const plotHeight = 154;
    const left = 44;
    const bottom = 192;
    const available = width - left - 20;
    const stride = available / buckets.length;
    const groupWidth = Math.min(series.length * 26, stride * 0.75);
    const barStep = groupWidth / series.length;
    const barWidth = barStep - 2;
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
      const center = left + (index + 0.5) * stride;
      const group = bucket.counts.map((count, position) => {
        const x = center - groupWidth / 2 + position * barStep + 1;
        const barHeight = (count / maximum) * plotHeight;
        return '<rect x="' + x.toFixed(2) + '" y="' + (bottom - barHeight).toFixed(2)
          + '" width="' + barWidth.toFixed(2) + '" height="' + barHeight.toFixed(2) + '" rx="2" fill="' + series[position].color + '"><title>'
          + escape(bucket.label + ' ' + series[position].label + ' ' + count + ' ' + unit) + '</title></rect>';
      }).join('');
      return group + (index % labelEvery === 0 || index === buckets.length - 1
          ? '<text x="' + center.toFixed(2) + '" y="216" text-anchor="middle" fill="#52647a" font-size="11">'
            + escape(bucket.short) + '</text>' : '');
    }).join('');
    const explanation = taskTrend
      ? (bedside ? '按周一归属，每个科室每周计一项任务。' : '按计划执行日期统计，补报计入原任务日期。')
        + '计划 ' + data.length + ' 项，' + series[1].label + ' ' + completed + ' 项。'
      : '按活动日期统计已保存且有效的上报记录，每条计一次。'
        + (weekly ? '每周从周一开始，首尾周按所选日期截取。' : '') + '合计 ' + data.length + ' 次。';
    const legend = taskTrend ? '<p class="muted">' + series.map(item => '<span aria-hidden="true" style="color:'
      + item.color + '">●</span> ' + item.label).join('&emsp;') + '</p>' : '';
    const description = buckets.map(bucket => bucket.label + '，' + bucket.counts.map((count, position) =>
      series[position].label + ' ' + count + ' ' + unit).join('，')).join('。');
    host.innerHTML = '<h2>' + heading + '</h2><p class="muted">' + explanation + '</p>' + legend
      + '<div style="overflow-x:auto"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' ' + height
      + '" role="img" aria-labelledby="' + titleId + ' ' + descriptionId + '" style="display:block;width:100%;min-width:'
      + width + 'px;height:auto"><title id="' + titleId + '">' + heading + '</title><desc id="' + descriptionId + '">'
      + escape(explanation + description) + '</desc>' + axes + bars
      + '<text x="12" y="20" fill="#52647a" font-size="12">' + (taskTrend ? '任务数' : '记录数') + '</text></svg></div>'
      + '<details><summary>查看趋势数据</summary><div class="flow-table-scroll"><table class="flow-table">'
      + '<caption>' + heading + '</caption><thead><tr><th scope="col">日期范围</th>'
      + series.map(item => '<th scope="col">' + item.label + '</th>').join('') + '</tr></thead><tbody>'
      + buckets.map(bucket => '<tr><th scope="row">' + escape(bucket.label) + '</th>'
        + bucket.counts.map(count => '<td>' + count + '</td>').join('') + '</tr>').join('')
      + '</tbody></table></div></details>';
  }

  const api = { renderTrend, exportLink, recordExportLink };
  global.RoundInsights = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
