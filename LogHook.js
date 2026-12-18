// Chamado pelo Claude Code a cada evento (hook).
// Recebe o evento em JSON pela entrada padrao e acrescenta uma linha no log.
// Uso (feito pelo index.js): node log-hook.js <arquivo-de-log>

import { appendFileSync } from 'node:fs';

const logFile = process.argv[2];

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (input += chunk));
process.stdin.on('end', () => {
  try {
    const event = JSON.parse(input);
    const line = describe(event);
    if (line) {
      const time = new Date().toLocaleTimeString('pt-BR');
      appendFileSync(logFile, `[${time}] ${line}\n`);
    }
  } catch {
    // um log com problema nunca deve atrapalhar o agente
  }
});

function describe(event) {
  switch (event.hook_event_name) {
    case 'UserPromptSubmit':
      return `VOCE: ${oneLine(event.prompt)}`;
    case 'PostToolUse':
      return `${event.tool_name.padEnd(6)} ${detail(event)}`;
    case 'Stop':
      return '--- agente parou e esta esperando voce ---';
    default:
      return null;
  }
}

function detail({ tool_input: input = {}, cwd = '' }) {
  const value = input.command ?? input.file_path ?? input.pattern ?? input.url ?? '';
  // mostra o caminho relativo ao clone, mais facil de ler
  return oneLine(String(value).replace(cwd, '').replace(/^[\\/]/, ''));
}

function oneLine(text = '') {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > 120 ? `${clean.slice(0, 117)}...` : clean;
}
