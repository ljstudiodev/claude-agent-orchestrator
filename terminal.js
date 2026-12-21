// Colors and links for the terminal, with no dependencies.
// Everything becomes plain text when the output is not a terminal (redirected to a file,
// CI...) or when NO_COLOR is set (https://no-color.org). FORCE_COLOR turns it on anyway.

const forced = process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0';
const disabled = 'NO_COLOR' in process.env || process.env.TERM === 'dumb';
export const colorEnabled = Boolean(forced || (process.stdout.isTTY && !disabled));

// Clickable links (OSC 8): Windows Terminal, VS Code, iTerm2 and most modern terminals.
// Terminals that do not understand the sequence ignore it and show just the URL text.
const linksEnabled = colorEnabled;

function wrap(open, close) {
  return (text) => (colorEnabled ? `\x1b[${open}m${text}\x1b[${close}m` : String(text));
}

export const bold = wrap(1, 22);
export const dim = wrap(2, 22);
export const red = wrap(31, 39);
export const green = wrap(32, 39);
export const yellow = wrap(33, 39);
export const cyan = wrap(36, 39);

export function link(url, label = url) {
  return linksEnabled ? `\x1b]8;;${url}\x1b\\${label}\x1b]8;;\x1b\\` : label;
}

// A line in the style "  ➜  Label:    value"
export function row(label, value, { icon = green('➜') } = {}) {
  return `  ${icon}  ${bold(`${label}:`.padEnd(10))} ${value}`;
}

// Error for the user: message in red and, if there is one, a hint right below it
export function printError(message, hint) {
  console.error(`\n  ${red('✖')}  ${bold(red(message))}`);
  if (hint) console.error(`     ${dim(hint)}`);
  console.error();
}
