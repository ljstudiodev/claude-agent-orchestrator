// Local dashboard: shows the agents as tabs, and lets you talk to them.
// Usage: npm run dashboard   (or: npm run dev, which restarts when the server code changes)
//
// This file only starts things: it loads the configuration, listens and prints the banner.
// The HTTP side lives in dashboard.js and the agent conversations in agent-session.js.
import { readFileSync } from 'node:fs';
import { createDashboard } from './dashboard.js';
import * as orchestrator from './orchestrator.js';
import { bold, cyan, dim, green, link, printError, row } from './terminal.js';

try {
  process.loadEnvFile();
} catch {
  printError('Could not find the .env file', 'Copy .env.example to .env and fill in REPO_URL.');
  process.exit(1);
}

let config;
try {
  config = orchestrator.loadConfig();
} catch (error) {
  printError(error.message, 'Check your .env file.');
  process.exit(1);
}

const HOST = '127.0.0.1'; // only this computer can reach the dashboard
const PORT = Number(process.env.DASHBOARD_PORT) || 3210;

const { server, sessions } = createDashboard({ config, port: PORT });

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    printError(`Port ${PORT} is already in use`, 'Close the other dashboard or set another port in DASHBOARD_PORT in the .env file.');
  } else {
    printError(error.message);
  }
  process.exit(1);
});

// REPO_URL may carry a user and password (https://user:token@host/...): it never reaches the screen
function safeRepoUrl(repoUrl) {
  try {
    const url = new URL(repoUrl);
    url.username = '';
    url.password = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return repoUrl; // scp format (git@host:group/project.git): carries no password
  }
}

function printBanner() {
  const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  const url = `http://localhost:${PORT}/`;
  const total = orchestrator.listAgentNames().length;
  const agents = total
    ? `${bold(total)} ${total === 1 ? 'agent' : 'agents'} in ${dim(`${orchestrator.AGENTS_FOLDER}/`)}`
    : `${dim('none yet, create one with')} ${cyan('node index.js create <task>')}`;
  const provider = config.providerName === 'gitlab' ? 'GitLab' : 'GitHub';

  console.log();
  console.log(`  ${green('●')} ${bold('Agent Orchestrator')} ${dim(`v${version}`)}  ${dim('dashboard')}`);
  console.log();
  console.log(row('Local', cyan(link(url))));
  console.log(row('Agents', agents));
  console.log(row('Repo', safeRepoUrl(config.repo), { icon: dim('➜') }));
  console.log(row('Provider', `${provider} ${dim(`(${config.provider.reviewName})`)} ${dim('·')} base ${bold(config.base)}`, { icon: dim('➜') }));
  console.log();
  console.log(`  ${dim('Hold Ctrl and click the link to open it  ·  Ctrl+C to stop')}`);
  console.log();
}

// Ctrl+C: end the agents first, so no Claude process is left running in the background
function shutdown() {
  sessions.stopAll();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, printBanner);
