// The two live streams (Server-Sent Events): the hook log of an agent, and the conversation of
// an agent started from the dashboard.
import { statSync } from 'node:fs';
import * as orchestrator from '../core/orchestrator.js';
import { SECURITY_HEADERS } from './http.js';

const TAIL_BYTES = 64 * 1024; // how much of the end of the log the page receives when a tab opens
const POLL_MS = 500;
const HEARTBEAT_MS = 15000;

function openStream(res) {
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/event-stream; charset=utf-8',
    Connection: 'keep-alive',
  });
  return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// The hook log of an agent, followed live
export function streamLog(req, res, name) {
  const file = orchestrator.logPath(name);
  const send = openStream(res);
  const sizeOf = () => {
    try {
      return statSync(file).size;
    } catch {
      return 0;
    }
  };

  // Reads from "from" up to the last complete line. Returns the text and the new position,
  // so a line that is still being written never arrives cut in half.
  const readCompleteLines = (from, to) => {
    const buffer = orchestrator.readFileRange(file, from, to);
    const lastNewline = buffer.lastIndexOf(0x0a);
    if (lastNewline === -1) return { text: '', position: from };
    return { text: buffer.subarray(0, lastNewline + 1).toString('utf8'), position: from + lastNewline + 1 };
  };

  // First send: the end of the log, starting at a whole line
  const size = sizeOf();
  let start = Math.max(0, size - TAIL_BYTES);
  if (start > 0) {
    const chunk = orchestrator.readFileRange(file, start, size);
    const firstNewline = chunk.indexOf(0x0a);
    start = firstNewline === -1 ? size : start + firstNewline + 1;
  }
  const initial = readCompleteLines(start, size);
  let position = initial.position;
  send('init', initial.text);

  // Follows the file. Polling, because fs.watch is unreliable on Windows.
  const poll = setInterval(() => {
    try {
      const current = sizeOf();
      if (current < position) {
        // The log was deleted or recreated: start over from zero
        position = 0;
        send('reset', '');
      }
      if (current > position) {
        const next = readCompleteLines(position, current);
        if (next.text) send('append', next.text);
        position = next.position;
      }
    } catch {
      // file in use at the moment of reading: try again on the next cycle
    }
  }, POLL_MS);

  // SSE comment, only so the connection is not considered idle
  const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);

  req.on('close', () => {
    clearInterval(poll);
    clearInterval(heartbeat);
  });
}

// The conversation of an agent started from the dashboard: what happened so far, then live
export function streamChat(req, res, session) {
  const send = openStream(res);
  send('init', session.snapshot());

  const onEvent = (event) => send('event', event);
  const onState = (state) => send('state', state);
  session.on('event', onEvent);
  session.on('state', onState);

  const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
  req.on('close', () => {
    clearInterval(heartbeat);
    session.off('event', onEvent);
    session.off('state', onState);
  });
}
