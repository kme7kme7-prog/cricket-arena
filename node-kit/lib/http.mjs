// 零依赖 HTTP 客户端。只做三件事：发 JSON、带超时、把失败原因说清楚。
//
// 用 Node 22 自带的 fetch，所以这个包不需要 node_modules。超时用
// AbortSignal.timeout，网络抖动时一定会在有界时间内失败，不会挂死。

export class HttpError extends Error {
  constructor(message, {status = 0, body = null} = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export async function postJson(url, payload, {token = '', timeoutMs = 15000} = {}) {
  return request(url, {
    method: 'POST',
    body: JSON.stringify(payload),
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(token ? {authorization: 'Bearer ' + token} : {}),
    },
    timeoutMs,
  });
}

export async function getJson(url, {token = '', timeoutMs = 15000} = {}) {
  return request(url, {
    method: 'GET',
    headers: token ? {authorization: 'Bearer ' + token} : {},
    timeoutMs,
  });
}

async function request(url, {method, body, headers, timeoutMs}) {
  let response;
  try {
    response = await fetch(url, {
      method,
      body,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      // 不带 cookie、不跟随到别的域：这是一条纯 JSON 通道。
      credentials: 'omit',
      redirect: 'error',
    });
  } catch (error) {
    const name = error && error.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new HttpError('请求超时（' + timeoutMs + ' ms）：' + url, {status: 0});
    }
    const code = (error && error.cause && error.cause.code) || (error && error.code) || '';
    throw new HttpError(
      '连不上协调器 ' + url + (code ? '（' + code + '）' : '') + '：' + String((error && error.message) || error),
      {status: 0}
    );
  }

  const text = await response.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const detail = (parsed && (parsed.error || parsed.message)) || text.slice(0, 200) || response.statusText;
    throw new HttpError('协调器返回 ' + response.status + '：' + detail, {status: response.status, body: parsed});
  }
  if (parsed === null) throw new HttpError('协调器返回的不是 JSON', {status: response.status});
  return parsed;
}

// 把 base 与路径拼起来，容忍结尾多余的斜杠。
export function joinUrl(base, pathname) {
  const trimmed = String(base || '').replace(/\/+$/, '');
  return trimmed + pathname;
}
