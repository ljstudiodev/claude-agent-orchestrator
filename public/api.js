export async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw Object.assign(new Error(`${response.status}`), { status: response.status, setup: data.setup === true });
  }
  return response.json();
}

export async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error || `${response.status}`), { code: data.code, params: data.params, details: data.details });
  }
  return data;
}

export const agentUrl = (name, action) => `/api/agents/${encodeURIComponent(name)}/${action}`;
