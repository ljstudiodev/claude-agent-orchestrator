// The small pieces every route shares: the answer headers, JSON in and out, and the error type
// that turns into an HTTP status.
export const HOST = '127.0.0.1'; // only this computer can reach the dashboard

const MAX_BODY_BYTES = 256 * 1024;
// For the routes that take attachments: 15 MB of files, in base64
export const MAX_UPLOAD_BYTES = 22 * 1024 * 1024;
const MAX_TEXT_CHARS = 20000; // longest task or message accepted

export const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
};

// A problem with the request itself, answered with this status and message.
// extra: more fields for the answer: a "code" (and "params") the page says in the person's
// language, the "details" git printed.
export class RequestError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function sendJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(body));
}

export function sendError(res, status, message, extra = {}) {
  sendJson(res, status, { error: message, ...extra });
}

export async function readJson(req, maxBytes = MAX_BODY_BYTES) {
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) {
    throw new RequestError(415, 'Send JSON (Content-Type: application/json)');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new RequestError(413, 'The request is too large');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return body;
  } catch {
    throw new RequestError(400, 'The body is not valid JSON');
  }
}

export function textField(body, field) {
  const value = body[field];
  if (typeof value !== 'string' || !value.trim()) throw new RequestError(400, `"${field}" is required`, { code: 'fieldRequired', params: { field } });
  if (value.length > MAX_TEXT_CHARS) throw new RequestError(400, `"${field}" is too long`, { code: 'fieldTooLong', params: { field } });
  return value.trim();
}
