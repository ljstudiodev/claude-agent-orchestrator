// Tudo que e especifico do GitHub (Pull Request), via GitHub CLI (gh).
// O index.js so chama estas tres coisas; o gitlab-management.js tem a mesma forma.
import { execFileSync } from 'node:child_process';

export const reviewName = 'PR';

// Erro com mensagem pronta para mostrar ao usuario (sem stack)
function cliMissing() {
  return Object.assign(new Error('Nao achei o GitHub CLI (gh). Instale e rode: gh auth login'), {
    friendly: true,
  });
}

// Abre o PR da branch. O gh le o GITHUB_TOKEN do ambiente; sem ele, usa o "gh auth login"
export function createReview({ folder, branch, base }) {
  try {
    execFileSync('gh', ['pr', 'create', '--base', base, '--head', branch, '--fill'], {
      cwd: folder,
      stdio: 'inherit',
    });
  } catch (error) {
    if (error.code === 'ENOENT') throw cliMissing();
    throw error;
  }
}

// Estado do PR da branch: "MERGED", "OPEN", "CLOSED", ou null se nao existe PR
export function reviewState({ folder, branch }) {
  try {
    return execFileSync('gh', ['pr', 'view', branch, '--json', 'state', '--jq', '.state'], {
      cwd: folder,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (error) {
    if (error.code === 'ENOENT') throw cliMissing();
    return null;
  }
}
