const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const RoundStore = require('../web/store');

test('结束录音会立即生成结构化总结；新录音不会沿用旧总结', async () => {
  class Element {
    constructor(tag) {
      this.tag = tag; this.children = []; this.hidden = false;
      this.classList = { add(){}, toggle(){} };
    }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute() {}
    remove() {}
  }
  class FakeRecorder {
    constructor(stream) { this.stream = stream; this.mimeType = 'audio/webm'; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable({ data: new Blob(['test recording']) });
      this.onstop();
    }
  }
  const context = {
    RoundStore, Blob, URL, AbortController, MediaRecorder: FakeRecorder,
    document: { createElement: tag => new Element(tag) },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
    queueMicrotask, setInterval:()=>1, clearInterval(){},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../web/media.js'),'utf8'),context);
  const host = new Element('main');
  const calls = [];
  const editor = context.RoundMedia.create(host, {
    type:'teaching', transcriptionConfigured:true,
    previewRecording(blob, signal) {
      const pending = Promise.withResolvers();
      calls.push({ blob, signal, ...pending });
      return pending.promise;
    }
  });
  const visit = element => [element,...element.children.flatMap(visit)];
  const button = label => visit(host).find(el => el.tag==='button' && el.textContent===label);
  const headings = RoundStore.summaryFramework('teaching').parts;
  const answer = phrase => headings.map(heading => heading+'：'+phrase).join('\n');
  await button('开始录音').onclick();
  button('结束录音').onclick();
  assert.equal(calls.length,1);
  assert.equal(calls[0].blob.type,'audio/webm');
  assert.equal(editor.pendingFiles().length,1);
  assert.equal(editor.recordingMemo(),undefined);
  calls[0].resolve({ transcript:'第一次原文',summary:answer('第一次内容') });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(editor.recordingMemo().transcript,'第一次原文');
  assert.equal(visit(host).filter(el => el.tag==='dt').length,5);
  await button('重新录音').onclick();
  button('结束录音').onclick();
  assert.equal(editor.pendingFiles().length,1);
  assert.equal(editor.recordingMemo(),undefined);
  button('稍后生成').onclick();
  assert.equal(calls[1].signal.aborted,true);
  calls[1].resolve({ transcript:'过期原文',summary:answer('过期总结') });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(editor.recordingMemo(),undefined);
  assert.ok(visit(host).some(el => el.tag==='audio'));
  button('重试生成').onclick();
  calls[2].reject(new Error('模拟服务故障'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(editor.pendingFiles().length,1);
  assert.ok(visit(host).some(el => el.textContent?.includes('模拟服务故障')));
  editor.destroy();

  const resumedHost = new Element('main');
  let saved = { attachmentId:'previous-recording', transcript:'原来已经转写', text:answer('原来已经生成'), status:'draft' };
  const resumed = context.RoundMedia.create(resumedHost,{ type:'teaching',savedRecordingMemo:()=>saved });
  const preview = visit(resumedHost).find(el=>el.className==='report-ai-preview');
  assert.equal(preview.hidden,false);
  assert.ok(visit(preview).some(el=>el.textContent==='原来已经转写'));
  assert.equal(visit(preview).filter(el=>el.tag==='dt').length,5);
  saved=null;resumed.refreshDraftMemo();
  assert.equal(preview.hidden,true);
  resumed.destroy();

  for (const type of ['teaching', 'bedside', 'other', 'non-teaching']) {
    const sandbox = new Element('main');
    const editor = context.RoundMedia.create(sandbox, { type });
    const byLabel = label => visit(sandbox).find(el => el.tag==='button' && el.textContent===label);
    await byLabel('开始录音').onclick();
    byLabel('结束录音').onclick();
    assert.equal(visit(sandbox).find(el => el.className==='report-ai-preview').hidden,true);
    assert.equal(editor.recordingMemo(),undefined);
    assert.equal(editor.pendingFiles().length,1);
    editor.destroy();
  }
});
