'use strict';

const { randomUUID } = require('node:crypto');
const { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const megabyte = 1024 * 1024;
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

// 未显式配置环境变量时，自动探测常见安装位置，避免部署机/测试机因 PATH 未包含工具而 503。
function detectTool(name, candidates) {
  return candidates.find(candidate => existsSync(candidate)) || name;
}
const ffmpegCandidates = [
  'C:/ffmpeg/bin/ffmpeg.exe', 'C:/Program Files/ffmpeg/bin/ffmpeg.exe',
  '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'
];
const ffprobeCandidates = [
  'C:/ffmpeg/bin/ffprobe.exe', 'C:/Program Files/ffmpeg/bin/ffprobe.exe',
  '/usr/bin/ffprobe', '/usr/local/bin/ffprobe'
];
const aliases = {
  'image/jpg': 'image/jpeg',
  'image/x-png': 'image/png',
  'image/x-ms-bmp': 'image/bmp',
  'audio/mp3': 'audio/mpeg',
  'audio/x-m4a': 'audio/mp4',
  'audio/x-flac': 'audio/flac',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/x-aac': 'audio/aac',
  'audio/x-aiff': 'audio/aiff',
  'video/x-m4v': 'video/mp4',
};

function marker(bytes, text, offset = 0) {
  return bytes.toString('latin1', offset, offset + text.length) === text;
}

function isoMedia(bytes) {
  return bytes.length >= 12 && marker(bytes, 'ftyp', 4);
}

function stillImage(bytes, brands) {
  if (!isoMedia(bytes)) return false;
  if (brands.has(bytes.toString('ascii', 8, 12))) return true;
  const end = Math.min(bytes.length, bytes.readUInt32BE(0), 128);
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    if (brands.has(bytes.toString('ascii', offset, offset + 4))) return true;
  }
  return false;
}

function riff(bytes, tag) {
  return marker(bytes, 'RIFF') && marker(bytes, tag, 8);
}

function ebml(bytes) {
  return marker(bytes, '\x1a\x45\xdf\xa3');
}

const avifBrands = new Set(['avif', 'avis']);
const heicBrands = new Set(['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1']);
const signatures = {
  'image/jpeg': bytes => marker(bytes, '\xff\xd8\xff'),
  'image/png': bytes => marker(bytes, '\x89PNG\r\n\x1a\n'),
  'image/gif': bytes => marker(bytes, 'GIF87a') || marker(bytes, 'GIF89a'),
  'image/webp': bytes => riff(bytes, 'WEBP'),
  'image/bmp': bytes => marker(bytes, 'BM'),
  'image/tiff': bytes => marker(bytes, 'II\x2a\x00') || marker(bytes, 'MM\x00\x2a'),
  'image/avif': bytes => stillImage(bytes, avifBrands),
  'image/heic': bytes => stillImage(bytes, heicBrands),
  'image/heif': bytes => stillImage(bytes, heicBrands),
  'audio/mpeg': bytes => marker(bytes, 'ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0),
  'audio/mp4': isoMedia,
  'audio/webm': ebml,
  'audio/ogg': bytes => marker(bytes, 'OggS'),
  'audio/wav': bytes => riff(bytes, 'WAVE') || (marker(bytes, 'RF64') && marker(bytes, 'WAVE', 8)),
  'audio/flac': bytes => marker(bytes, 'fLaC'),
  'audio/aac': bytes => marker(bytes, 'ADIF') || (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0),
  'audio/aiff': bytes => marker(bytes, 'FORM') && (marker(bytes, 'AIFF', 8) || marker(bytes, 'AIFC', 8)),
  'audio/amr': bytes => marker(bytes, '#!AMR\n') || marker(bytes, '#!AMR-WB\n'),
  'video/mp4': isoMedia,
  'video/quicktime': bytes => isoMedia(bytes) ||
    (bytes.length >= 8 && ['moov', 'mdat', 'wide', 'free'].includes(bytes.toString('ascii', 4, 8))),
  'video/webm': ebml,
  'video/x-matroska': ebml,
  'video/ogg': bytes => marker(bytes, 'OggS'),
  'video/x-msvideo': bytes => riff(bytes, 'AVI '),
  'video/mpeg': bytes => marker(bytes, '\x00\x00\x01\xba') || marker(bytes, '\x00\x00\x01\xb3'),
};

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  error.statusCode = status;
  throw error;
}

