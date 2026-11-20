'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const { createMedia } = require('../backend/media');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4XkAAAAASUVORK5CYII=', 'base64');
const actor = { id: 'teacher-a', deptId: 'medicine', role: 'staff' };
const colleague = { id: 'teacher-b', deptId: 'medicine', role: 'staff' };
const other = { id: 'teacher-c', deptId: 'surgery', role: 'staff' };
const admin = { id: 'admin', deptId: 'medicine', role: 'admin' };
const input = { name: '查房现场.png', type: 'image/png', bytes: png };

function fixture(t) {
  const temp = realpathSync(tmpdir());
  const directory = mkdtempSync(path.join(temp, 'ward-round-media-test-'));
  const db = new DatabaseSync(path.join(directory, 'test.sqlite'));
  t.after(() => {
    db.close();
    assert.equal(path.dirname(directory), temp);
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, db };
}

test('附件写入文件目录并跨初始化保留，引用只信任服务端元数据', t => {
  const { db } = fixture(t);
  const media = createMedia(db);
  const attachment = media.save(actor, input);
  const stored = media.get(actor, attachment.id, { records: [] });
  assert.deepEqual(readFileSync(stored.path), png);
  assert.equal(Object.hasOwn(stored, 'bytes'), false);
  assert.equal(db.prepare('PRAGMA table_info(attachments)').all().some(column => column.name === 'bytes'), false);
  assert.equal(db.prepare('SELECT version FROM media_schema').get().version, 2);
  assert.deepEqual(media.canonicalize([{ ...attachment, type: 'text/html', size: 1 }], actor), [attachment]);
  const reopened = createMedia(db);
  assert.deepEqual(readFileSync(reopened.get(actor, attachment.id, { records: [] }).path), png);
  assert.throws(() => media.canonicalize([attachment, attachment], actor), { status: 400 });
  assert.throws(() => media.save(actor, { ...input, type: 'image/jpeg' }), { status: 415 });
  assert.throws(() => media.save(actor, { ...input, bytes: Buffer.alloc(10 * 1024 * 1024 + 1) }), { status: 413 });
});

test('旧 BLOB 附件迁移保留编号和内容，重复启动安全', t => {
  const { db } = fixture(t);
  db.exec(`CREATE TABLE attachments (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, owner_dept_id TEXT NOT NULL,
    name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, duration REAL, bytes BLOB NOT NULL
  )`);
  const id = randomUUID();
  db.prepare('INSERT INTO attachments VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, actor.id, actor.deptId, input.name, input.type, png.length, null, png);
  const media = createMedia(db);
  const migrated = media.get(actor, id, { records: [] });
  assert.equal(migrated.id, id);
  assert.equal(migrated.name, input.name);
  assert.deepEqual(readFileSync(migrated.path), png);
  assert.equal(readdirSync(path.dirname(migrated.path)).length, 1);
  const again = createMedia(db);
  assert.deepEqual(again.canonicalize([{ id }], actor), [{ id, name: input.name, type: input.type, size: png.length }]);
  assert.equal(readdirSync(path.dirname(migrated.path)).length, 1);
});

test('迁移途中失败回滚旧表及新文件，修正后可重试', t => {
  const { db, directory } = fixture(t);
  db.exec(`CREATE TABLE attachments (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, owner_dept_id TEXT NOT NULL,
    name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, duration REAL, bytes BLOB NOT NULL
  )`);
  const insert = db.prepare('INSERT INTO attachments VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const good = randomUUID();
  const bad = randomUUID();
  insert.run(good, actor.id, actor.deptId, input.name, input.type, png.length, null, png);
  insert.run(bad, actor.id, actor.deptId, input.name, input.type, png.length + 1, null, png);
  assert.throws(() => createMedia(db), /迁移已取消/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM attachments').get().count, 2);
  assert.equal(db.prepare('PRAGMA table_info(attachments)').all().some(column => column.name === 'bytes'), true);
  assert.deepEqual(readdirSync(path.join(directory, 'attachments')), []);
  db.prepare('UPDATE attachments SET size = ? WHERE id = ?').run(png.length, bad);
  const recovered = createMedia(db);
  assert.deepEqual(readFileSync(recovered.get(actor, good, { records: [] }).path), png);
  assert.deepEqual(readFileSync(recovered.get(actor, bad, { records: [] }).path), png);
});

test('访问与删除覆盖原记录、修订历史和管理员跨科室替换', t => {
  const { db } = fixture(t);
  const media = createMedia(db);
  const previous = media.save(other, input);
  const record = {
    id: 'record-1', deptId: other.deptId, attachments: [],
    revisions: [{ previous: { attachments: [previous] } }],
  };
  const state = { records: [record] };
  assert.equal(media.get(null, previous.id, state), null);
  assert.equal(media.get(actor, previous.id, state), null);
  assert.equal(media.get(other, previous.id, state).id, previous.id);
  assert.equal(media.get(admin, previous.id, state).id, previous.id);
  assert.equal(media.discard(other, previous.id, state), false);
  assert.deepEqual(media.canonicalize([previous], admin, { recordId: record.id, record }), [previous]);
  assert.throws(() => media.canonicalize([previous], actor, { record }), { status: 403 });

  const replacement = media.save(admin, { ...input, deptId: other.deptId });
  assert.deepEqual(media.canonicalize([replacement], admin, { record }), [replacement]);
  assert.equal(media.get(other, replacement.id, state), null);
  assert.equal(media.discard(admin, replacement.id, state), true);
  assert.equal(media.get(admin, replacement.id, state), null);
  assert.throws(() => media.save(actor, { ...input, deptId: other.deptId }), { status: 403 });
  const owned = media.save(actor, input);
  assert.equal(media.get(colleague, owned.id, state), null);
  assert.equal(media.discard(colleague, owned.id, state), false);
  assert.equal(media.discard(actor, owned.id, state), true);
  const linked = media.save(actor, input);
  const linkedState = { records: [{ id: 'another-record', deptId: actor.deptId, attachments: [linked] }] };
  assert.throws(() => media.canonicalize([linked], actor, { state: linkedState }), { status: 409 });
});

test('视频校验工具未配置时明确拒绝，失败上传清理临时文件', t => {
  const { db, directory } = fixture(t);
  const media = createMedia(db, { ffprobePath: path.join(directory, 'missing-ffprobe') });
  assert.throws(() => media.save(actor, {
    name: 'clip.webm', type: 'video/webm', bytes: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x12]), duration: 1,
  }), { status: 503 });
  assert.deepEqual(readdirSync(path.join(directory, 'attachments')), []);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM attachments').get().count, 0);
});

const ffmpeg = process.env.WARD_ROUND_FFMPEG || 'D:/LenovoSoftstore/Install/EVluping/ffmpeg.exe';
const ffprobe = process.env.WARD_ROUND_FFPROBE || 'D:/LenovoSoftstore/Install/EVluping/ffprobe.exe';

test('接近 15 秒且带音轨的合规视频可以添加水印，编码结果仍不超过 15 秒', {
  skip: !existsSync(ffmpeg) || !existsSync(ffprobe),
}, t => {
  const { db, directory } = fixture(t);
  const input = path.join(directory, 'limit.mp4');
  const generated = spawnSync(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x120:r=30:d=14.966666',
    '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=44100:duration=14.976',
    '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p', '-y', input,
  ], { windowsHide: true, timeout: 15000, encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr);
  const media = createMedia(db, { ffmpegPath: ffmpeg, ffprobePath: ffprobe });
  const fields = { name: 'limit.mp4', type: 'video/mp4', bytes: readFileSync(input) };
  const original = media.save(actor, fields);
  assert.ok(original.duration >= 14.97 && original.duration <= 15);
  const stamped = media.save(actor, { ...fields, watermark: '张老师 · 2026-11-20 · 李老师' });
  assert.ok(stamped.duration >= 14.9 && stamped.duration <= 15);
  const file = media.get(actor, stamped.id, { records: [] });
  const audio = spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=codec_name', '-of', 'default=nw=1', file.path],
  { windowsHide: true, timeout: 15000, encoding: 'utf8' });
  assert.equal(audio.status, 0, audio.stderr);
  assert.match(audio.stdout, /codec_name=aac/);
});
test('图片在服务端写入真实水印像素，PNG 和 JPEG 返回最终文件元信息', {
  skip: !existsSync(ffmpeg) || !existsSync(ffprobe),
}, t => {
  const { db, directory } = fixture(t);
  const media = createMedia(db, { ffprobePath: ffprobe, ffmpegPath: ffmpeg });
  const watermark = '带教张老师\n2026-11-18 16:30\n上报李老师';
  for (const extension of ['png', 'jpg']) {
    const source = path.join(directory, 'source.' + extension);
    const generated = spawnSync(ffmpeg, [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240',
      '-frames:v', '1', '-threads', '1', '-y', source,
    ], { windowsHide: true, encoding: 'utf8', timeout: 15000 });
    assert.equal(generated.status, 0, generated.stderr);
    const original = readFileSync(source);
    const type = extension === 'jpg' ? 'image/jpeg' : 'image/png';
    const attachment = media.save(actor, { name: '现场照片.' + extension, type, bytes: original, watermark });
    const stored = media.get(actor, attachment.id, { records: [] });
    const finalBytes = readFileSync(stored.path);
    assert.equal(attachment.name, '现场照片.' + extension);
    assert.equal(attachment.type, type);
    assert.equal(attachment.size, statSync(stored.path).size);
    assert.ok(attachment.size <= 10 * 1024 * 1024);
    assert.notDeepEqual(finalBytes, original);
    const decoded = spawnSync(ffmpeg, [
      '-v', 'error', '-i', stored.path, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
    ], { windowsHide: true, timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
    assert.equal(decoded.status, 0, decoded.stderr?.toString());
    assert.equal(decoded.stdout.length, 320 * 240 * 3);
    let brightTop = 0;
    let brightBottom = 0;
    for (let y = 0; y < 240; y++) {
      for (let x = 0; x < 320; x++) {
        const offset = (y * 320 + x) * 3;
        if (decoded.stdout[offset] > 150 && decoded.stdout[offset + 1] > 150 && decoded.stdout[offset + 2] > 150) {
          if (y < 120) brightTop++;
          else brightBottom++;
        }
      }
    }
    assert.equal(brightTop, 0, '原蓝色画面的上半部应保留。');
    assert.ok(brightBottom > 20, '最终图片底部应含服务端生成的亮色水印文字。');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM attachments').get().count, 2);
  assert.equal(readdirSync(path.join(directory, 'attachments')).length, 2);
});

test('伪图片、过小画面、超像素图片和缺失工具处理失败后不遗留文件或记录', {
  skip: !existsSync(ffmpeg) || !existsSync(ffprobe),
}, t => {
  const { db, directory } = fixture(t);
  const media = createMedia(db, { ffprobePath: ffprobe, ffmpegPath: ffmpeg });
  const watermark = '张老师\n2026-11-18\n李老师';
  const truncated = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01]);
  assert.throws(() => media.save(actor, { name: 'fake.jpg', type: 'image/jpeg', bytes: truncated, watermark }), { status: 422 });
  assert.throws(() => media.save(actor, { ...input, watermark }), { status: 422 });
  const huge = Buffer.from(png);
  huge.writeUInt32BE(8001, 16);
  huge.writeUInt32BE(5000, 20);
  assert.throws(() => media.save(actor, { ...input, bytes: huge, watermark }), { status: 413 });
  const source = path.join(directory, 'valid.png');
  const generated = spawnSync(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240', '-frames:v', '1', '-threads', '1', '-y', source,
  ], { windowsHide: true, encoding: 'utf8', timeout: 15000 });
  assert.equal(generated.status, 0, generated.stderr);
  const disabled = createMedia(db, { ffprobePath: ffprobe, ffmpegPath: path.join(directory, 'missing-ffmpeg') });
  assert.throws(() => disabled.save(actor, { ...input, bytes: readFileSync(source), watermark }), { status: 503 });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM attachments').get().count, 0);
  assert.deepEqual(readdirSync(path.join(directory, 'attachments')), []);
});

test('真实 MP4 与 WebM 从服务端解析时长，篡改客户端时长无效', {
  skip: !existsSync(ffmpeg) || !existsSync(ffprobe),
}, t => {
  const { db, directory } = fixture(t);
  const media = createMedia(db, { ffprobePath: ffprobe });
  function video(extension, seconds, encoder, dimensions = '320x240') {
    const file = path.join(directory, seconds + '.' + extension);
    const result = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=' + dimensions + ':r=10',
      '-t', String(seconds), '-c:v', encoder, '-pix_fmt', 'yuv420p', '-y', file],
    { windowsHide: true, timeout: 15000, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(file);
  }
  const mp4 = media.save(actor, { name: 'short.mp4', type: 'video/mp4', bytes: video('mp4', 1, 'mpeg4'), duration: 99 });
  assert.ok(mp4.duration >= 1 && mp4.duration < 2);
  const webm = media.save(actor, { name: 'short.webm', type: 'video/webm', bytes: video('webm', 1, 'libvpx'), duration: 99 });
  assert.ok(webm.duration >= 1 && webm.duration < 2);
  const watermarked = media.save(actor, {
    name: 'stamped.webm', type: 'video/webm', bytes: video('webm', 1, 'libvpx'),
    watermark: '带教张老师 · 2026-11-18 · 上报李老师',
  });
  assert.equal(watermarked.type, 'video/mp4');
  assert.equal(watermarked.name, 'stamped.mp4');
  const stored = media.get(actor, watermarked.id, { records: [] });
  const frame = spawnSync(ffmpeg, [
    '-v', 'error', '-i', stored.path, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ], { windowsHide: true, timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
  assert.equal(frame.status, 0, frame.stderr?.toString());
  let brightPixels = 0;
  for (let offset = 320 * 190 * 3; offset < frame.stdout.length; offset += 3) {
    if (frame.stdout[offset] > 150 && frame.stdout[offset + 1] > 150 && frame.stdout[offset + 2] > 150) brightPixels++;
  }
  assert.ok(brightPixels > 10, '蓝色视频底部应含可见亮色文字像素。');
  const portrait = media.save(actor, {
    name: 'portrait.mp4', type: 'video/mp4', bytes: video('mp4', 1, 'mpeg4', '240x426'),
    watermark: '张老师\n2026-11-18 15:30\n李老师',
  });
  const portraitFrame = spawnSync(ffmpeg, [
    '-v', 'error', '-i', media.get(actor, portrait.id, { records: [] }).path,
    '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ], { windowsHide: true, timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
  assert.equal(portraitFrame.status, 0, portraitFrame.stderr?.toString());
  const bands = [];
  for (let y = 0; y < 426; y++) {
    const bright = [];
    for (let x = 0; x < 240; x++) {
      const offset = (y * 240 + x) * 3;
      if (portraitFrame.stdout[offset] > 150 && portraitFrame.stdout[offset + 1] > 150 && portraitFrame.stdout[offset + 2] > 150) {
        bright.push(x);
      }
    }
    if (!bright.length) continue;
    assert.ok(bright[0] >= 4 && bright.at(-1) < 236, '水印应保留左右边距。');
    const previous = bands.at(-1);
    if (!previous || y - previous.end > 2) bands.push({ start: y, end: y });
    else previous.end = y;
  }
  assert.equal(bands.length, 3, '竖屏视频应有教师、时间和上传人三条独立文字带。');
  assert.ok(bands[0].start > 300 && bands[2].end < 422, '三条文字应完整显示于竖屏底部。');
  const wrapped = media.save(actor, {
    name: 'wrapped.mp4', type: 'video/mp4', bytes: video('mp4', 1, 'mpeg4', '180x320'),
    watermark: '带教教师张老师这是用于检查长姓名的文字\n2026-11-18 15:30\n上报李老师👩‍⚕️',
  });
  const wrappedFrame = spawnSync(ffmpeg, [
    '-v', 'error', '-i', media.get(actor, wrapped.id, { records: [] }).path,
    '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ], { windowsHide: true, timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
  assert.equal(wrappedFrame.status, 0, wrappedFrame.stderr?.toString());
  for (let y = 0; y < 320; y++) {
    for (const x of [0, 1, 178, 179]) {
      const offset = (y * 180 + x) * 3;
      assert.equal(wrappedFrame.stdout[offset] > 150 && wrappedFrame.stdout[offset + 1] > 150 && wrappedFrame.stdout[offset + 2] > 150, false,
        '长姓名及 Unicode 水印应换行并保留画面边距。');
    }
  }
  assert.throws(() => media.save(actor, {
    name: 'long.mp4', type: 'video/mp4', bytes: video('mp4', 16, 'mpeg4'), duration: 1,
  }), { status: 400 });
});
