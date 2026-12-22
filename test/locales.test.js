// The two translations must cover the same texts, so switching language never leaves a gap that
// silently falls back to English in one language but not in the other.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { es } from '../public/locale-es.js';
import { pt } from '../public/locale-pt.js';

function shape(value, path = '') {
  if (value !== null && typeof value === 'object') {
    return Object.keys(value).flatMap((key) => shape(value[key], `${path}.${key}`));
  }
  return [`${path}:${typeof value}`];
}

test('Portuguese and Spanish have the same keys, with the same kind of value', () => {
  const portuguese = shape(pt).sort();
  const spanish = shape(es).sort();
  assert.ok(portuguese.length > 100);
  assert.deepEqual(spanish, portuguese);
});

test('text functions return text', () => {
  for (const locale of [pt, es]) {
    assert.equal(typeof locale.app.actions.openPr('PR'), 'string');
    assert.equal(typeof locale.app.chat.session('m', 'none'), 'string');
    assert.equal(typeof locale.app.ago.minutes(3), 'string');
    assert.equal(typeof locale.agentActions.force.label('x'), 'string');
  }
});