function metadata(row) {
  const { id, name, type, size, duration } = row;
  return duration === null ? { id, name, type, size } : { id, name, type, size, duration };
}

function owner(actor, row) {
  return actor.id === row.owner_id && allowedDepartment(actor, row.owner_dept_id);
}

function recordAttachments(record) {
  return [
    ...(record.attachments || []),
    ...(record.revisions || []).flatMap(revision => revision.previous?.attachments || []),
  ];
}

function linkedRecords(state, id) {
  return (state?.records || []).filter(record => recordAttachments(record).some(attachment => attachment.id === id));
}

function allowedDepartment(actor, deptId) {
  return actor.role === 'admin' || actor.deptId === deptId || actor.deptIds?.includes(deptId);
}

function attachmentTable(name) {
  return `
    CREATE TABLE ${name} (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      owner_dept_id TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      size INTEGER NOT NULL CHECK(size > 0),
      duration REAL,
      file_name TEXT NOT NULL UNIQUE
    )
  `;
}

function createMedia(db, options = {}) {
  const dbFile = db.dialect !== 'mysql' && db.prepare('PRAGMA database_list').all().find(item => item.name === 'main')?.file;
  const ephemeral = !options.directory && !dbFile;
  const configuredDirectory = options.directory
    || (dbFile ? path.join(path.dirname(dbFile), 'attachments') : mkdtempSync(path.join(tmpdir(), 'ward-round-media-')));
  mkdirSync(configuredDirectory, { recursive: true });
  const directory = realpathSync(configuredDirectory);
  const probe = options.ffprobePath ?? process.env.WARD_ROUND_FFPROBE ?? detectTool('ffprobe', ffprobeCandidates);
  const encoder = options.ffmpegPath ?? process.env.WARD_ROUND_FFMPEG ?? detectTool('ffmpeg', ffmpegCandidates);
  const font = options.watermarkFont ?? process.env.WARD_ROUND_WATERMARK_FONT
    ?? 'C:/Windows/Fonts/msyh.ttc';

  function filePath(fileName) {
    if (!/^[a-f0-9-]{36}\.media$/i.test(fileName)) fail(500, '附件存储路径无效。');
    return path.join(directory, fileName);
  }

  function writeAtomic(bytes) {
    const fileName = randomUUID() + '.media';
    const destination = filePath(fileName);
    const temporary = destination + '.tmp';
    let descriptor;
    try {
      descriptor = openSync(temporary, 'wx');
      writeFileSync(descriptor, bytes);
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      renameSync(temporary, destination);
      return fileName;
    } catch (error) {
      if (descriptor !== undefined) closeSync(descriptor);
      rmSync(temporary, { force: true });
      throw error;
    }
  }

  const columns = db.columns ? db.columns('attachments') : db.prepare('PRAGMA table_info(attachments)').all();
  const migratedFiles = [];
  if (db.dialect !== 'mysql' && (!columns.length || columns.some(column => column.name === 'bytes'))) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(attachmentTable('attachments_disk'));
      if (columns.length) {
        const migrate = db.prepare(`
          INSERT INTO attachments_disk (id, owner_id, owner_dept_id, name, type, size, duration, file_name)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const row of db.prepare('SELECT * FROM attachments').iterate()) {
          const bytes = Buffer.from(row.bytes);
          if (bytes.length !== row.size) fail(500, '旧附件大小不一致，迁移已取消。');
          const fileName = writeAtomic(bytes);
          migratedFiles.push(fileName);
          migrate.run(row.id, row.owner_id, row.owner_dept_id, row.name, row.type, row.size, row.duration, fileName);
        }
        db.exec('DROP TABLE attachments');
      }
      db.exec('ALTER TABLE attachments_disk RENAME TO attachments');
      db.exec(`
        CREATE TABLE IF NOT EXISTS media_schema (version INTEGER NOT NULL);
        DELETE FROM media_schema;
        INSERT INTO media_schema (version) VALUES (2);
      `);
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      for (const fileName of migratedFiles) rmSync(filePath(fileName), { force: true });
      if (ephemeral) rmSync(directory, { recursive: true, force: true });
      throw error;
    }
  }

  const insert = db.prepare(`
    INSERT INTO attachments (id, owner_id, owner_dept_id, name, type, size, duration, file_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const find = db.prepare('SELECT * FROM attachments WHERE id = ?');
  const remove = db.prepare('DELETE FROM attachments WHERE id = ? AND owner_id = ?');

  function videoMetadata(fileName) {
    const result = spawnSync(probe, [
      '-v', 'error', '-show_streams', '-show_format',
      '-of', 'json', filePath(fileName),
    ], { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: megabyte });
    if (result.error?.code === 'ENOENT') fail(503, '服务端尚未配置 ffprobe，暂时无法验证视频，请联系管理员。');
    if (result.error || result.status !== 0) fail(422, '服务端无法读取该视频，请更换可播放的 MP4 或 WebM。');
    let details;
    try { details = JSON.parse(result.stdout); } catch { fail(422, '服务端无法读取视频时长。'); }
    if (!details.streams?.some(stream => stream.codec_type === 'video')) fail(422, '文件未包含可用视频画面。');
    const values = [details.format?.duration, ...details.streams.filter(stream => stream.codec_type === 'video').map(stream => stream.duration)]
      .map(value => Number(value)).filter(value => Number.isFinite(value) && value > 0);
    if (!values.length) fail(422, '服务端无法读取视频时长。');
    const duration = Math.max(...values);
    if (duration > 15) fail(400, '视频时长不得超过 15 秒。');
    const video = details.streams.find(stream => stream.codec_type === 'video');
    let width = Number(video.width);
    let height = Number(video.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      fail(422, '服务端无法读取视频画面尺寸。');
    }
    const rotation = Number(video.side_data_list?.find(item => item.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0);
    if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
    return { duration, width, height };
  }

  function imageMetadata(fileName) {
    const result = spawnSync(probe, [
      '-v', 'error', '-max_alloc', '200000000', '-show_streams', '-of', 'json', filePath(fileName),
    ], { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: megabyte });
    if (result.error?.code === 'ENOENT') fail(503, '服务端尚未配置 ffprobe，暂时无法验证图片，请联系管理员。');
    if (result.error || result.status !== 0) fail(422, '服务端无法解析图片，请使用可正常打开的 JPEG 或 PNG。');
    let details;
    try { details = JSON.parse(result.stdout); } catch { fail(422, '服务端无法读取图片尺寸。'); }
    const image = details.streams?.find(stream => stream.codec_type === 'video');
    let width = Number(image?.width);
    let height = Number(image?.height);
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 64 || height < 64) {
      fail(422, '图片无法读取或画面过小，请使用宽和高均不小于 64 像素的图片。');
    }
    if (width * height > 40_000_000) fail(413, '图片不得超过 4000 万像素，请缩小图片后重试。');
    const rotation = Number(image.side_data_list?.find(item => item.rotation !== undefined)?.rotation ?? image.tags?.rotate ?? 0);
    if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
    return { width, height };
  }

  function watermarkFilter(text, dimensions, textPath, textName) {
    if (!existsSync(font)) fail(503, '服务端缺少水印字体，请配置 WARD_ROUND_WATERMARK_FONT。');
    if (typeof text !== 'string' || !text.trim() || text.length > 1000) fail(400, '水印内容无效。');
    const safeFont = path.resolve(font).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "'\\''");
    const { width, height } = dimensions;
    const padding = Math.max(4, Math.floor(Math.min(width, height) / 30));
    const fields = text.trim().split(text.includes('\n') ? /\r?\n/ : /\s+·\s+/);
    const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
    let fontSize = Math.max(8, Math.floor(Math.min(width / 24, height / 28)));
    let lines;
    let lineSpacing;
    for (;;) {
      const availableWidth = (width - padding * 2) / fontSize;
      lines = fields.flatMap(field => {
        const characters = Array.from(segmenter.segment(field.trim()), item => item.segment);
        const wrapped = [];
        let current = '';
        let currentWidth = 0;
        for (const character of characters) {
          const characterWidth = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(character) ? 2.2 : 1.2;
          if (current && currentWidth + characterWidth > availableWidth) {
            wrapped.push(current);
            current = '';
            currentWidth = 0;
          }
          current += character;
          currentWidth += characterWidth;
        }
        if (current) wrapped.push(current);
        return wrapped;
      });
      lineSpacing = Math.max(2, Math.round(fontSize * 0.3));
      if (lines.length * (fontSize * 1.3 + lineSpacing) <= height - padding * 2) break;
      if (fontSize <= 6) fail(400, '画面过小或水印过长，请缩短姓名字段或使用较大画面。');
      fontSize--;
    }
    writeFileSync(textPath, lines.join('\n'), { encoding: 'utf8', flag: 'wx' });
    return `drawtext=fontfile='${safeFont}':textfile='${textName}':expansion=none:fontsize=${fontSize}:line_spacing=${lineSpacing}:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=3:x=${padding}:y=h-th-${padding}`;
  }

  function watermarkVideo(fileName, text, dimensions) {
    const textName = randomUUID() + '.txt';
    const outputName = randomUUID() + '.mp4';
    const textPath = path.join(directory, textName);
    const outputPath = path.join(directory, outputName);
    try {
      const filter = watermarkFilter(text, dimensions, textPath, textName);
      const result = spawnSync(encoder, [
        '-nostdin', '-v', 'error', '-i', filePath(fileName),
        '-map', '0:v:0', '-map', '0:a?', '-vf', filter,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
        // Leave one AAC frame of headroom for priming and MP4 duration rounding.
        '-af', 'atrim=duration=14.97', '-c:a', 'aac', '-ar', '48000', '-t', '15',
        '-movflags', '+faststart', '-y', outputPath,
      ], { cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 45000, maxBuffer: megabyte });
      if (result.error?.code === 'ENOENT') fail(503, '服务端尚未配置 ffmpeg，暂时无法添加视频水印。');
      if (result.error || result.status !== 0) fail(422, '视频水印处理失败，请更换可播放的视频或联系管理员。');
      const size = statSync(outputPath).size;
      if (!size || size > 50 * megabyte) fail(413, '水印视频超过 50 MB，请缩短视频或降低分辨率。');
      renameSync(outputPath, filePath(fileName));
      return size;
    } finally {
      rmSync(textPath, { force: true });
      rmSync(outputPath, { force: true });
    }
  }

  function watermarkImage(fileName, text, type) {
    const dimensions = imageMetadata(fileName);
    const jpeg = ['image/jpeg', 'image/heic', 'image/heif', 'image/avif'].includes(type);
    const extension = jpeg ? 'jpg' : 'png';
    const textName = randomUUID() + '.txt';
    const outputPath = path.join(directory, randomUUID() + '.' + extension);
    const textPath = path.join(directory, textName);
    try {
      const factor = Math.min(1, 1600 / Math.max(dimensions.width, dimensions.height));
      const scaled = {width: Math.round(dimensions.width * factor), height: Math.round(dimensions.height * factor)};
      const filter = (factor < 1 ? 'scale='+scaled.width+':'+scaled.height+',' : '') + watermarkFilter(text, scaled, textPath, textName);
      const format = jpeg ? ['-c:v', 'mjpeg', '-q:v', '3', '-pix_fmt', 'yuvj420p']
        : ['-c:v', 'png', '-pix_fmt', 'rgba'];
      const result = spawnSync(encoder, [
        '-nostdin', '-v', 'error', '-max_alloc', '200000000', '-i', filePath(fileName),
        '-map', '0:v:0', '-frames:v', '1', '-vf', filter, ...format, '-threads', '1', '-y', outputPath,
      ], { cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 45000, maxBuffer: megabyte });
      if (result.error?.code === 'ENOENT') fail(503, '服务端尚未配置 ffmpeg，暂时无法添加图片水印。');
      if (result.error || result.status !== 0) fail(422, '图片水印处理失败，请使用可正常打开的 JPEG 或 PNG。');
      const size = statSync(outputPath).size;
      if (!size || size > 10 * megabyte) fail(413, '水印图片超过 10 MB，请缩小图片后重试。');
      renameSync(outputPath, filePath(fileName));
      return { size, type: jpeg ? 'image/jpeg' : 'image/png', extension };
    } finally {
      rmSync(textPath, { force: true });
      rmSync(outputPath, { force: true });
    }
  }

  function save(actor, input) {
    if (!actor?.id || !actor.deptId) fail(401, '请先登录再上传附件。');
    if (!input || typeof input !== 'object') fail(400, '附件信息无效。');
    const deptId = input.deptId ?? actor.deptId;
    if (typeof deptId !== 'string' || !deptId.trim() || !allowedDepartment(actor, deptId)) {
      fail(403, '当前账号无权上传此科室附件。');
    }
    let name = typeof input?.name === 'string' ? input.name.trim().replace(/[\\/"\x00-\x1f\x7f]/g, '_') : '';
    if (!name || name === '.' || name === '..' || name.length > 255) fail(400, '附件文件名无效。');

    const contentType = typeof input.type === 'string' ? input.type.split(';')[0].trim().toLowerCase() : '';
    let type = Object.hasOwn(aliases, contentType) ? aliases[contentType] : contentType;
    if (!Object.hasOwn(signatures, type)) fail(415, '请选择受支持的图片、视频或音频格式。');
    const category = type.split('/')[0];
    let length = input.bytes instanceof Uint8Array ? input.bytes.byteLength : 0;
    if (!length) fail(400, '附件为空。');
    const limit = category === 'image' ? 10 : 50;
    if (length > limit * megabyte) fail(413, `单个附件不得超过 ${limit} MB。`);
    const bytes = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, length);
    if (!signatures[type](bytes)) fail(415, '附件内容与声明的媒体格式不匹配。');
    if (category === 'image' && input.watermark && type === 'image/png'
      && bytes.length >= 24 && marker(bytes, 'IHDR', 12)
      && bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 40_000_000) {
      fail(413, '图片不得超过 4000 万像素，请缩小图片后重试。');
    }

    const id = randomUUID();
    const fileName = writeAtomic(bytes);
    try {
      const details = category === 'video' ? videoMetadata(fileName) : null;
      let duration = details?.duration ?? null;
      if (category === 'video' && input.watermark) {
        if (typeof input.watermark !== 'string' || input.watermark.length > 1000) fail(400, '视频水印内容无效。');
        length = watermarkVideo(fileName, input.watermark, details);
        duration = videoMetadata(fileName).duration;
        type = 'video/mp4';
        name = name.replace(/\.[^.]+$/, '') + '.mp4';
      }
      if (category === 'image' && input.watermark) {
        const result = watermarkImage(fileName, input.watermark, type);
        length = result.size;
        type = result.type;
        name = name.replace(/\.[^.]+$/, '') + '.' + result.extension;
      }
      insert.run(id, actor.id, deptId, name, type, length, duration, fileName);
      return metadata({ id, name, type, size: length, duration });
    } catch (error) {
      rmSync(filePath(fileName), { force: true });
      throw error;
    }
  }

  function canonicalize(refs, actor, context = {}) {
    if (!actor?.id || !actor.deptId) fail(401, '请先登录再关联附件。');
    const attachments = refs ?? [];
    if (!Array.isArray(attachments)) fail(400, '附件列表格式不正确。');
    const record = context.record || (context.id && context.deptId ? context : null);
    if (record && !allowedDepartment(actor, record.deptId)) fail(403, '当前科室不能修改这条记录。');
    const existingIds = new Set(record ? recordAttachments(record).map(attachment => attachment.id) : []);
    const deptId = record?.deptId || context.deptId || actor.deptId;
    const seen = new Set();
    return attachments.map((ref) => {
      const id = typeof ref === 'string' ? ref : ref?.id;
      if (typeof id !== 'string' || !idPattern.test(id) || seen.has(id)) fail(400, '附件编号无效或重复。');
      seen.add(id);
      const row = find.get(id);
      if (!row || row.owner_dept_id !== deptId || (!existingIds.has(id) && !owner(actor, row))) {
        fail(404, '附件不存在或不属于当前上报范围，请重新添加。');
      }
      if (context.state?.drafts?.some(d=>d.id !== context.draftId && d.attachments.some(a=>a.id===id)))
        fail(409,'此材料已在其他草稿中使用。');
      const boundElsewhere = context.state && linkedRecords(context.state, id).some(item => item.id !== record?.id);
      if (boundElsewhere && !existingIds.has(id)) fail(409, '此附件已关联其他记录，请重新上传。');
      if (!existsSync(filePath(row.file_name))) fail(404, '附件文件缺失，请重新添加。');
      return metadata(row);
    });
  }

  function get(actor, id, state) {
    if (!actor?.id || typeof id !== 'string' || !idPattern.test(id)) return null;
    const row = find.get(id);
    if (!row) return null;
    const records = linkedRecords(state, id);
    const allowed = records.length
      ? records.some(record => allowedDepartment(actor, record.deptId))
      : owner(actor, row);
    if (!allowed || (records.length && (state.watermarks?.[id] || records.some(r =>
      recordAttachments(r).some(a => a.id === id && a.watermarkStatus))))) return null;
    const storedPath = filePath(row.file_name);
    try {
      const stats = lstatSync(storedPath);
      if (!stats.isFile() || stats.isSymbolicLink() || stats.size !== row.size) return null;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    return { ...metadata(row), path: storedPath };
  }

  function discard(actor, id, state) {
    if (!actor?.id || !actor.deptId || typeof id !== 'string' || !idPattern.test(id)) return false;
    if (linkedRecords(state, id).length || state.drafts?.some(d=>d.attachments.some(a=>a.id===id))) return false;
    const row = find.get(id);
    if (!row || !owner(actor, row)) return false;
    if (!remove.run(id, actor.id).changes) return false;
    try { unlinkSync(filePath(row.file_name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return true;
  }

  function source(id) {
    const row = find.get(id);
    return row && { ...metadata(row), path:filePath(row.file_name) };
  }

  // The public attachment keeps its ID. Retain the private original for backup only.
  function publish(id, item, bytes) {
    const row = find.get(id);
    if (!row || !bytes.length || bytes.length !== item.size) fail(409,'原附件已变更。');
    const file = writeAtomic(bytes);
    db.prepare("UPDATE attachments SET id=?, owner_id=? WHERE id=?").run(randomUUID(),'archive:'+id,id);
    insert.run(id,row.owner_id,row.owner_dept_id,item.name,item.type,item.size,item.duration ?? null,file);
    return metadata(find.get(id));
  }

  function cleanup() {
    if (ephemeral) rmSync(directory, { recursive: true, force: true });
  }

  return { save, canonicalize, get, discard, cleanup, source, publish };
}

function isPreviewAudio(type, bytes) {
  return typeof type === 'string' && type.startsWith('audio/') && Object.hasOwn(signatures,type) && signatures[type](bytes);
}

module.exports = { createMedia, isPreviewAudio };
