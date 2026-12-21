// A fake of the Agent SDK's query() for tests: "handler" runs once per user message it receives and
// can emit SDK-shaped messages or call options.canUseTool, like the real Claude Code would.
export function fakeQuery(handler) {
  const calls = { interrupted: 0, closed: 0, options: null, prompts: [] };

  const queryFn = ({ prompt, options }) => {
    calls.options = options;
    const queue = [];
    let wake = null;
    let done = false;
    const emit = (message) => {
      queue.push(message);
      wake?.();
    };

    (async () => {
      for await (const message of prompt) {
        calls.prompts.push(message.message.content);
        await handler({ text: message.message.content, options, emit, calls });
      }
    })();

    return {
      async *[Symbol.asyncIterator]() {
        while (true) {
          if (queue.length) yield queue.shift();
          else if (done) return;
          else await new Promise((resolve) => (wake = resolve));
        }
      },
      interrupt: async () => {
        calls.interrupted += 1;
      },
      close: () => {
        calls.closed += 1;
        done = true;
        wake?.();
      },
    };
  };

  return { queryFn, calls };
}
