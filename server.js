// Local dashboard: shows the agents as tabs, and lets you talk to them.
// Usage: npm run dashboard   (or: npm run dev, which restarts when the server code changes)
//
// This file only starts things: it loads the configuration, listens and prints the banner.
// The HTTP side lives in src/server/ and the agent conversations in src/agents/.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDashboard } from './src/server/dashboard.js';
import * as orchestrator from './src/core/orchestrator.js';
import { needsSetup } from './src/server/setup.js';
import { bold, cyan, dim, green, link, printError, row } from './src/cli/terminal.js';

// Without a .env file this is a first run: the dashboard starts anyway and asks for the settings
const firstRun = needsSetup();
let config = null;

if (!firstRun) {
  try {
    process.loadEnvFile();
    config = orchestrator.loadConfig();
  } catch (error) {
    printError(error.message, 'Check your .env file.');
    process.exit(1);
  }
}

const HOST = '127.0.0.1'; // only this computer can reach the dashboard
const PORT = Number(process.env.DASHBOARD_PORT) || 3210;

const dashboard = createDashboard({ config, port: PORT, stateFolder: join(process.cwd(), 'state') });
const { server } = dashboard;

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

// First run: there is nothing to show yet, only where to go
function printSetupBanner(version, url) {
  console.log();
  console.log(`  ${green('●')} ${bold('Regent')} ${dim(`v${version}`)}  ${dim('first-time setup')}`);
  console.log();
  console.log(row('Setup', cyan(link(url))));
  console.log(row('Next', `open the link and follow the steps. It creates your ${bold('.env')} file`, { icon: dim('➜') }));
  console.log();
  console.log(`  ${dim('Hold Ctrl and click the link to open it  ·  Ctrl+C to stop')}`);
  console.log();
}

function printBanner() {
  const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  const url = `http://localhost:${PORT}/`;
  if (firstRun) return printSetupBanner(version, url);

  const total = orchestrator.listAgentNames().length;
  const agents = total
    ? `${bold(total)} ${total === 1 ? 'agent' : 'agents'} in ${dim(`${orchestrator.AGENTS_FOLDER}/`)}`
    : `${dim('none yet, create one with')} ${cyan('node index.js create <task>')}`;
  const provider = config.providerName === 'gitlab' ? 'GitLab' : 'GitHub';

  console.log();
  console.log(`  ${green('●')} ${bold('Regent')} ${dim(`v${version}`)}  ${dim('dashboard')}`);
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
  dashboard.stopAll();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, printBanner);
