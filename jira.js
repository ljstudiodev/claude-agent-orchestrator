// Busca uma tarefa do Jira Cloud pela URL e devolve titulo e descricao em texto.
// So usa o fetch nativo do Node (sem dependencias).

const KEY_PATTERN = /^[A-Z][A-Z0-9_]*-\d+$/i;

// Aceita https://<empresa>.atlassian.net/browse/PROJ-123
// ou links de quadro com ?selectedIssue=PROJ-123
export function parseIssueUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`URL invalida: ${rawUrl}`);
  }

  // O token vai junto na requisicao, entao so aceitamos o dominio do Jira Cloud
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.atlassian.net')) {
    throw new Error('A URL precisa ser https e terminar em .atlassian.net (Jira Cloud)');
  }

  const fromPath = url.pathname.match(/\/browse\/([^/]+)/)?.[1];
  const key = (fromPath ?? url.searchParams.get('selectedIssue') ?? '').toUpperCase();
  if (!KEY_PATTERN.test(key)) {
    throw new Error('Nao achei a chave da tarefa na URL (esperado .../browse/PROJ-123)');
  }

  return { origin: url.origin, key };
}

// ---------- descricao: o Jira Cloud devolve em ADF (JSON em arvore) ----------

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
      return '[anexo]\n\n';
    default:
      return children(node);
  }
}

// ---------- busca na API ----------

// Nome e e-mail da conta dona do token (so para mensagens de erro)
async function whoAmI(origin, auth) {
  try {
    const response = await fetch(`${origin}/rest/api/3/myself`, {
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return `desconhecida (o Jira respondeu ${response.status} ao pedir a conta)`;
    const me = await response.json();
    return `"${me.displayName}" <${me.emailAddress ?? 'e-mail oculto'}>`;
  } catch {
    return 'desconhecida';
  }
}

export async function fetchIssue(rawUrl) {
  const { origin, key } = parseIssueUrl(rawUrl);
  const { JIRA_EMAIL, JIRA_TOKEN } = process.env;

  if (!JIRA_EMAIL || !JIRA_TOKEN) {
    throw new Error('Defina JIRA_EMAIL e JIRA_TOKEN no .env para usar --jira');
  }

  const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_TOKEN}`).toString('base64');
  const apiUrl = `${origin}/rest/api/3/issue/${key}?fields=summary,description,issuetype`;

  let response;
  try {
    response = await fetch(apiUrl, {
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
      redirect: 'error', // nunca manda as credenciais para outro endereco
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new Error(`Nao consegui falar com o Jira: ${error.message}`);
  }

  if (response.status === 401) throw new Error('Jira recusou o login: confira JIRA_EMAIL e JIRA_TOKEN');
  if (response.status === 403 || response.status === 404) {
    // O Jira responde 404 tambem quando a conta da API nao enxerga o ticket.
    // Mostrar com qual conta o token autentica ajuda a achar a causa.
    const who = await whoAmI(origin, auth);
    const reason = response.status === 403 ? 'Sem permissao para ver' : 'Nao encontrei';
    throw new Error(`${reason} ${key}. O token esta autenticado como ${who}. Confira se e a conta que enxerga esse ticket`);
  }
  if (!response.ok) throw new Error(`Jira respondeu com erro ${response.status}`);

  const { fields } = await response.json();
  return {
    key,
    title: fields.summary,
    type: fields.issuetype?.name ?? 'Tarefa',
    description: adfToText(fields.description).trim() || '(sem descricao)',
  };
}
