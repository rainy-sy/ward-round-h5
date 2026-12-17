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

  const identityConfig = appkey && appsecret && env.WARD_ROUND_DINGTALK_CORP_ID
    ? {clientId:appkey,corpId:env.WARD_ROUND_DINGTALK_CORP_ID} : null;
  async function employee(code){
    if(!identityConfig || typeof code!=='string' || !code || code.length>2048)throw error('钉钉免登未配置或授权码无效。','failed');
    const access_token=await accessToken();
    const res=await request('/topapi/v2/user/getuserinfo?'+new URLSearchParams({access_token}),
      {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});
    if(!res.result?.userid)throw error('无法获取钉钉身份。','failed');
    return res.result.userid;
  }
  async function sendFile(recipient,bytes,filename) {
    if(!configured || typeof recipient!=='string' || !/^[^,\s]{1,128}$/.test(recipient))
      throw error('请先配置钉钉并绑定当前员工。','failed');
    const form=new FormData();
    form.append('media',new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),filename);
    const access_token=await accessToken();
    const upload=await request('/media/upload?'+new URLSearchParams({type:'file',access_token}),{method:'POST',body:form});
    if(!upload.media_id)throw error('文件上传未成功。','failed');
    const res=await invoke('asyncsend_v2',{userid_list:recipient,to_all_user:false,msg:{msgtype:'file',file:{media_id:upload.media_id}}},true);
    if(!res.task_id)throw error('钉钉未返回任务号。','uncertain');
    return {taskId:String(res.task_id)};
  }
  return { configured, status, send, result, sendFile, identityConfig, employee };
}

module.exports = { createDingtalkDelivery };
