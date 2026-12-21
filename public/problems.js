import { fill } from '/messages.js';
import { TEXT } from '/text.js';

export function problemText(error) {
  const template = TEXT.problems[error.code];
  return template ? fill(template, error.params ?? {}) : error.message;
}
