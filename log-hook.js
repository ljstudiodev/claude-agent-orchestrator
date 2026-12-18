// Chamado pelos hooks do Claude Code: node log-hook.js <caminho-do-arquivo-de-log>
// O Claude manda o JSON do evento pela entrada padrao (stdin).
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const logFile = process.argv[2];
if (!logFile) process.exit(0); // hook nunca deve quebrar o agente

function shorten(text, max = 200) {
  const oneLine = String(text ?? '').replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}...` : oneLine;
}

function describe(event) {
  switch (event.hook_event_name) {
    case 'UserPromptSubmit':
      return `PROMPT ${shorten(event.prompt)}`;
    case 'PostToolUse': {
      const input = event.tool_input ?? {};
      const detail = input.command ?? input.file_path ?? input.pattern ?? '';
      return `TOOL ${event.tool_name} ${shorten(detail)}`;
    }
    case 'Stop':
      return 'STOP o agente terminou a resposta';
    default:
      return `EVENT ${event.hook_event_name}`;
  }
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (raw += chunk));
process.stdin.on('end', () => {
  try {
    const event = JSON.parse(raw);
    mkdirSync(dirname(logFile), { recursive: true });
    const line = `[${new Date().toLocaleTimeString('pt-BR')}] ${describe(event)}\n`;
    appendFileSync(logFile, line);
  } catch {
    // JSON invalido ou erro de disco: ignora, o agente segue
  }
});
