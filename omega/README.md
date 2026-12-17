# Ω OMEGA — Multi-Agent Intelligence System

O OMEGA é uma organização de especialistas digitais. O **OMEGA CORE** recebe o pedido, monta um
plano com dependências, distribui o trabalho entre os especialistas, acompanha a execução, pede
revisão cruzada, abre debate quando há abordagens concorrentes e entrega uma resposta consolidada,
separando fatos de hipóteses e mostrando a confiança.

Ele tem duas partes:

| Parte | O que é | Onde |
|---|---|---|
| **Aplicação OMEGA** | Servidor Node com orquestrador, 71 agentes, memória, ferramentas, debate, Agent Factory e painel web | esta pasta (`omega/`) |
| **Agentes no Claude Code** | Os mesmos especialistas como subagentes (`omega-*`) + o comando `/omega` | `../.claude/agents/` e `../.claude/commands/omega.md` |

---

## 1. Como rodar

Requisitos: **Node.js 22.13 ou mais novo** (usa o SQLite embutido do Node). Python 3 é opcional
(para a ferramenta `run_code` em Python).

```bash
cd omega
npm install
cp .env.example .env      # no Windows: copy .env.example .env
npm start                 # abre em http://127.0.0.1:4747
```

### Escolha um modelo de IA (obrigatório para as missões rodarem)

O painel abre sem modelo, mas as missões avisam que falta um — o OMEGA não finge trabalho.

