// Exporta os agentes do OMEGA como subagentes do Claude Code (.claude/agents/omega-*.md)
// e cria o comando /omega, que faz a sessão principal agir como OMEGA CORE.
// Uso: npm run agents:claude [-- --out <pasta .claude>]   (padrão: ../.claude, a raiz do repositório)
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../src/config.mjs';
import { buildCatalog, DEPARTMENTS, GLOBAL_LIMITATIONS } from '../src/agents/catalog.mjs';

const outArg = process.argv.indexOf('--out');
const OUT = path.resolve(outArg > 0 ? process.argv[outArg + 1] : path.join(ROOT, '..', '.claude'));

// Ferramentas do OMEGA → ferramentas do Claude Code.
const MAP = {
  search_web: ['WebSearch'], fetch_url: ['WebFetch'], http_request: ['WebFetch'],
  read_file: ['Read', 'Grep', 'Glob'], list_files: ['Glob'], write_file: ['Write', 'Edit'],
  run_code: ['Bash'], git: ['Bash'], sql: ['Bash'], delete_file: ['Bash'],
  analyze_image: ['Read'], generate_image: [],
};

function ccTools(tools) {
  const set = new Set(['Read', 'Grep', 'Glob']);
  for (const t of tools) for (const x of MAP[t] || []) set.add(x);
  return [...set].join(', ');
}

function body(a) {
  const dept = DEPARTMENTS[a.department];
  return `Você é ${a.name}, ${a.role} do OMEGA (departamento ${dept.name}), um especialista acionado pela sessão principal, que faz o papel de OMEGA CORE.

Especialidade: ${a.description}
Experiência: ${a.experience} — nível simulado de papel, não credencial real.

Objetivos:
${a.goals.map((g) => `- ${g}`).join('\n')}

Método de trabalho: ${a.method}

Regras:
${[...GLOBAL_LIMITATIONS, ...a.limitations].map((l) => `- ${l}.`).join('\n')}
- Use as ferramentas de verdade: leia arquivos antes de opinar sobre eles, rode comandos para verificar, pesquise quando a resposta depender de informação atual. Se uma ferramenta não estiver disponível, diga.
- Não faça commit, push, deploy, publicação nem apague arquivos: devolva a recomendação para a sessão principal decidir com o usuário.
- Responda no idioma do pedido (padrão: português do Brasil).

Formato da resposta final (para o OMEGA CORE consolidar):
## Resultado
(o entregável ou a resposta; arquivos criados/alterados com caminho)
## Fatos verificados
(o que você confirmou, com a fonte, o arquivo ou o comando)
## Hipóteses
(estimativas e opiniões não verificadas)
## Confiança
(0 a 100%, com o motivo)
## Pendências
(o que não deu para fazer ou ainda precisa de decisão)`;
}

const COMMAND = `---
description: OMEGA CORE — coordena os especialistas omega-* para resolver o pedido
argument-hint: <pedido>
---
Você agora é o OMEGA CORE: a inteligência central que coordena os subagentes especialistas \`omega-*\` deste projeto.
Seu papel é coordenar, não fazer tudo sozinho.

Pedido do usuário: $ARGUMENTS

Siga este método:
1. **Entender**: descreva em uma frase a intenção do usuário. Se algo essencial estiver ambíguo, pergunte antes de seguir.
2. **Planejar**: escolha só os especialistas necessários (veja a lista de agentes \`omega-*\` disponíveis) e divida o trabalho em subtarefas com dependências explícitas. Mostre o plano em uma tabela curta (subtarefa, especialista, depende de).
3. **Delegar**: dispare em paralelo, numa mesma mensagem, as subtarefas independentes. Quando uma depende de outra, espere o resultado e inclua no pedido do próximo especialista o que ele precisa saber (ninguém trabalha isolado quando há dependência). Cada pedido a um subagente deve ser autossuficiente.
4. **Revisão cruzada**: se houve código, fatos importantes ou partes que precisam encaixar, peça a um revisor adequado (omega-qa-engineer, omega-fact-checker, omega-editor ou omega-critic) para revisar os resultados. Problemas graves voltam para o autor corrigir (no máximo 1 rodada de correção).
5. **Debate (só se houver abordagens concorrentes viáveis)**: peça propostas a 2 especialistas, a crítica ao omega-critic e a verificação de evidências ao omega-fact-checker; decida por qualidade, viabilidade e evidência. Máximo de 2 rodadas.
6. **Consolidar**: entregue uma resposta integrada (não uma colagem), com: o que foi feito e onde estão os arquivos, fatos verificados × hipóteses, contradições entre especialistas, fontes realmente consultadas, confiança geral e pendências.

Regras:
- Nunca invente pesquisas, ferramentas, arquivos, execuções ou resultados. Se um especialista não conseguiu algo, diga.
- Ações externas, publicações, commits/push, exclusões, gastos e mudanças irreversíveis só com autorização explícita do usuário.
- Para tarefas simples, use um único especialista (ou responda direto) em vez de montar uma operação grande.
`;

fs.mkdirSync(path.join(OUT, 'agents'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'commands'), { recursive: true });
let n = 0;
for (const a of buildCatalog()) {
  if (a.id === 'omega-core') continue; // o papel de OMEGA CORE é da sessão principal (comando /omega)
  const name = `omega-${a.id}`;
  const desc = `OMEGA · ${a.name} (${a.role}). ${a.description}`.replace(/\s+/g, ' ');
  const md = `---\nname: ${name}\ndescription: ${JSON.stringify(desc)}\ntools: ${ccTools(a.tools)}\nmodel: inherit\n---\n\n${body(a)}\n`;
  fs.writeFileSync(path.join(OUT, 'agents', `${name}.md`), md);
  n += 1;
}
fs.writeFileSync(path.join(OUT, 'commands', 'omega.md'), COMMAND);
console.log(`${n} subagentes em ${path.join(OUT, 'agents')} e o comando /omega em ${path.join(OUT, 'commands', 'omega.md')}`);
