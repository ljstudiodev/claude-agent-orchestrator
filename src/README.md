# How the code is laid out

Two entry points sit in the project root and only start things:

- `server.js` starts the dashboard (`npm run dashboard`).
- `index.js` is the terminal command (`node index.js create | open | pr | clean`).

Everything else is under `src/`. `core/` imports nothing from the other folders, `agents/` only from `core/`, and `server/` from both:

| Folder | What lives there |
| --- | --- |
| `core/` | The work itself, with no HTTP and no UI: clones, branches, logs, the PR/MR (`orchestrator.js`), the GitHub and GitLab commands, and the Jira import used by `open --jira`. |
| `agents/` | Claude conversations through the Agent SDK: `agent-session.js` (one conversation, its permission requests), `master.js` (the main agent and its tools) and `master-store.js` (keeps its conversation across restarts). |
| `server/` | The dashboard's HTTP side. `dashboard.js` routes requests; `security.js`, `http.js`, `static-files.js` and `streams.js` are what every route shares; `workspace.js` holds the actions; `agent-list.js` builds what each tab shows; `setup*.js` is the first-run wizard; `actions*.js` run the slow git steps in their own process. |
| `cli/` | What only the terminal command uses (colors, the printed banner). |
| `hooks/` | `log-hook.js`, run by Claude Code on every event to write `logs/<task>.log`. It keeps the log working for agents started from a terminal, and it is how the page tells what a terminal agent is doing. |

The page is plain JavaScript and CSS in `public/`. Tests are in `test/`; `support/` holds the fakes they share.

## Messages the person reads

A problem the server reports carries a `code` and `params` next to its English `message`. The page
says it in the chosen language from `problems` in `public/text.js` and the two locales; the English
`message` stays for the terminal and as a fallback. `test/frontend.test.js` fails when a code has no text.