- **Claude (recomendado)** — rode `ant auth login` (login pelo navegador, sem chave para copiar),
  ou coloque `ANTHROPIC_API_KEY=...` no `.env` (chave em https://console.anthropic.com).
  O OMEGA usa o modelo `claude-opus-5-5` com pensamento adaptativo, busca e leitura web nativas
  (as fontes ficam registradas) e visão para analisar imagens. A opção `fallbacks` está ligada:
  se o Claude recusar um pedido por segurança, a própria API tenta de novo num modelo reserva.
  Para desligar: `"llm": { "anthropic": { "fallbacks": false } }` no `omega.config.json`.
- **Ollama (grátis, local)** — instale em https://ollama.com e rode `ollama pull qwen2.5:7b`.
  Com o Ollama aberto, o OMEGA detecta sozinho. Para pesquisa na web com Ollama, configure
  `TAVILY_API_KEY` ou `BRAVE_API_KEY`.

A escolha é automática (Claude se houver credencial, senão Ollama se estiver aberto). Para forçar:
`OMEGA_PROVIDER=anthropic|ollama|none` no `.env`.

### Outras chaves (opcionais, no `.env`)

| Variável | Para quê |
|---|---|
| `TAVILY_API_KEY` ou `BRAVE_API_KEY` | ferramenta `search_web` (com Claude não precisa) |
| `OPENAI_API_KEY` | ferramenta `generate_image` (gera PNG) |
| `OMEGA_TOKEN` | protege a API: o painel passa a abrir com `http://127.0.0.1:4747/?token=SEU_TOKEN` |

### Testes

```bash
npm test
```

16 testes cobrem: catálogo, validação, memória e permissões, ferramentas (isolamento do
workspace, versões, bloqueio de endereços internos, ferramentas não configuradas), aprovação
humana, validação do plano, execução paralela com dependências, falhas e novas tentativas,
revisão cruzada com correção, debate com limite de rodadas, consulta e repasse entre agentes,
cancelamento, ausência de modelo, Agent Factory, API HTTP e os adaptadores do Claude e do Ollama.
Os testes usam um modelo **roteirizado** (`test/helpers.mjs`), que existe só nos testes.

---

## 2. Arquitetura

```mermaid
flowchart LR
  UI[Painel web<br/>public/] -- REST + SSE --> API[Servidor<br/>src/server.mjs]
  API --> CORE[OMEGA CORE<br/>src/core/omega-core.mjs]
  CORE --> DEB[OMEGA DEBATE<br/>src/core/debate.mjs]
  CORE --> RT[Runtime dos agentes<br/>src/agents/runtime.mjs]
  RT --> LLM[Modelos<br/>src/llm/providers.mjs<br/>Claude · Ollama]
  RT --> TOOLS[Ferramentas<br/>src/tools/]
  TOOLS --> APR[Aprovação humana<br/>src/security/approvals.mjs]
  RT --> MEM[OMEGA MEMORY<br/>src/memory/memory.mjs]
  RT --> BUS[OMEGA COMMUNICATION<br/>src/comms/bus.mjs]
  REG[Registro + Agent Factory<br/>src/agents/] --> RT
  CORE & MEM & BUS & TOOLS & REG --> DB[(SQLite<br/>data/omega.db)]
  TOOLS --> WS[/workspace/&lt;missão&gt;//]
```

| Camada | Arquivo | Responsabilidade |
|---|---|---|
| Interface | `public/` | Painel (JS puro, sem build), tempo real por SSE |
| Backend | `src/server.mjs` | API REST, eventos, arquivos do painel, token |
| Orquestrador | `src/core/omega-core.mjs` | plano → grafo de tarefas → revisão → debate → consolidação → aprendizado |
| Debate | `src/core/debate.mjs` | propostas, crítica, verificação, julgamento, limite de rodadas |
| Agentes | `src/agents/` | catálogo, registro e estados, runtime (loop com ferramentas), Agent Factory |
| Memória | `src/memory/memory.mjs` | curto e longo prazo, busca FTS5, permissões por escopo |
| Comunicação | `src/comms/bus.mjs` | mensagens entre agentes + eventos do painel |
| Ferramentas | `src/tools/` | registro, validação, permissões, aprovação, timeout, log |
| Banco | `src/db/db.mjs` | SQLite: agentes, missões, tarefas, mensagens, memória, chamadas, aprovações, fontes, uso, logs |
| Segurança | `src/security/approvals.mjs` + ferramentas | aprovação humana, workspace isolado, bloqueio de rede interna, token |

### Como uma missão anda

1. **Planejamento** — o OMEGA CORE lê o pedido, a lista de especialistas e a memória relevante e
   devolve um plano em JSON validado (agentes existentes, dependências sem ciclo, limite de tarefas).
   Se o plano vier errado, ele recebe os erros e corrige uma vez.
2. **Execução** — tarefas sem dependência rodam em paralelo (até `concurrency`). Quem depende de
   outra tarefa recebe o resultado dela no contexto. Cada agente trabalha num loop com
   ferramentas e termina chamando `submit_result` (resultado, confiança, fatos, hipóteses, fontes,
   arquivos e pendências). Falhou? Uma nova tentativa; se falhar de novo, os dependentes seguem
   sabendo da lacuna e a confiança final é limitada a 50%.
3. **Colaboração durante o trabalho** — `request_help` (consulta síncrona a outro especialista,
   com limite de profundidade), `send_message`, `share_finding` (mural da missão) e `handoff_task`
   (transfere parte do trabalho como nova tarefa).
4. **Revisão cruzada** — revisores escolhidos no plano leem tudo (podem ler arquivos e rodar
   testes). Problemas de gravidade alta/média voltam para o autor como tarefa de correção.
5. **OMEGA DEBATE** — quando há abordagens concorrentes: 2–3 propostas em paralelo → crítica
   (agente Nêmesis) → verificação de evidências (Veritas) → julgamento do OMEGA CORE com notas de
   qualidade, viabilidade e evidência. Para quando o juiz decide ou no limite de rodadas
   (`debate.maxRounds`, padrão 2).
6. **Consolidação** — resposta integrada, confiança, contradições, pendências e só as fontes que o
   sistema realmente registrou.
7. **Aprendizado** — a missão vira memória de longo prazo (`projeto`) e uma lição de coordenação.

### Memória

| Escopo | Tipo | Quem lê | Quem grava |
|---|---|---|---|
| `missao:<id>` | curto prazo (memória de trabalho) | agentes da missão | agentes da missão |
| `agente:<id>` | longo prazo do agente | o próprio agente | o próprio agente |
| `usuario` | preferências do usuário | todos | humano e OMEGA CORE |
| `global` | conhecimento, projetos, lições | todos | humano e OMEGA CORE |

Busca textual com FTS5 (ranking bm25), filtrada pelos escopos que cada agente pode ver. Apagar
memória é só pelo humano (painel ou API).

### Ferramentas

| Ferramenta | Situação | Aprovação humana |
|---|---|---|
| `list_files`, `read_file`, `write_file` (com histórico de versões) | ativa | não |
| `delete_file` | ativa | **sempre** |
| `run_code` (Python/Node) | ativa | **sim** no modo `process`; não no modo `docker` (container sem rede) |
| `git` (init/status/diff/log/commit local; sem push) | ativa | não |
| `sql` (SQLite da missão) | ativa | DROP/DELETE/ALTER/TRUNCATE |
| `fetch_url` (bloqueia rede interna) | ativa | não |
| `http_request` | ativa | POST/PUT/PATCH/DELETE |
| `search_web` | precisa de Tavily ou Brave (com Claude, busca nativa) | não |
| `generate_image` | precisa de `OPENAI_API_KEY` | não |
| `analyze_image` | precisa de modelo com visão (Claude; no Ollama, llava/gemma3) | não |
| `transcribe_audio` | **planejada** — ponto de extensão, ainda não implementada | — |
| `memory_search`, `memory_save`, `send_message`, `share_finding`, `request_help`, `handoff_task` | ativas | não |

Ferramenta não configurada aparece assim no Tool Center e o agente recebe a mensagem "indisponível
neste ambiente: não invente o resultado". Toda chamada fica em `tool_calls` (entrada, saída,
status, duração).

