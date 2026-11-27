const assert = require('node:assert/strict');
const test = require('node:test');
const { createIntegrations, ruleDraft } = require('../backend/integrations');

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

test('未配置时四通道均降级且无需联网', async () => {
  const calls = [];
  const integrations = createIntegrations({
    env: {},
    fetchImpl: async (url) => { calls.push(url); throw new Error('不应发起请求'); }
  });
  const status = integrations.status();
  assert.equal(status.dingtalk.configured, false);
  assert.equal(status.transcribe.mode, 'manual');
  assert.match(status.transcribe.detail, /预留听搭/);
  await assert.rejects(integrations.transcribe(new Blob(['录音']), 'audio/wav'), { status: 409 });
  assert.equal(status.summarize.mode, 'rule');
  assert.equal(status.notify.mode, 'queue-only');
  const draft = await integrations.summarize('查房', '第一点。第二点。');
  assert.equal(draft.source, 'rule');
  assert.match(draft.text, /讨论记录/);
  const notice = await integrations.notify('测试提醒');
  assert.equal(notice.sent, false);
  assert.equal(notice.source, 'queue-only');
  assert.equal(calls.length, 0);
});

test('规则草稿与前端实现保持一致', () => {
  assert.equal(ruleDraft('主题', '甲。乙。'), '教学主题\n主题\n\n讨论记录\n• 甲\n• 乙');
});

test('AI 总结配置后按 OpenAI 兼容协议调用并取回内容', async () => {
  const seen = [];
  const integrations = createIntegrations({
    env: {
      WARD_ROUND_AI_SUMMARY_URL: 'https://ai.example.test/v1/chat/completions',
      WARD_ROUND_AI_SUMMARY_KEY: 'sk-test',
      WARD_ROUND_AI_SUMMARY_MODEL: 'summary-model'
    },
    fetchImpl: async (url, options) => {
      seen.push({ url, options });
      return jsonResponse({ choices: [{ message: { content: '结构化纪要正文' } }] });
    }
  });
  const result = await integrations.summarize('主题', '原文');
  assert.equal(result.source, 'ai');
  assert.equal(result.text, '结构化纪要正文');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].options.headers.Authorization, 'Bearer sk-test');
  const payload = JSON.parse(seen[0].options.body);
  assert.equal(payload.model, 'summary-model');
  assert.equal(payload.messages.length, 2);
});

test('AI 总结服务报错时返回可读错误而不抛原始异常', async () => {
  const integrations = createIntegrations({
    env: { WARD_ROUND_AI_SUMMARY_URL: 'https://ai.example.test/v1/chat' },
    fetchImpl: async () => jsonResponse({ message: '配额不足' }, 429)
  });
  await assert.rejects(() => integrations.summarize('主题', '原文'), /配额不足/);
});

test('钉钉免登生成授权地址并用 code 换取 openId', async () => {
  const seen = [];
  const integrations = createIntegrations({
    env: {
      WARD_ROUND_DINGTALK_APP_KEY: 'app-key',
      WARD_ROUND_DINGTALK_APP_SECRET: 'app-secret',
      WARD_ROUND_DINGTALK_CORP_ID: 'corp-id',
      WARD_ROUND_DINGTALK_REDIRECT_URI: 'https://ward.example.test/callback'
    },
    fetchImpl: async (url) => {
      seen.push(url);
      if (url.includes('gettoken')) return jsonResponse({ errcode: 0, access_token: 'token-1' });
      if (url.includes('getuserinfo')) return jsonResponse({ errcode: 0, openid: 'open-1' });
      return jsonResponse({});
    }
  });
  const auth = integrations.authUrl();
  const parsed = new URL(auth.url);
  assert.equal(parsed.hostname, 'oapi.dingtalk.com');
  assert.equal(parsed.searchParams.get('appid'), 'app-key');
  assert.equal(parsed.searchParams.get('state'), auth.state);
  const identity = await integrations.dingtalkIdentity('code-1');
  assert.equal(identity.openId, 'open-1');
  assert.equal(seen.length, 2);
});

test('钉钉凭证被拒绝时返回明确错误', async () => {
  const integrations = createIntegrations({
    env: { WARD_ROUND_DINGTALK_APP_KEY: 'k', WARD_ROUND_DINGTALK_APP_SECRET: 's', WARD_ROUND_DINGTALK_CORP_ID: 'c',
      WARD_ROUND_DINGTALK_REDIRECT_URI: 'https://ward.example.test/' },
    fetchImpl: async () => jsonResponse({ errcode: 40001, errmsg: '凭证无效' })
  });
  await assert.rejects(() => integrations.dingtalkIdentity('code'), /凭证无效/);
});

test('钉钉扫码需要可用的 HTTPS 回调地址', () => {
  const env = { WARD_ROUND_DINGTALK_APP_KEY: 'k', WARD_ROUND_DINGTALK_APP_SECRET: 's', WARD_ROUND_DINGTALK_CORP_ID: 'c' };
  for (const redirect of ['', 'http://ward.example.test/', 'https://ward.example.test/#home']) {
    const integrations = createIntegrations({ env: { ...env, WARD_ROUND_DINGTALK_REDIRECT_URI: redirect } });
    assert.equal(integrations.status().dingtalk.configured, false);
    assert.throws(() => integrations.authUrl(), { status: 409 });
  }
});

test('AI 转写按 multipart 上传音频并取回文字', async () => {
  let seen;
  const integrations = createIntegrations({
    env: { WARD_ROUND_AI_TRANSCRIBE_URL: 'https://ai.example.test/v1/audio/transcriptions' },
    fetchImpl: async (url, options) => {
      seen = { url, options };
      return jsonResponse({ text: '识别出的原文' });
    }
  });
  const audio = { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  const result = await integrations.transcribe(audio, 'audio/webm');
  assert.equal(result.transcript, '识别出的原文');
  assert.equal(result.source, 'ai');
  assert.equal(seen.options.method, 'POST');
  assert.ok(seen.options.body instanceof FormData);
});

test('预留的听搭接入按录音和格式返回转写文字，复用现有返回结构', async () => {
  const audio = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' });
  const integrations = createIntegrations({
    env: {},
    async transcribeWithTindamate({ audio: suppliedAudio, mimeType, signal }) {
      assert.equal(suppliedAudio, audio);
      assert.equal(mimeType, 'audio/wav');
      assert.ok(signal instanceof AbortSignal);
      return '  测试转写结果  ';
    }
  });
  assert.equal(integrations.status().transcribe.configured, true);
  assert.deepEqual(await integrations.transcribe(audio, audio.type), { transcript: '测试转写结果', source: 'ai' });
});

test('通知配置后按钉钉 webhook 协议发送', async () => {
  let payload;
  const integrations = createIntegrations({
    env: { WARD_ROUND_DINGTALK_WEBHOOK: 'https://oapi.dingtalk.com/robot/send?token=t' },
    fetchImpl: async (url, options) => {
      payload = JSON.parse(options.body);
      return jsonResponse({ errcode: 0 });
    }
  });
  const result = await integrations.notify('有一条新任务');
  assert.equal(result.sent, true);
  assert.equal(result.source, 'dingtalk');
  assert.equal(payload.msgtype, 'text');
  assert.match(payload.text.content, /教学查房提醒/);
});
