'use strict';

// 将 output/汇报截图 下的截图以 base64 内嵌，生成自包含的汇报 HTML。
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const shotDir = path.join(root, 'output/汇报截图');
const templatePath = path.join(__dirname, 'report-template.html');
const outputPath = path.join(root, '医院教学查房上报系统-功能汇报.html');

const SHOT = {
  homeBefore: '01-工作台-操作前.png',
  calendarBefore: '02-教学查房月历-操作前.png',
  reportForm: '03-上报表单.png',
  calendarAfter: '04-教学查房月历-操作后.png',
  recordDetail: '05-记录详情-附件水印.png',
  statistics: '06-数据统计-操作后.png',
  teachers: '07-教师名录-账号同步.png',
  schedule: '08-周期配置.png',
  reminders: '09-提醒队列-待接入钉钉.png',
  backup: '10-备份恢复.png',
  permission: '11-权限隔离-外科视角.png'
};

let html = fs.readFileSync(templatePath, 'utf8');
for (const [key, file] of Object.entries(SHOT)) {
  const fileFull = path.join(shotDir, file);
  if (!fs.existsSync(fileFull)) throw new Error('缺截图: ' + file);
  const base64 = fs.readFileSync(fileFull).toString('base64');
  const token = '{{IMG:' + key + '}}';
  if (!html.includes(token)) throw new Error('模板缺占位符: ' + token);
  html = html.split(token).join('data:image/png;base64,' + base64);
}
fs.writeFileSync(outputPath, html, 'utf8');
console.log('✅ 生成:', outputPath);
console.log('   大小:', Math.round(fs.statSync(outputPath).size / 1024) + ' KB');
