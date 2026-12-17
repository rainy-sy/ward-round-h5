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
    const taskDate=t=>RoundStore.taskStatisticsDate({...t,type:t.type||type});
    const bedside = taskTrend && type === 'bedside';
    const weekly = bedside || (Date.parse(to) - Date.parse(from)) / dayMs + 1 > 45;
    const heading = taskTrend
      ? (RoundStore.labels[type]+'任务趋势')
      : (weekly ? '每周有效记录次数' : '每日有效记录次数');
    const series = taskTrend
      ? [{ label: '计划任务', color: '#82b6ff' }, { label: RoundStore.statusLabel('done'), color: '#1bb990' }]
      : [{ label: '有效记录次数', color: '#3987fb' }];
    const unit = taskTrend ? '项' : '次';
    const allowedDepartments = new Set(state.departments.map(item => item.id));
    const data = taskTrend ? tasks.filter(task => {
      const date = taskDate(task);
      return validDate(date) && date >= from && date <= to;
    }) : state.records.filter(record => !record.voidedAt && allowedDepartments.has(record.deptId)
      && types.has(record.type) && validDate(record.date) && record.date >= from && record.date <= to
      && (!type || type === 'all' || record.type === type) && (!deptId || record.deptId === deptId)
      && (!teacherId || RoundStore.teacherIds(record).includes(teacherId))
      && (!activityTypeId || (record.type === 'other' && record.activityTypeId === activityTypeId)));
    if (!data.length) {
      host.innerHTML = '<h2>' + heading + '</h2><p class="empty" data-trend-empty>'
        + (taskTrend ? '所选条件暂无计划任务。' : '所选条件暂无有效记录。') + '</p>';
      return;
    }
    const step = weekly ? 7 : 1;
    const firstWeek = weekly ? weekStart(from) : from;
    const buckets = [];
    for (let date = firstWeek; date <= to; date = addDays(date, step)) {
      const firstDate = date < from ? from : date;
      const bucketEnd = addDays(date, step - 1);
      const lastDate = bucketEnd > to ? to : bucketEnd;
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
      const date = taskTrend ? taskDate(item) : item.date;
      const bucket = indexed.get(weekly ? weekStart(date) : date);
      bucket.counts[0]++;
      if (taskTrend && (item.status === 'done' || item.status === 'late')) {
        bucket.counts[1]++;
        completed++;
      }
    }
    const maximum = Math.max(1, ...buckets.flatMap(bucket => bucket.counts));
    const width = 360, height = 166, plotHeight = 118, left = 23, bottom = 132;
    const stride = (width - left - 12) / buckets.length;
    const barStep = Math.min(21, stride * 0.8 / series.length);
    const barWidth = barStep * 0.9;
    const groupWidth = series.length * barStep;
    const titleId = 'round-trend-title-' + (++sequence);
    const descriptionId = 'round-trend-description-' + sequence;
    const ticks = [...new Set([0, Math.ceil(maximum / 2), maximum])].sort((a, b) => a - b);
    const axes = ticks.map(tick => {
      const y = bottom - (tick / maximum) * plotHeight;
      return '<line x1="' + left + '" x2="' + (width - 12) + '" y1="' + y + '" y2="' + y + '" stroke="#e7edf6" stroke-dasharray="4 3"/>'
        + '<text x="' + (left - 8) + '" y="' + (y + 4) + '" text-anchor="end" fill="#52647a" font-size="12">' + tick + '</text>';
    }).join('');
    const labelEvery = Math.max(1, Math.ceil(buckets.length / 6));
    const bars = buckets.map((bucket, index) => {
      const center = left + (index + 0.5) * stride;
      const group = bucket.counts.map((count, position) => {
        const x = center - groupWidth / 2 + position * barStep + 1;
        const barHeight = (count / maximum) * plotHeight;
        return '<rect x="' + x.toFixed(2) + '" y="' + (bottom - barHeight).toFixed(2)
          + '" width="' + barWidth.toFixed(2) + '" height="' + barHeight.toFixed(2) + '" rx="2" fill="' + series[position].color + '"><title>'
          + escape(bucket.label + ' ' + series[position].label + ' ' + count + ' ' + unit) + '</title></rect>';
      }).join('');
      const label = index === buckets.length - 1 || (index % labelEvery === 0 && (buckets.length - index - 1) * stride >= 46);
      return '<g data-bucket="' + index + '"><rect class="trend-track" x="' + (center - stride/2) + '" y="0" width="' + stride + '" height="' + bottom + '"/>'
        + group + '</g>' + (label
          ? '<text x="' + Math.min(width-18, center).toFixed(2) + '" y="154" text-anchor="middle" fill="#52647a" font-size="11">'
            + escape(bucket.short) + '</text>' : '');
    }).join('');
    const totalText = taskTrend ? '计划 ' + data.length + ' 项，' + series[1].label + ' ' + completed + ' 项。' : '合计 ' + data.length + ' 次。';
    const legend = taskTrend ? '<div class="trend-key">' + series.map(item => '<span><i style="background:'
      + item.color + '"></i>' + item.label + '</span>').join('') + '</div>' : '';
    const entry = bucket => bucket.label + '　' + bucket.counts.map((count, position) =>
      series[position].label + ' ' + count + ' ' + unit).join('　');
    host.innerHTML = '<div class="card-head"><h2>' + (taskTrend ? '任务趋势' : '上报趋势') + '</h2>' + legend + '</div>'
      + '<div class="trend-plot"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' ' + height
      + '" role="img" aria-labelledby="' + titleId + ' ' + descriptionId + '"><title id="' + titleId + '">' + heading
      + '</title><desc id="' + descriptionId + '">' + escape(totalText + buckets.map(entry).join('。')) + '</desc>'
      + axes + bars + '</svg><output class="trend-value" hidden></output></div>'
      + '<details><summary>查看趋势数据</summary><div class="flow-table-scroll"><table class="flow-table">'
      + '<caption>' + heading + '</caption><thead><tr><th scope="col">日期范围</th>'
      + series.map(item => '<th scope="col">' + item.label + '</th>').join('') + '</tr></thead><tbody>'
      + buckets.map(bucket => '<tr><th scope="row">' + escape(bucket.label) + '</th>'
        + bucket.counts.map(count => '<td>' + count + '</td>').join('') + '</tr>').join('')
      + '</tbody></table></div></details>';
    const plot = host.querySelector?.('.trend-plot');
    if (!plot) return;
    const output = plot.querySelector('output');
    const inspect = event => {
      const point = event.target.closest('[data-bucket]');
      const last = plot.querySelector('.is-active');
      last?.classList.remove('is-active');
      output.hidden = !point;
      if (point) {
        point.classList.add('is-active');
        output.textContent = entry(buckets[Number(point.dataset.bucket)]);
      }
    };
    plot.onpointermove = inspect;
    plot.onclick = inspect;
    plot.onpointerleave = event => {
      if (event.pointerType === 'mouse') {
        plot.querySelector('.is-active')?.classList.remove('is-active');
        output.hidden = true;
      }
    };
  }

  const api = { renderTrend, exportLink, recordExportLink };
  global.RoundInsights = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
