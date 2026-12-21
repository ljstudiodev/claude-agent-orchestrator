// Called by the Claude Code hooks: node src/hooks/log-hook.js <log-file-path>
// Claude sends the event JSON through standard input (stdin).
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const logFile = process.argv[2];
if (!logFile) process.exit(0); // a hook must never break the agent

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
      return 'STOP the agent finished its response';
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
    // en-GB keeps a 24-hour clock: the dashboard parser expects HH:MM:SS
    const line = `[${new Date().toLocaleTimeString('en-GB')}] ${describe(event)}\n`;
    appendFileSync(logFile, line);
  } catch {
    // Invalid JSON or disk error: ignore, the agent carries on
  }
});
