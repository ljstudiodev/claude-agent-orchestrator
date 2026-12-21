import { getJson } from '/api.js';
import { el } from '/dom.js';
import { checkRow, loadingRow, pendingProviderRow } from '/check-row.js';
import { cardTitle } from '/setup-fields.js';
import { TEXT } from '/setup-text.js';

export function createChecksCard({ readInputs, initial }) {
  const list = el('div', 'checks');
  list.setAttribute('aria-live', 'polite');

  const recheck = el('button', 'btn', TEXT.checks.recheck);
  recheck.type = 'button';

  const head = el('div', 'setup-card-head');
  head.append(cardTitle(1, TEXT.checks.title), recheck);
  const card = el('section', 'setup-card');
  card.append(head, list);

  let run = 0;
  let providerRow = null;
  let data = initial ?? null;

  function show(checks) {
    data = checks;
    list.replaceChildren(...checks.map(checkRow));
    providerRow = list.lastElementChild;
  }

  function showProvider(check) {
    const row = checkRow(check);
    providerRow.replaceWith(row);
    providerRow = row;
    data = [...data.slice(0, -1), check];
  }

  function buildQuery() {
    const { provider, gitlabHost, claudeBin } = readInputs();
    const query = new URLSearchParams({ provider });
    if (provider === 'gitlab' && gitlabHost.trim()) query.set('gitlabHost', gitlabHost.trim());
    if (claudeBin.trim()) query.set('claudeBin', claudeBin.trim());
    return query;
  }

  async function load({ providerOnly = false } = {}) {
    const current = ++run;
    recheck.disabled = true;

    const partial = providerOnly && providerRow?.isConnected && data;
    if (partial) {
      const pending = pendingProviderRow(readInputs().provider, providerRow.offsetHeight);
      providerRow.replaceWith(pending);
      providerRow = pending;
    } else {
      providerRow = null;
      list.replaceChildren(loadingRow());
    }

    try {
      const { checks } = await getJson(`/api/setup/checks?${buildQuery()}`);
      if (current !== run) return;
      if (partial) showProvider(checks.at(-1));
      else show(checks);
    } catch (error) {
      if (current !== run) return;
      providerRow = null;
      list.replaceChildren(el('div', 'check-loading', `${TEXT.checks.failed}: ${error.message}`));
    } finally {
      if (current === run) recheck.disabled = false;
    }
  }

  recheck.addEventListener('click', () => load());

  if (data) show(data);
  else load();

  return { card, load, snapshot: () => (recheck.disabled ? null : data) };
}
