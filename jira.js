// Fetches an issue from Jira Cloud by URL and returns its title and description as text.
// Only uses Node's native fetch (no dependencies).

const KEY_PATTERN = /^[A-Z][A-Z0-9_]*-\d+$/i;

// Accepts https://<company>.atlassian.net/browse/PROJ-123
// or board links with ?selectedIssue=PROJ-123
export function parseIssueUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  // The token goes along with the request, so we only accept the Jira Cloud domain
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.atlassian.net')) {
    throw new Error('The URL must be https and end in .atlassian.net (Jira Cloud)');
  }

  const fromPath = url.pathname.match(/\/browse\/([^/]+)/)?.[1];
  const key = (fromPath ?? url.searchParams.get('selectedIssue') ?? '').toUpperCase();
  if (!KEY_PATTERN.test(key)) {
    throw new Error('Could not find the issue key in the URL (expected .../browse/PROJ-123)');
  }

  return { origin: url.origin, key };
}

// ---------- description: Jira Cloud returns it as ADF (a JSON tree) ----------

function children(node) {
  return (node.content ?? []).map(adfToText).join('');
}

export function adfToText(node) {
  if (!node) return '';

  switch (node.type) {
    case 'text':
      return node.text ?? '';
    case 'hardBreak':
      return '\n';
    case 'paragraph':
    case 'heading':
      return `${children(node)}\n\n`;
    case 'bulletList':
      return `${(node.content ?? []).map((item) => `- ${adfToText(item).trim()}`).join('\n')}\n\n`;
    case 'orderedList':
      return `${(node.content ?? []).map((item, i) => `${i + 1}. ${adfToText(item).trim()}`).join('\n')}\n\n`;
    case 'codeBlock':
      return `\`\`\`\n${children(node)}\n\`\`\`\n\n`;
    case 'blockquote':
      return `${children(node).trim().replace(/^/gm, '> ')}\n\n`;
    case 'rule':
      return '---\n\n';
    case 'tableRow':
      return `${(node.content ?? []).map((cell) => adfToText(cell).trim().replace(/\s*\n\s*/g, ' ')).join(' | ')}\n`;
    case 'mention':
    case 'emoji':
      return node.attrs?.text ?? node.attrs?.shortName ?? '';
    case 'inlineCard':
      return node.attrs?.url ?? '';
    case 'mediaSingle':
    case 'mediaGroup':
      return '[attachment]\n\n';
    default:
      return children(node);
  }
}

// ---------- API request ----------

// Name and e-mail of the account that owns the token (only for error messages)
async function whoAmI(origin, auth) {
  try {
    const response = await fetch(`${origin}/rest/api/3/myself`, {
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return `unknown (Jira answered ${response.status} when asked for the account)`;
    const me = await response.json();
    return `"${me.displayName}" <${me.emailAddress ?? 'e-mail hidden'}>`;
  } catch {
    return 'unknown';
  }
}

export async function fetchIssue(rawUrl) {
  const { origin, key } = parseIssueUrl(rawUrl);
  const { JIRA_EMAIL, JIRA_TOKEN } = process.env;

  if (!JIRA_EMAIL || !JIRA_TOKEN) {
    throw new Error('Set JIRA_EMAIL and JIRA_TOKEN in the .env file to use --jira');
  }

  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_TOKEN}`).toString('base64');
  const apiUrl = `${origin}/rest/api/3/issue/${key}?fields=summary,description,issuetype`;

  let response;
  try {
    response = await fetch(apiUrl, {
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
      redirect: 'error', // never sends the credentials to another address
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new Error(`Could not reach Jira: ${error.message}`);
  }

  if (response.status === 401) throw new Error('Jira rejected the login: check JIRA_EMAIL and JIRA_TOKEN');
  if (response.status === 403 || response.status === 404) {
    // Jira also answers 404 when the API account cannot see the issue.
    // Showing which account the token authenticates as helps find the cause.
    const who = await whoAmI(origin, auth);
    const reason = response.status === 403 ? 'No permission to view' : 'Could not find';
    throw new Error(`${reason} ${key}. The token is authenticated as ${who}. Check that it is the account that can see this issue`);
  }
  if (!response.ok) throw new Error(`Jira answered with error ${response.status}`);

  const { fields } = await response.json();
  return {
    key,
    title: fields.summary,
    type: fields.issuetype?.name ?? 'Task',
    description: adfToText(fields.description).trim() || '(no description)',
  };
}
