// Cores e links para o terminal, sem dependencias.
// Tudo vira texto puro quando a saida nao e um terminal (redirecionada para arquivo,
// CI...) ou quando NO_COLOR esta definido (https://no-color.org). FORCE_COLOR liga mesmo assim.

const forced = process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0';
const disabled = 'NO_COLOR' in process.env || process.env.TERM === 'dumb';
export const colorEnabled = Boolean(forced || (process.stdout.isTTY && !disabled));

// Links clicaveis (OSC 8): Windows Terminal, VS Code, iTerm2 e a maioria dos terminais modernos.
// Quem nao entende a sequencia a ignora e mostra so o texto da URL.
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

// Linha no estilo "  ➜  Rotulo:   valor"
export function row(label, value, { icon = green('➜') } = {}) {
  return `  ${icon}  ${bold(`${label}:`.padEnd(10))} ${value}`;
}

// Erro para o usuario: mensagem em vermelho e, se houver, uma dica logo abaixo
export function printError(message, hint) {
  console.error(`\n  ${red('✖')}  ${bold(red(message))}`);
  if (hint) console.error(`     ${dim(hint)}`);
  console.error();
}
