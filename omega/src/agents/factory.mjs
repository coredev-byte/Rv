// Agent Factory: transforma a descrição de uma nova especialidade num agente completo,
// valida, testa com uma tarefa de prova (avaliada pelo OMEGA CORE) e publica no catálogo.
import { slug } from '../util/ids.mjs';
import { validate } from '../util/schema.mjs';
import { DEPARTMENTS } from './catalog.mjs';
import { AGENT_SCHEMA } from './registry.mjs';
import { runAgent } from './runtime.mjs';

const ARR = { type: 'array', items: { type: 'string' } };
const DESIGN_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['id', 'name', 'role', 'emoji', 'department', 'description', 'tools', 'goals', 'limitations', 'method', 'instructions', 'test_prompt', 'success_criteria'],
  properties: {
    id: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' }, emoji: { type: 'string' },
    department: { type: 'string' }, description: { type: 'string' },
    tools: ARR, goals: ARR, limitations: ARR, method: { type: 'string' }, instructions: { type: 'string' },
    test_prompt: { type: 'string' }, success_criteria: ARR,
  },
};
const JUDGE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['passed', 'score', 'notes'],
  properties: { passed: { type: 'boolean' }, score: { type: 'number' }, notes: { type: 'string' } },
};

export class AgentFactory {
  constructor(sys) { this.sys = sys; }

  normalize(spec) {
    const dept = DEPARTMENTS[spec.department] ? spec.department : 'nucleo';
    const out = {
      id: slug(spec.id || spec.name || ''),
      name: String(spec.name || '').trim(),
      role: String(spec.role || '').trim(),
      emoji: String(spec.emoji || '🤖').trim(),
      department: dept,
      color: spec.color || DEPARTMENTS[dept].color,
      description: String(spec.description || '').trim(),
      specialty: spec.specialty || spec.role,
      experience: spec.experience || 'Pleno (simulado)',
      tools: [...new Set((spec.tools || []).map(String))],
      goals: (spec.goals || []).map(String),
      limitations: (spec.limitations || []).map(String),
      method: String(spec.method || DEPARTMENTS[dept].method),
      instructions: String(spec.instructions || ''),
      version: 1,
    };
    return out;
  }

  check(spec) {
    const errs = validate(AGENT_SCHEMA, spec);
    const known = this.sys.tools.names();
    const unknown = spec.tools.filter((t) => !known.includes(t));
    if (unknown.length) errs.push(`ferramentas inexistentes: ${unknown.join(', ')} (existentes: ${known.join(', ')})`);
    if (spec.tools.includes('submit_result')) errs.push('submit_result é automático; não liste');
    const existing = this.sys.registry.get(spec.id);
    if (existing?.builtin) errs.push(`o id "${spec.id}" pertence a um agente do catálogo`);
    return errs;
  }

  async design(description, { signal } = {}) {
    const { llm, tools } = this.sys;
    return llm.json({
      purpose: 'core', signal, meta: { agentId: 'omega-core' }, schema: DESIGN_SCHEMA,
      system: 'Você é a Agent Factory do OMEGA. Projeta especialistas digitais honestos: nunca prometem capacidades que as ferramentas não dão.',
      prompt: `Crie a especificação de um novo agente especialista do OMEGA a partir desta descrição:
"${description}"

Departamentos válidos: ${Object.keys(DEPARTMENTS).join(', ')}.
Ferramentas existentes (escolha só as necessárias): ${tools.names().filter((n) => n !== 'submit_result').join(', ')}.
id: kebab-case em inglês ou português. name: um nome próprio curto e único. emoji: um emoji.
limitations: o que ele NÃO faz ou não pode garantir. method: o passo a passo de trabalho.
instructions: instruções específicas da especialidade (boas práticas, formato de entrega).
test_prompt: uma tarefa pequena e realista para testar o agente (resolvível em poucos passos, sem depender de serviços pagos).
success_criteria: 3 a 5 critérios objetivos para julgar o teste.`,
    });
  }

  async test(spec, testPrompt, criteria, { signal } = {}) {
    const { llm } = this.sys;
    const agent = { ...spec, enabled: true };
    const res = await runAgent(this.sys, { agent, instructions: testPrompt, maxSteps: 6, purpose: 'specialist', signal });
    const judge = await llm.json({
      purpose: 'review', signal, meta: { agentId: 'omega-core' }, schema: JUDGE_SCHEMA,
      system: 'Você avalia o teste de admissão de um novo agente do OMEGA. Seja rigoroso e justo. score de 0 a 10.',
      prompt: `Tarefa de teste: ${testPrompt}\nCritérios: ${criteria.join('; ')}\n\nResposta do agente:\n${(res.output || res.summary || '').slice(0, 8000)}\nConfiança declarada: ${res.confidence}\nFatos: ${(res.facts || []).join('; ')}\nHipóteses: ${(res.hypotheses || []).join('; ')}\n\nO agente passou? Penalize se ele inventou resultados ou não separou fato de hipótese.`,
    });
    return { passed: judge.passed && judge.score >= 6, score: judge.score, notes: judge.notes, sample: (res.output || '').slice(0, 2000), test_prompt: testPrompt, criteria };
  }

  // description → spec projetada pela IA; ou spec pronta (formulário). runTest: testa antes de publicar.
  async create({ description, spec: given, runTest = true, testPrompt, criteria }, { signal } = {}) {
    const { llm, registry, bus } = this.sys;
    let designed = null;
    if (!given) {
      if (!description) throw new Error('informe uma descrição ou a especificação completa');
      designed = await this.design(description, { signal });
    }
    const spec = this.normalize(given || designed);
    const errs = this.check(spec);
    if (errs.length) { const e = new Error(`especificação inválida: ${errs.join('; ')}`); e.details = { errors: errs, spec }; throw e; }

    const tp = testPrompt || designed?.test_prompt;
    const crit = criteria || designed?.success_criteria || ['Resolve a tarefa', 'Separa fatos de hipóteses', 'Não inventa resultados'];
    if (runTest && llm.ready && tp) {
      bus.event('factory', { id: spec.id, stage: 'testando' });
      const report = await this.test(spec, tp, crit, { signal });
      const saved = registry.upsertCustom(spec, { enabled: report.passed, testStatus: report.passed ? 'aprovado' : 'reprovado', testReport: report });
      bus.log('info', 'factory', `agente ${spec.id} ${report.passed ? 'aprovado e publicado' : 'reprovado no teste (salvo desativado)'} — nota ${report.score}`);
      return { agent: saved, report };
    }
    const saved = registry.upsertCustom(spec, { enabled: true, testStatus: 'nao_testado', testReport: { notes: llm.ready ? 'teste pulado a pedido' : 'sem modelo de IA configurado para testar' } });
    return { agent: saved, report: null };
  }
}
