'use strict';

const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const { mkdtemp, readFile, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function pdfBrowser(env = process.env) {
  if (env.WARD_ROUND_PDF_BROWSER) return env.WARD_ROUND_PDF_BROWSER;
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'
  ];
  return candidates.find(candidate => existsSync(candidate));
}

async function renderPdf(html, browser = pdfBrowser()) {
  if (!browser) throw Object.assign(new Error('服务端缺少 PDF 打印浏览器，请配置 WARD_ROUND_PDF_BROWSER。'), { status: 503 });
  const root = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(root, 'ward-record-pdf-'));
  const input = path.join(directory, 'record.html');
  const output = path.join(directory, 'record.pdf');
  let child;
  try {
    await writeFile(input, html, { encoding: 'utf8', mode: 0o600 });
    child = spawn(browser, [
      '--headless=new', '--no-pdf-header-footer', '--disable-background-networking', '--disable-component-update',
      '--disable-sync', '--no-first-run', '--no-default-browser-check',
      '--user-data-dir=' + path.join(directory, 'profile'),
      '--print-to-pdf=' + output, pathToFileURL(input).href
    ], { windowsHide: true, stdio: 'ignore' });
    let spawnError;
    child.once('error', error => { spawnError = error; });

    // Chrome 158+ 的启动进程 fork 后立即退出，PDF 由子进程异步写出。
    // 因此不能把父进程退出当作完成信号，必须轮询等待输出文件真正落盘。
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (existsSync(output)) {
        try {
          const bytes = await readFile(output);
          if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') return bytes;
        } catch {}
      }
      await pause(100);
    }
    throw new Error('PDF generation timed out');
  } catch (cause) {
    const message = cause.code === 'ENOENT' && (cause.path === browser || !cause.path)
      ? '服务端找不到 PDF 打印浏览器，请检查 WARD_ROUND_PDF_BROWSER。'
      : '暂时无法生成 PDF，请稍后重试或使用导出打印版。';
    throw Object.assign(new Error(message), { status: 503 });
  } finally {
    if (child && child.exitCode === null) child.kill();
    // 浏览器子进程可能仍在收尾，给短暂缓冲再清理临时目录。
    await pause(200);
    if (path.dirname(directory) === root) {
      await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 })
        .catch(error => console.error('PDF 临时目录清理失败：' + error.code));
    }
  }
}

module.exports = { pdfBrowser, renderPdf };
