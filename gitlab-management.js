// Tudo que e especifico do GitLab (Merge Request), via GitLab CLI (glab).
// Mesma forma do github-management.js: o index.js nao sabe qual dos dois esta usando.
import { execFileSync } from 'node:child_process';

export const reviewName = 'MR';

// Erro com mensagem pronta para mostrar ao usuario (sem stack)
function cliMissing() {
  return Object.assign(new Error('Nao achei o GitLab CLI (glab). Instale e rode: glab auth login'), {
    friendly: true,
  });
}

// Servidor do GitLab, tirado do REPO_URL. Aceita:
//   https://gitlab.empresa.com/grupo/projeto.git
//   ssh://git@gitlab.empresa.com:2222/grupo/projeto.git  (a porta e do SSH, nao entra)
//   git@gitlab.empresa.com:grupo/projeto.git
export function hostFromRepoUrl(repoUrl) {
  if (!repoUrl) return null;

  const scpLike = repoUrl.match(/^[\w.-]+@([^:/]+):/);
  if (scpLike) return scpLike[1];

  try {
    const url = new URL(repoUrl);
    return url.protocol === 'ssh:' ? url.hostname : url.host;
  } catch {
    return null;
  }
}

// Ambiente do glab: diz a ele em qual servidor trabalhar.
// Um GITLAB_HOST explicito no .env ainda vence, para casos fora do comum.
function glabEnv() {
  const host = process.env.GITLAB_HOST || hostFromRepoUrl(process.env.REPO_URL);
  return host ? { ...process.env, GITLAB_HOST: host } : process.env;
}

// O glab devolve "opened"/"merged"/"closed"; traduz para o mesmo vocabulario do GitHub
const STATES = { opened: 'OPEN', locked: 'OPEN', merged: 'MERGED', closed: 'CLOSED' };

// Abre o MR da branch. O servidor vem do REPO_URL; o glab le o GITLAB_TOKEN do ambiente, se houver
export function createReview({ folder, branch, base }) {
  try {
    execFileSync(
      'glab',
      ['mr', 'create', '--source-branch', branch, '--target-branch', base, '--fill', '--yes'],
      { cwd: folder, stdio: 'inherit', env: glabEnv() },
    );
  } catch (error) {
    if (error.code === 'ENOENT') throw cliMissing();
    throw error;
  }
}

// Estado do MR da branch: "MERGED", "OPEN", "CLOSED", ou null se nao existe MR
export function reviewState({ folder, branch }) {
  try {
    const output = execFileSync('glab', ['mr', 'view', branch, '--output', 'json'], {
      cwd: folder,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: glabEnv(),
    });
    return STATES[JSON.parse(output).state] ?? null;
  } catch (error) {
    if (error.code === 'ENOENT') throw cliMissing();
    return null;
  }
}
