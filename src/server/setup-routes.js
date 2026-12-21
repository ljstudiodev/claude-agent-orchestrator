// The routes of the first-run setup: what this computer needs, testing the repository, and saving
// the .env file. They only answer while the dashboard has no configuration yet.
import * as orchestrator from '../core/orchestrator.js';
import { readJson, sendError, sendJson } from './http.js';
import * as setup from './setup.js';

// What the setup uses. Replaceable, so tests do not need real tools.
export const REAL_SETUP_TOOLS = {
  runChecks: setup.runChecks,
  testRepo: setup.testRepo,
  testClaude: setup.testClaude,
  writeEnvFile: setup.writeEnvFile,
  // Reads the .env file that was just written
  loadConfig() {
    process.loadEnvFile(setup.envFilePath());
    return orchestrator.loadConfig();
  },
};

// isConfigured(): whether the dashboard already has its configuration.
// onSaved(config): called once the .env file is written, to turn the dashboard into the normal one.
export function createSetupRoutes({ setupTools, guard, isConfigured, onSaved }) {
  let saving = false;

  return async function handleSetup(req, res, pathname, searchParams) {
    if (pathname === '/api/setup' && req.method === 'GET') {
      return sendJson(res, 200, { needed: !isConfigured(), defaults: setup.DEFAULTS });
    }
    if (isConfigured()) return sendError(res, 409, 'Already set up. Edit the .env file by hand to change settings.');

    if (pathname === '/api/setup/checks' && req.method === 'GET') {
      const checks = await setupTools.runChecks({
        provider: searchParams.get('provider') ?? setup.DEFAULTS.provider,
        gitlabHost: searchParams.get('gitlabHost') || undefined,
        claudeBin: searchParams.get('claudeBin') || undefined,
      });
      return sendJson(res, 200, { checks });
    }

    if (req.method === 'POST' && (pathname === '/api/setup/test' || pathname === '/api/setup/save')) {
      if (!guard.allowsOrigin(req)) return sendError(res, 403, 'Origin not allowed');
      const settings = setup.validateSettings(await readJson(req));
      const access = { repo: settings.REPO_URL, base: settings.BRANCH_BASE };

      // The Claude Code file, when one was chosen, has to start before anything is saved
      const claude = settings.CLAUDE_BIN ? await setupTools.testClaude(settings.CLAUDE_BIN) : null;

      if (pathname === '/api/setup/test') {
        if (claude && !claude.ok) return sendJson(res, 200, claude);
        const repo = await setupTools.testRepo(access);
        return sendJson(res, 200, claude && repo.ok ? { ...repo, message: `${claude.message} · ${repo.message}`, parts: [claude, repo] } : repo);
      }

      // Saving checks the access again itself: it does not take the browser's word for it
      if (saving) return sendError(res, 409, 'The setup is already being saved');
      saving = true;
      try {
        if (claude && !claude.ok) return sendJson(res, 422, { error: claude.message, code: claude.code, params: claude.params });
        const result = await setupTools.testRepo(access);
        if (!result.ok) return sendJson(res, 422, { error: result.message, code: result.code, params: result.params });
        setupTools.writeEnvFile(settings);
        onSaved(setupTools.loadConfig());
      } finally {
        saving = false;
      }
      return sendJson(res, 200, { ok: true });
    }

    return sendError(res, 404, 'Not found');
  };
}
