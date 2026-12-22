// Keeps the main agent's conversation on disk, so it is still there after the server restarts:
// what was said, the SDK session to go on from, and the tools the person allowed for good.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const VERSION = 1;
const MAX_EVENTS = 500; // the end of a long conversation is what the person comes back to
const SAVE_DELAY_MS = 250;

export function createMasterStore(file) {
  let timer = null;
  let latest = null;

  function write() {
    if (!latest) return;
    const data = latest;
    latest = null;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const temporary = `${file}.tmp`;
      writeFileSync(temporary, JSON.stringify({ version: VERSION, ...data, events: data.events.slice(-MAX_EVENTS) }));
      renameSync(temporary, file); // a crash in the middle never leaves half a file
    } catch (error) {
      console.error(`Could not save the main agent's conversation: ${error.message}`);
    }
  }

  return {
    // The saved conversation, or null when there is none (or it cannot be read)
    load() {
      try {
        const data = JSON.parse(readFileSync(file, 'utf8'));
        if (data.version !== VERSION || !Array.isArray(data.events) || data.events.length === 0) return null;
        return { events: data.events, sessionId: data.sessionId ?? null, alwaysAllowed: data.alwaysAllowed ?? [] };
      } catch {
        return null;
      }
    },

    // Saves a moment from now, so a burst of events is written once
    save(data) {
      latest = data;
      timer ??= setTimeout(() => {
        timer = null;
        write();
      }, SAVE_DELAY_MS);
    },

    flush() {
      clearTimeout(timer);
      timer = null;
      write();
    },

    clear() {
      clearTimeout(timer);
      timer = null;
      latest = null;
      rmSync(file, { force: true });
    },
  };
}