**Nova ferramenta:** registre em `src/tools/builtin.mjs` com `reg.register({ name, description,
input_schema, run, configured?, requiresApproval?, docs? })` e inclua o nome nas ferramentas dos
departamentos ou agentes que devem usá-la (`src/agents/catalog.mjs`).

**Isolamento real de código:** em `omega.config.json`:
```json
{ "tools": { "runCode": { "mode": "docker" } } }
```

### Agentes

71 agentes: OMEGA CORE, o crítico Nêmesis e os 69 especialistas pedidos, em 9 departamentos. Cada
um tem nome próprio, avatar, descrição, especialidade, nível de experiência **simulado**,
ferramentas, memória própria, objetivos, limitações e método de trabalho (veja o Agent Directory).
O "Game AI Specialist" do exemplo do pedido é o **Golem** (`npc-intelligence`).

**Agent Factory** (painel → Agent Factory, ou `POST /api/factory`): a partir de uma descrição, a IA
define responsabilidades, instruções, ferramentas e permissões; o novo agente faz um teste de
admissão julgado pelo OMEGA CORE e só entra **ativo** no catálogo se passar. Também dá para criar
pelo formulário manual.

---

## 3. Painel

| Tela | O que tem |
|---|---|
| Dashboard | agentes por departamento com estado ao vivo, números, atividade em tempo real |
| Command Center | conversa com o OMEGA CORE (com opção de debate) e respostas consolidadas |
| Mission Control | missões, grafo de tarefas por etapa, resultado de cada agente, aprovações, debate, fontes, log de ferramentas |
| Collaboration Room | todas as mensagens entre agentes (diretas, ajuda, repasses, descobertas, revisões, debate) |
| Agent Directory / Workspace | catálogo com busca; ficha completa do agente, tarefa direta, memória, prompt de sistema, ativar/desativar |
| Agent Factory | criar agentes com IA ou manualmente |
| Memory Center | busca, filtros, adicionar, apagar |
| Tool Center | ferramentas, status, risco, schema, uso; aprovações pendentes |
| Project Hub | arquivos de cada missão e versões anteriores |
| Analytics | desempenho por agente, ferramentas, tokens por modelo, missões por dia |

Estados dos agentes: **disponível**, **ocupado**, **aguardando** (aprovação humana) e **indisponível** (desativado).

---

## 4. API (resumo)

| Método e rota | Uso |
|---|---|
| `POST /api/missions` `{request, debate: "auto"\|"sim"\|"nao"}` | nova missão |
| `GET /api/missions/:id` | missão completa (plano, tarefas, mensagens, fontes, debates, aprovações) |
| `POST /api/missions/:id/cancel` | cancelar |
| `GET /api/missions/:id/files`, `GET /api/missions/:id/file?path=` | arquivos da missão |
| `GET /api/agents`, `GET /api/agents/:id`, `PATCH /api/agents/:id {enabled}` | agentes |
| `POST /api/agents/:id/run {instructions}` | tarefa direta para um agente |
| `POST /api/factory {description}` ou `{spec}` | Agent Factory |
| `GET/POST /api/memory`, `PATCH/DELETE /api/memory/:id` | memória (`?q=` busca) |
| `GET /api/tools`, `GET /api/approvals`, `POST /api/approvals/:id {approve, note}` | ferramentas e aprovações |
| `GET /api/analytics`, `GET /api/logs`, `GET /api/events` (SSE) | métricas, logs, tempo real |

---

## 5. Agentes dentro do Claude Code

`npm run agents:claude` gera os subagentes `omega-<id>` em `../.claude/agents/` e o comando
`/omega` em `../.claude/commands/`. Numa sessão nova do Claude Code aberta neste repositório:

- `/omega <pedido>` — a sessão vira o OMEGA CORE: planeja, dispara os especialistas em paralelo,
  pede revisão cruzada, debate quando faz sentido e consolida.
- Ou peça direto: "use o omega-qa-engineer para revisar server/index.mjs".

Rode o comando de novo depois de mudar o catálogo.

---

## 6. O que foi e o que não foi testado

**Testado aqui:** os 16 testes automatizados (com modelo roteirizado e servidores falsos para os
adaptadores), o servidor real sem modelo (a missão falha explicando o que configurar) e o painel no
navegador (todas as telas, aprovação pelo botão, sem erros no console).

**Ainda não testado de verdade:** chamadas reais ao Claude e ao Ollama (não havia credencial nem
Ollama neste ambiente), `search_web` com Tavily/Brave, `generate_image`, `run_code` no modo
docker e no Windows. Primeiro passo recomendado: configurar o modelo e rodar uma missão simples
("pesquise as novidades do Node.js 22 e resuma").
