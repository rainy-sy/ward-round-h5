'use strict';

const required = ['WARD_ROUND_DINGTALK_APP_KEY', 'WARD_ROUND_DINGTALK_APP_SECRET', 'WARD_ROUND_DINGTALK_AGENT_ID'];
const api = 'https://oapi.dingtalk.com';
const conversation = '/topapi/message/corpconversation/';

function error(message, disposition) {
  return Object.assign(new Error(message), { disposition });
}

function userIds(value) {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string') return value.split(',').map(id => id.trim());
  return Array.isArray(value?.string) ? value.string.map(String) : [];
}

function createDingtalkDelivery({ env = process.env, publicOrigin = env.WARD_ROUND_PUBLIC_ORIGIN, fetchImpl = fetch, clock = () => new Date(), timeoutMs = 5000 } = {}) {
  const [appkey, appsecret, agentValue] = required.map(name => (env[name] || '').trim());
  const agentId = Number(agentValue);
  const configured = Boolean(appkey && appsecret && /^[1-9]\d*$/.test(agentValue) && Number.isSafeInteger(agentId));
  let token, expiresAt, tokenRequest;

  function status() {
    return {
      configured, required: [...required],
      detail: configured ? '工作通知参数已配置。发送结果以钉钉回执为准。' : '工作通知参数未配置，将保留站内提醒队列。'
    };
  }

  async function request(endpoint, options, ambiguous = false) {
    try {
      const response = await fetchImpl(api + endpoint, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      const body = await response.text();
      const parsed = JSON.parse(body, (key, value, context) => key === 'task_id' && typeof value === 'number' && !Number.isSafeInteger(value)
        ? context?.source : value);
      const code = String(parsed?.errcode ?? '');
      if (/^\d+$/.test(code) && code !== '0') {
        if (['40001', '40014', '42001', '88'].includes(code)) token = undefined;
        throw error('钉钉接口退回请求，错误码 ' + code + '。', 'retry');
      }
      if (!response.ok || code !== '0') throw new Error('响应无效');
      return parsed;
    } catch (cause) {
      if (cause.disposition) throw cause;
      throw error(ambiguous ? '工作通知已发起，未收到可确认的回执。' : '无法获取钉钉回执，请检查网络和应用权限。',
        ambiguous ? 'uncertain' : 'retry');
    }
  }

  async function accessToken() {
    if (token && Number(clock()) < expiresAt) return token;
    tokenRequest ||= (async () => {
      const result = await request('/gettoken?' + new URLSearchParams({ appkey, appsecret }));
      if (typeof result.access_token !== 'string' || !result.access_token) throw error('钉钉未返回应用令牌。', 'retry');
      token = result.access_token;
      const ttl = Math.min(7200, Math.max(1, Number(result.expires_in) || 7200));
      expiresAt = Number(clock()) + Math.max(1000, (ttl - 60) * 1000);
      return token;
    })().finally(() => { tokenRequest = undefined; });
    return tokenRequest;
  }

  async function invoke(action, fields, ambiguous) {
    if (!configured) throw error('尚未配置钉钉工作通知。', 'retry');
    const access_token = await accessToken();
    return request(conversation + action + '?' + new URLSearchParams({ access_token }), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_id: agentId, ...fields })
    }, ambiguous);
  }

  async function send({ recipient, message, wardTaskId }) {
    if (typeof recipient !== 'string' || !/^[^,\s]{1,128}$/.test(recipient)) throw error('未绑定有效的钉钉员工 ID。', 'failed');
    if (typeof message !== 'string' || !message.trim() || Buffer.byteLength(message) > 2048) throw error('工作通知内容不符合长度限制。', 'failed');
    if (wardTaskId && publicOrigin) {
      const link = new URL('/', publicOrigin);
      link.hash = 'task?' + new URLSearchParams({ id: wardTaskId });
      message += '\n查看本次任务 ' + link.href;
    }
    const response = await invoke('asyncsend_v2', {
      userid_list: recipient, to_all_user: false, msg: { msgtype: 'text', text: { content: message } }
    }, true);
    if (!/^[1-9]\d{0,19}$/.test(String(response.task_id))) throw error('钉钉接受了请求，但未返回可查询的任务编号。', 'uncertain');
    return String(response.task_id);
  }

  async function result({ taskId, recipient }) {
    const task_id = Number.isSafeInteger(Number(taskId)) ? Number(taskId) : taskId;
    const progress = await invoke('getsendprogress', { task_id });
    if (Number(progress.progress?.status) !== 2) return { status: 'processing' };
    const { send_result: result } = await invoke('getsendresult', { task_id });
    if (!result || typeof result !== 'object') throw error('钉钉尚未返回工作通知的发送结果。', 'retry');
    if (userIds(result.invalid_user_id_list).includes(recipient)) return { status: 'failed', reason: '钉钉员工 ID 无效或无权接收。' };
    if (userIds(result.forbidden_user_id_list).includes(recipient)) return { status: 'failed', reason: '钉钉限制了这条工作通知的发送。' };
    if (userIds(result.failed_user_id_list).includes(recipient)) return { status: 'retry', reason: '钉钉回执确认发送失败。' };
    if ([...userIds(result.read_user_id_list), ...userIds(result.unread_user_id_list)].includes(recipient)) return { status: 'sent' };
    return { status: 'processing' };
  }

  return { configured, status, send, result };
}

module.exports = { createDingtalkDelivery };
