'use strict';

const { randomBytes } = require('node:crypto');

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function url(value, label) {
  const raw = text(value);
  if (!raw) return '';
  let parsed;
  try { parsed = new URL(raw); } catch { fail(400, label + ' 不是有效的地址。'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) fail(400, label + ' 只支持 HTTP 或 HTTPS。');
  return raw;
}

function ruleDraft(topic, transcript) {
  const points = text(transcript).split(/[。！？；\r\n]+/).map(p => p.trim()).filter(Boolean);
  return '教学主题\n' + text(topic) + '\n\n讨论记录\n' + points.map(p => '• ' + p).join('\n');
}

function validDingtalkRedirect(value) {
  try {
    const redirect = new URL(value);
    return redirect.protocol === 'https:' && !redirect.username && !redirect.password && !redirect.hash;
  } catch { return false; }
}

function createIntegrations({
  env = process.env,
  fetchImpl = (...args) => fetch(...args),
  timeoutMs = 20000,
  clock = () => new Date(),
  transcribeWithTindamate
} = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) {
    throw new Error('外部服务超时配置无效。');
  }
  if (transcribeWithTindamate !== undefined && typeof transcribeWithTindamate !== 'function') {
    throw new Error('听搭转写接口须为函数。');
  }

  const config = {
    dingtalk: {
      appKey: text(env.WARD_ROUND_DINGTALK_APP_KEY),
      appSecret: text(env.WARD_ROUND_DINGTALK_APP_SECRET),
      corpId: text(env.WARD_ROUND_DINGTALK_CORP_ID),
      redirectUri: text(env.WARD_ROUND_DINGTALK_REDIRECT_URI)
    },
    transcribe: {
      url: url(env.WARD_ROUND_AI_TRANSCRIBE_URL, 'AI 转写地址'),
      key: text(env.WARD_ROUND_AI_TRANSCRIBE_KEY)
    },
    summarize: {
      url: url(env.WARD_ROUND_AI_SUMMARY_URL, 'AI 总结地址'),
      key: text(env.WARD_ROUND_AI_SUMMARY_KEY),
      model: text(env.WARD_ROUND_AI_SUMMARY_MODEL) || 'ward-round-summary'
    },
    notify: {
      webhook: url(env.WARD_ROUND_DINGTALK_WEBHOOK, '钉钉通知地址')
    }
  };

  const ready = {
    dingtalk: Boolean(config.dingtalk.appKey && config.dingtalk.appSecret && config.dingtalk.corpId
      && validDingtalkRedirect(config.dingtalk.redirectUri)),
    transcribe: Boolean(transcribeWithTindamate || config.transcribe.url),
    summarize: Boolean(config.summarize.url),
    notify: Boolean(config.notify.webhook)
  };

  function status() {
    return {
      dingtalk: {
        configured: ready.dingtalk,
        mode: ready.dingtalk ? 'dingtalk' : 'local-password',
        detail: ready.dingtalk ? '扫码登录参数已填写。请使用企业测试账号验证回调地址和身份绑定。'
          : '使用账号密码登录。配置钉钉应用参数和 HTTPS 回调地址后可进行扫码联调。',
        required: ['WARD_ROUND_DINGTALK_APP_KEY', 'WARD_ROUND_DINGTALK_APP_SECRET',
          'WARD_ROUND_DINGTALK_CORP_ID', 'WARD_ROUND_DINGTALK_REDIRECT_URI']
      },
      transcribe: {
        configured: ready.transcribe,
        mode: ready.transcribe ? 'ai' : 'manual',
        detail: transcribeWithTindamate ? '已配置听搭转写。'
          : ready.transcribe ? '已配置兼容转写服务。' : '已预留听搭转写接口，当前可手工填写原文。',
        required: ['WARD_ROUND_AI_TRANSCRIBE_URL', 'WARD_ROUND_AI_TRANSCRIBE_KEY']
      },
      summarize: {
        configured: ready.summarize,
        mode: ready.summarize ? 'ai' : 'rule',
        detail: ready.summarize ? 'AI 总结已配置，可按院方模板生成纪要。' : '未配置模型服务，使用本地规则整理草稿。',
        required: ['WARD_ROUND_AI_SUMMARY_URL', 'WARD_ROUND_AI_SUMMARY_KEY', 'WARD_ROUND_AI_SUMMARY_MODEL']
      },
      notify: {
        configured: ready.notify,
        mode: ready.notify ? 'dingtalk' : 'queue-only',
        detail: ready.notify ? '群机器人已配置，可发送群内提醒和测试消息。' : '未配置群机器人，群内提醒不会发送。',
        required: ['WARD_ROUND_DINGTALK_WEBHOOK']
      }
    };
  }

  async function request(urlValue, options) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(urlValue, { ...options, signal: controller.signal });
      const body = await response.text().catch(() => '');
      let parsed;
      try { parsed = body ? JSON.parse(body) : {}; } catch { parsed = { raw: body.slice(0, 500) }; }
      if (!response.ok) {
        fail(502, '外部服务返回错误（' + response.status + '）：'
          + (parsed?.errmsg || parsed?.message || parsed?.error?.message || '未知错误'));
      }
      return parsed;
    } catch (error) {
      if (error?.status) throw error;
      if (error?.name === 'AbortError') fail(504, '外部服务响应超时，请稍后重试。');
      fail(502, '无法连接外部服务，请检查配置后重试。');
    } finally {
      clearTimeout(timer);
    }
  }

  function authUrl() {
    if (!ready.dingtalk) fail(409, '钉钉免登尚未配置，请使用账号密码登录。');
    const state = randomBytes(16).toString('hex');
    const query = new URLSearchParams({
      appid: config.dingtalk.appKey,
      response_type: 'code',
      scope: 'snsapi_login',
      state,
      redirect_uri: config.dingtalk.redirectUri
    });
    return {
      state,
      url: 'https://oapi.dingtalk.com/connect/qrconnect?' + query.toString()
    };
  }

  async function dingtalkIdentity(code) {
    if (!ready.dingtalk) fail(409, '钉钉免登尚未配置。');
    if (typeof code !== 'string' || !code || code.length > 512) fail(400, '钉钉登录凭证无效。');
    const tokenResult = await request('https://oapi.dingtalk.com/gettoken?appkey='
      + encodeURIComponent(config.dingtalk.appKey) + '&appsecret='
      + encodeURIComponent(config.dingtalk.appSecret));
    if (tokenResult.errcode) fail(502, '钉钉应用凭证校验失败：' + (tokenResult.errmsg || tokenResult.errcode));
    if (!tokenResult.access_token) fail(502, '钉钉未返回访问凭证。');
    const userInfo = await request('https://oapi.dingtalk.com/user/getuserinfo?access_token='
      + encodeURIComponent(tokenResult.access_token) + '&code=' + encodeURIComponent(code));
    if (userInfo.errcode) fail(502, '钉钉身份读取失败：' + (userInfo.errmsg || userInfo.errcode));
    const openId = text(userInfo.openid) || text(userInfo.userid);
    if (!openId) fail(502, '钉钉未返回用户标识。');
    return { openId, unionId: text(userInfo.unionid) || '' };
  }

  async function transcribe(audio, mimeType) {
    if (!ready.transcribe) fail(409, '听搭转写待接入，请手工填写原文。');
    if (!audio || typeof audio.arrayBuffer !== 'function') fail(400, '缺少待转写的音频。');
    const result = transcribeWithTindamate
      ? await transcribeTindamate(audio, mimeType)
      : await transcribeCompatible(audio, mimeType);
    const transcript = text(typeof result === 'string' ? result : result?.transcript);
    const summary = text(result?.summary);
    if (!transcript) fail(502, '转写服务未返回文字内容。');
    return { transcript, source: 'ai', ...(summary ? { summary } : {}) };
  }

  async function transcribeTindamate(audio, mimeType) {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      return await transcribeWithTindamate({ audio, mimeType, signal });
    } catch (error) {
      if (signal.aborted || ['AbortError', 'TimeoutError'].includes(error?.name)) {
        fail(504, '听搭转写超时，请稍后重试。');
      }
      fail(502, '听搭转写失败，请稍后重试。');
    }
  }

  async function transcribeCompatible(audio, mimeType) {
    const form = new FormData();
    const extension = mimeType === 'audio/mp4' ? 'm4a' : 'webm';
    form.append('file', new Blob([await audio.arrayBuffer()], { type: mimeType || 'audio/webm' }),
      'recording.' + extension);
    form.append('model', 'whisper-1');
    const result = await request(config.transcribe.url, {
      method: 'POST',
      headers: config.transcribe.key ? { Authorization: 'Bearer ' + config.transcribe.key } : {},
      body: form
    });
    return result?.text;
  }

  async function summarize(topic, transcript, type) {
    const subject = text(topic);
    const raw = text(transcript);
    if (!subject && !raw) fail(400, '请先填写主题或原文。');
    const store = require('../web/store');
    const framework = store.types.includes(type) ? store.summaryFramework(type) : null;
    if (!ready.summarize) return { text: framework ? store.outlineDraft(type,subject,raw) : ruleDraft(subject,raw), source:'rule' };
    const system = framework ? '根据原文生成'+framework.title+'。依次使用这些小标题：'+framework.parts.join('、')+'。每项单独一行，使用“小标题：正文”的格式，不加总标题或编号。只使用原文中的信息，未提及写“未提及”，不得推测或自行给出诊疗建议。' : '你是医院教学查房纪要助手。根据讨论原文整理成结构化纪要，包含教学主题、讨论要点和后续安排。只输出纪要正文，不要解释。';
    const result = await request(config.summarize.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + config.summarize.key
      },
      body: JSON.stringify({
        model: config.summarize.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: '教学主题：' + subject + '\n讨论原文：\n' + raw }
        ],
        temperature: 0.2
      })
    });
    const content = result?.choices?.[0]?.message?.content;
    const summary = Array.isArray(content)
      ? content.map(part => text(part?.text)).filter(Boolean).join('\n')
      : text(content);
    if (!summary) fail(502, '总结服务未返回纪要内容。');
    return { text: summary.slice(0, 10000), source: 'ai' };
  }

  async function notify(message) {
    if (!ready.notify) return { sent: false, source: 'queue-only', reason: '尚未配置钉钉工作通知' };
    const content = text(message);
    if (!content || content.length > 4000) fail(400, '通知内容须为 1–4000 字。');
    const result = await request(config.notify.webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msgtype: 'text', text: { content: '【教学查房提醒】' + content } })
    });
    if (result.errcode) fail(502, '钉钉通知发送失败：' + (result.errmsg || result.errcode));
    return { sent: true, source: 'dingtalk', at: new Date(clock()).toISOString() };
  }

  return { status, authUrl, dingtalkIdentity, transcribe, summarize, notify, ruleDraft };
}

const maxTranscriptionBytes = 25 * 1024 * 1024;

module.exports = { createIntegrations, ruleDraft, maxTranscriptionBytes };
