import { el } from '/dom.js';
import { TEXT } from '/setup-text.js';

const LABELS = {
  idle: () => TEXT.form.test,
  testing: () => TEXT.form.testing,
  ok: () => TEXT.form.found,
  fail: () => TEXT.form.notFound,
  invalid: () => TEXT.form.invalid,
};
const TONES = { ok: 'ok', fail: 'fail', invalid: 'fail' };

export function createAccessTest(restore) {
  const button = el('button', 'btn access');
  button.type = 'button';

  const tip = el('span', 'tip tip-up');
  tip.id = 'access-tip';
  tip.setAttribute('role', 'tooltip');

  const host = el('span', 'tip-host');
  host.append(button, tip);

  let current = { status: 'idle', explain: null };

  function paint() {
    const tone = TONES[current.status];
    button.textContent = LABELS[current.status]();
    button.className = tone ? `btn access ${tone}` : 'btn access';
    tip.hidden = !current.explain;
    tip.textContent = current.explain?.() ?? '';
    if (current.explain) button.setAttribute('aria-describedby', tip.id);
    else button.removeAttribute('aria-describedby');
  }

  function set(status, explain = null) {
    current = { status, explain };
    paint();
  }

  if (restore) set(restore.status, restore.explain);
  else paint();

  return {
    host,
    button,
    set,
    reset: () => set('idle'),
    snapshot: () => (current.status === 'testing' ? { status: 'idle', explain: null } : current),
  };
}
