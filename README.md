# Claude Agent Orchestrator

Orquestrador de agentes [Claude Code](https://claude.com/claude-code) para trabalhar em várias tarefas de um mesmo repositório ao mesmo tempo, sem que uma atrapalhe a outra.

Cada tarefa ganha o seu próprio **clone** do repositório, a sua própria **branch** e o seu próprio **agente Claude**. O orquestrador cuida do ciclo inteiro: preparar a pasta, abrir o chat com o agente, registrar o que ele faz, abrir o Pull Request (ou Merge Request) e limpar tudo depois do merge.

- Sem dependências: só Node.js e as ferramentas que você já usa (`git`, `claude`, `gh` ou `glab`).
- Funciona com **GitHub** e **GitLab** (inclusive GitLab da empresa).
- Aceita a tarefa como texto ou buscando direto de um card do **Jira Cloud**.
- Cada agente gera um **log** com o que foi pedido e as ferramentas que ele usou.

## Sumário

- [Como funciona](#como-funciona)
- [Requisitos](#requisitos)
- [Instalação](#instalação)
- [Configuração](#configuração)
- [Uso](#uso)
- [Logs](#logs)
- [Estrutura do projeto](#estrutura-do-projeto)
- [Arquitetura](#arquitetura)
- [Segurança](#segurança)
- [Solução de problemas](#solução-de-problemas)
- [Próximos passos](#próximos-passos)

## Como funciona

```
create ──▶ open ──▶ (agente trabalha, você aprova o commit) ──▶ pr ──▶ (merge) ──▶ clean
```

1. **`create`** clona o repositório em `agents/<tarefa>` e cria a branch `feature/<tarefa>`.
2. **`open`** abre o Claude Code dentro dessa pasta, já com a tarefa descrita e um conjunto de regras.
3. O agente trabalha. Antes de commitar, ele mostra um resumo do que mudou e espera a sua aprovação.
4. **`pr`** confere se está tudo pronto, envia a branch e abre o PR/MR.
5. **`clean`**, depois do merge, apaga a branch remota e a pasta do agente.

Como cada agente tem o seu clone, você pode ter várias tarefas em andamento em paralelo, cada uma em um terminal.

## Requisitos

| Ferramenta | Para quê | Obrigatória |
|---|---|---|
| [Node.js](https://nodejs.org) 20.12 ou superior | Rodar o orquestrador (usa `process.loadEnvFile` e `fetch` nativos) | Sim |
| [Git](https://git-scm.com) | Clonar, criar branches e enviar | Sim |
| [Claude Code](https://claude.com/claude-code) (comando `claude`) | O agente em si | Sim |
| [GitHub CLI](https://cli.github.com) (`gh`) | Abrir PR e ler o estado dele, se usar GitHub | Se `GIT_PROVIDER=github` |
| [GitLab CLI](https://gitlab.com/gitlab-org/cli) (`glab`) | Abrir MR e ler o estado dele, se usar GitLab | Se `GIT_PROVIDER=gitlab` |
| Conta Jira Cloud com token de API | Buscar tarefas com `--jira` | Não |

Confira se os comandos funcionam no terminal antes de começar:

```powershell
node --version
git --version
claude --version
gh --version    # ou: glab --version
```

## Instalação

```powershell
git clone <url-deste-repositorio>
cd claude-agent-orchestrator
Copy-Item .env.example .env
```

Não há `npm install`: o projeto não tem dependências. Depois, edite o `.env` (veja abaixo). O arquivo `.env` é obrigatório, e o orquestrador não inicia sem ele.

## Configuração

Toda a configuração fica no arquivo `.env`, na raiz do projeto.

| Variável | Padrão | Descrição |
|---|---|---|
| `REPO_URL` | — (**obrigatória**) | Repositório que os agentes vão clonar. Aceita HTTPS e SSH. |
| `BRANCH_BASE` | `main` | Branch de onde cada tarefa parte e para onde o PR/MR aponta. |
| `BRANCH_WORK_PREFIX` | `feature` | Prefixo das branches de trabalho. A tarefa `login` vira `feature/login`. |
| `GIT_PROVIDER` | `github` | Onde o repositório mora: `github` ou `gitlab`. |
| `ANTHROPIC_API_KEY` | vazio | Chave de API do Claude. Deixe vazia se usar `claude login`. |
| `GITHUB_TOKEN` | vazio | Token para o `gh`. Se vazio, vale o `gh auth login`. |
| `GITLAB_TOKEN` | vazio | Token para o `glab`. Se vazio, vale o `glab auth login`. |
| `GITLAB_HOST` | vazio | Servidor do GitLab. Se vazio, é deduzido do `REPO_URL`. |
| `JIRA_EMAIL` | vazio | E-mail da conta Jira (só para `--jira`). |
| `JIRA_TOKEN` | vazio | [Token de API do Atlassian](https://id.atlassian.com/manage-profile/security/api-tokens) (só para `--jira`). |

Exemplo mínimo para GitHub:

```ini
REPO_URL=https://github.com/sua-org/seu-repo.git
BRANCH_BASE=main
GIT_PROVIDER=github
```

Exemplo para um GitLab da empresa:

```ini
REPO_URL=git@gitlab.suaempresa.com:grupo/projeto.git
GIT_PROVIDER=gitlab
```

### GitHub e GitLab

O orquestrador não fala direto com nenhuma API de hospedagem. Ele usa o `gh` ou o `glab`, então a autenticação é a que você já configurou neles:

```powershell
gh auth login      # GitHub
glab auth login    # GitLab
```

Para GitLab próprio, o servidor é deduzido do `REPO_URL` (HTTPS, `ssh://` ou `git@host:grupo/projeto.git`). Use `GITLAB_HOST` só em casos fora do comum, pois ele tem prioridade.

## Uso

Todos os comandos rodam a partir da pasta do orquestrador:

```text
node index.js create <tarefa> [outra-tarefa...]
node index.js open <tarefa> "<descricao>"
node index.js open <tarefa> --jira="<url da tarefa no Jira>"
node index.js pr <tarefa>
node index.js clean <tarefa> [--force] [--logs]
```

O nome da tarefa aceita letras, números, `-` e `_`, e precisa começar com letra ou número.

### `create`: preparar as pastas

```powershell
node index.js create login-google fix-paginacao
```

Para cada tarefa informada:

- Confere no remoto se a branch `feature/<tarefa>` está livre. Se não estiver, avisa e não clona nada.
- Clona o repositório em `agents/<tarefa>` e cria a branch.
- Se a pasta já existir, pula. Se uma tarefa falhar, as outras continuam, e o clone quebrado é removido.

Você pode passar várias tarefas de uma vez.

### `open`: conversar com o agente

Com a tarefa em texto:

```powershell
node index.js open login-google "Adicionar login com Google na tela de entrada"
```

Ou buscando de um card do Jira:

```powershell
node index.js open login-google --jira="https://suaempresa.atlassian.net/browse/PROJ-123"
```

Isso abre o `claude` interativo dentro de `agents/<tarefa>`. O agente recebe a tarefa e estas regras:

- Fazer só essa tarefa.
- Não trocar de branch e não dar push.
- Antes de commitar, mostrar um resumo do que mudou e esperar a sua aprovação.

Use texto **ou** `--jira`, nunca os dois. Quando o chat termina, o orquestrador avisa e devolve o terminal.

### `pr`: abrir o Pull Request

```powershell
node index.js pr login-google
```

Antes de enviar, o orquestrador atualiza o que o clone sabe do remoto e confere:

- a branch atual é a esperada (`feature/<tarefa>`);
- não há mudanças sem commit;
- há pelo menos um commit à frente de `origin/<BRANCH_BASE>`.

Se estiver tudo certo, faz o push e abre o PR (GitHub) ou MR (GitLab) preenchido automaticamente com `--fill`.

### `clean`: limpar depois do merge

```powershell
node index.js clean login-google
```

Consulta o estado do PR/MR e só apaga se ele estiver **mergeado** e a pasta não tiver mudanças sem commit. Apaga a branch remota (se ainda existir) e a pasta `agents/<tarefa>`.

| Opção | O que faz |
|---|---|
| `--force` | Apaga mesmo sem merge. Pede para você digitar o nome da tarefa para confirmar, pois isso descarta trabalho não mergeado. |
| `--logs` | Apaga também `logs/<tarefa>.log`. |

### Fluxo completo, de ponta a ponta

```powershell
node index.js create login-google
node index.js open login-google --jira="https://suaempresa.atlassian.net/browse/PROJ-123"
# ... converse com o agente, aprove o commit, saia do chat ...
node index.js pr login-google
# ... depois do merge:
node index.js clean login-google --logs
```

## Logs

Cada agente tem o seu arquivo em `logs/<tarefa>.log`. Quando o `open` inicia o Claude, ele liga hooks do Claude Code que chamam o `log-hook.js` a cada evento. O registro tem este formato:

```text
===== 21/12/2026, 11:13:46 | login-google: PROJ-123 - Login com Google =====
[11:14:02] PROMPT Voce esta na branch feature/login-google, em um clone so seu...
[11:14:09] TOOL Read C:/.../agents/login-google/src/auth.js
[11:14:31] TOOL Bash npm test
[11:15:10] STOP o agente terminou a resposta
```

Os eventos registrados são `PROMPT` (o que foi pedido), `TOOL` (cada ferramenta usada, com comando ou arquivo, cortado em 200 caracteres) e `STOP` (o fim de cada resposta). O log só é aberto em modo de acréscimo, então abrir a mesma tarefa de novo continua o arquivo.

Para acompanhar ao vivo em outro terminal (o `open` mostra este comando na tela):

```powershell
Get-Content logs\login-google.log -Wait -Tail 20
```

O hook nunca quebra o agente: se o log falhar, o erro é ignorado.

## Estrutura do projeto

```text
.
├── index.js                 # CLI e lógica de create/open/pr/clean
├── github-management.js     # PR via GitHub CLI (gh)
├── gitlab-management.js     # MR via GitLab CLI (glab)
├── jira.js                  # Busca de tarefas no Jira Cloud
├── log-hook.js              # Hook do Claude Code que escreve o log
├── .env.example             # Modelo de configuração
├── agents/                  # (gerado) um clone por tarefa, ignorado pelo git
└── logs/                    # (gerado) um log por tarefa, ignorado pelo git
```

## Arquitetura

### `index.js`

Um único arquivo reúne a CLI e a lógica, organizado em blocos na ordem do fluxo: utilitários, `create`, logs, `open`, `pr` e `clean`.

- A configuração é lida do `.env` quando o arquivo é carregado, e o provedor (`github` ou `gitlab`) é escolhido ali.
- Os comandos mostram as mensagens no terminal e encerram o processo com `process.exit(1)` em caso de erro.
- O `git` é chamado com `execFileSync`, sempre dentro da pasta do agente, e a saída aparece direto no terminal.
- Como a lógica está presa ao terminal, ela ainda não pode ser reaproveitada por outras interfaces. Separá-la está nos [próximos passos](#próximos-passos).

### Provedores (`github-management.js` e `gitlab-management.js`)

Os dois arquivos têm a mesma forma, e o orquestrador não sabe qual dos dois está usando:

```js
export const reviewName          // 'PR' ou 'MR', usado nas mensagens
export function createReview({ folder, branch, base })
export function reviewState({ folder, branch })   // 'OPEN' | 'MERGED' | 'CLOSED' | null
```

O GitLab devolve `opened`, `merged` e `closed`, e o `gitlab-management.js` traduz para o mesmo vocabulário do GitHub. Para adicionar outro provedor (por exemplo Bitbucket), basta criar um arquivo com essas três peças e registrá-lo no objeto `providers` do `index.js`.

### Jira (`jira.js`)

- Aceita URLs como `https://<empresa>.atlassian.net/browse/PROJ-123` ou links de quadro com `?selectedIssue=PROJ-123`.
- A descrição, que o Jira devolve em ADF (um JSON em árvore), é convertida para texto simples: parágrafos, listas, blocos de código, citações, tabelas, menções e links.
- Usa o `fetch` nativo, com autenticação básica (`JIRA_EMAIL` e `JIRA_TOKEN`) e tempo limite de 15 segundos.
- Se o Jira responde 403 ou 404, a mensagem de erro mostra com qual conta o token está autenticado, o que ajuda a achar o problema quando a conta não enxerga o card.

## Segurança

- **Tokens do Jira:** só são enviados a domínios `https` que terminam em `.atlassian.net`. Redirecionamentos são recusados (`redirect: 'error'`), então as credenciais nunca vão para outro endereço.
- **`.env`, `agents/` e `logs/`** estão no `.gitignore`. Os logs podem conter trechos de código e comandos, então trate-os como internos.
- **Isolamento por clone:** cada agente trabalha no seu clone e na sua branch, e as regras do prompt o proíbem de trocar de branch e de dar push. O envio é sempre feito por você, com `pr`.
- **Limpeza com trava:** `clean` só apaga trabalho mergeado. O `--force` exige digitar o nome da tarefa.
- **Nomes de tarefa validados:** só letras, números, `-` e `_`, o que evita caminhos e nomes de branch inesperados.

## Solução de problemas

| Mensagem | Causa e solução |
|---|---|
| Erro `ENOENT` ao iniciar, citando `.env` | O arquivo `.env` não existe. Copie o `.env.example` para `.env`. |
| `Defina REPO_URL no .env` | Preencha a variável `REPO_URL`. |
| `GIT_PROVIDER invalido` | Use `github` ou `gitlab`. |
| `a branch feature/x ja existe no remoto` | Escolha outro nome de tarefa ou apague a branch no remoto. |
| `existe no remoto uma branch chamada "feature"` | O Git não aceita `feature` e `feature/x` ao mesmo tempo. Mude o `BRANCH_WORK_PREFIX`. |
| `Nao consegui abrir o Claude` | O comando `claude` não está no `PATH`. Confira com `claude --version`. |
| `Nao achei o GitHub CLI (gh)` / `GitLab CLI (glab)` | Instale a ferramenta e rode `gh auth login` ou `glab auth login`. |
| `ha mudancas sem commit` (no `pr`) | Peça ao agente para commitar, ou descarte as mudanças, antes de abrir o PR. |
| `nao ha commits a frente de origin/main` | Não há nada para enviar: o agente ainda não commitou. |
| `Jira recusou o login` | Confira `JIRA_EMAIL` e `JIRA_TOKEN`. |
| `Sem permissao para ver` / `Nao encontrei` (Jira) | A conta do token não enxerga o card. A mensagem mostra qual conta é. |
| `A URL precisa ser https e terminar em .atlassian.net` | Só Jira Cloud é suportado. |

## Próximos passos

Planejado, ainda não implementado:

- **Separar a lógica da CLI** em um módulo reutilizável, sem `process.exit` nem impressão no terminal, para que outras interfaces possam usá-la.
- Um servidor local com **dashboard em abas**, uma por agente, com o log ao vivo e o estado do PR/MR.
- **Chat com o agente dentro da interface**, incluindo a aprovação de commit e os pedidos de permissão de ferramentas.
- Um **agente maestro**: você descreve o objetivo e ele divide em tarefas, cria os agentes e abre as abas sozinho.
