// Registro de agentes: carrega o catálogo no banco, guarda agentes criados pela Agent
// Factory, controla o estado de cada um (disponível, ocupado, aguardando, desativado)
// e monta o prompt de sistema de cada especialista.
import { all, get, json, run } from '../db/db.mjs';
import { now } from '../util/ids.mjs';
import { buildCatalog, DEPARTMENTS, GLOBAL_LIMITATIONS } from './catalog.mjs';

export const AGENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'name', 'role', 'emoji', 'department', 'description', 'tools', 'goals', 'limitations', 'method'],
  properties: {
    id: { type: 'string', minLength: 3, maxLength: 48 },
    name: { type: 'string', minLength: 2, maxLength: 40 },
    role: { type: 'string', minLength: 2, maxLength: 80 },
    emoji: { type: 'string', minLength: 1, maxLength: 8 },
    department: { type: 'string' },
    color: { type: 'string' },
    description: { type: 'string', minLength: 10, maxLength: 600 },
    specialty: { type: 'string' },
    experience: { type: 'string' },
    tools: { type: 'array', items: { type: 'string' }, maxItems: 20 },
    goals: { type: 'array', items: { type: 'string' }, maxItems: 10 },
    limitations: { type: 'array', items: { type: 'string' }, maxItems: 10 },
    method: { type: 'string', maxLength: 600 },
    instructions: { type: 'string', maxLength: 6000 },
    version: { type: 'integer' },
  },
};

export class Registry {
  constructor(db, bus) {
    this.db = db;
    this.bus = bus;
    this.state = new Map(); // id -> { status, missionId, taskId, since }
  }

  seed() {
    const ts = now();
    for (const spec of buildCatalog()) {
      const row = get(this.db, 'SELECT spec FROM agents WHERE id = ?', spec.id);
      // Atualiza agentes do catálogo se a versão do código mudou, sem perder enabled.
      if (!row) run(this.db, 'INSERT INTO agents(id, spec, builtin, enabled, test_status, created_at, updated_at) VALUES (?,?,1,1,?,?,?)', spec.id, JSON.stringify(spec), 'catalogo', ts, ts);
      else if (JSON.stringify(json(row.spec)) !== JSON.stringify(spec)) run(this.db, 'UPDATE agents SET spec = ?, updated_at = ? WHERE id = ? AND builtin = 1', JSON.stringify(spec), ts, spec.id);
    }
  }

  list({ includeDisabled = true } = {}) {
    return all(this.db, `SELECT * FROM agents ${includeDisabled ? '' : 'WHERE enabled = 1'} ORDER BY builtin DESC, created_at`)
      .map((r) => this.hydrate(r));
  }

  get(id) {
    const r = get(this.db, 'SELECT * FROM agents WHERE id = ?', id);
    return r ? this.hydrate(r) : null;
  }

  hydrate(r) {
    const spec = json(r.spec, {});
    const st = this.state.get(r.id);
    return {
      ...spec,
      builtin: !!r.builtin,
      enabled: !!r.enabled,
      test_status: r.test_status,
      test_report: json(r.test_report, r.test_report),
      status: !r.enabled ? 'indisponivel' : st?.status || 'disponivel',
      current: st && st.status !== 'disponivel' ? { missionId: st.missionId, taskId: st.taskId, since: st.since } : null,
    };
  }

  upsertCustom(spec, { enabled = true, testStatus = 'nao_testado', testReport = null } = {}) {
    const ts = now();
    const exists = get(this.db, 'SELECT builtin FROM agents WHERE id = ?', spec.id);
    if (exists?.builtin) throw new Error(`"${spec.id}" é um agente do catálogo; escolha outro id`);
    if (exists) run(this.db, 'UPDATE agents SET spec = ?, enabled = ?, test_status = ?, test_report = ?, updated_at = ? WHERE id = ?',
      JSON.stringify(spec), enabled ? 1 : 0, testStatus, testReport ? JSON.stringify(testReport) : null, ts, spec.id);
    else run(this.db, 'INSERT INTO agents(id, spec, builtin, enabled, test_status, test_report, created_at, updated_at) VALUES (?,?,0,?,?,?,?,?)',
      spec.id, JSON.stringify(spec), enabled ? 1 : 0, testStatus, testReport ? JSON.stringify(testReport) : null, ts, ts);
    this.bus?.event('agent', { id: spec.id, action: exists ? 'update' : 'create' });
    return this.get(spec.id);
  }

  setEnabled(id, enabled) {
    if (id === 'omega-core' && !enabled) throw new Error('o OMEGA CORE não pode ser desativado');
    run(this.db, 'UPDATE agents SET enabled = ?, updated_at = ? WHERE id = ?', enabled ? 1 : 0, now(), id);
    this.bus?.event('agent', { id, action: enabled ? 'enable' : 'disable' });
    return this.get(id);
  }

  remove(id) {
    const r = get(this.db, 'SELECT builtin FROM agents WHERE id = ?', id);
    if (!r) return false;
    if (r.builtin) throw new Error('agentes do catálogo podem ser desativados, não apagados');
    run(this.db, 'DELETE FROM agents WHERE id = ?', id);
    this.bus?.event('agent', { id, action: 'delete' });
    return true;
  }

  setStatus(id, status, { missionId = null, taskId = null } = {}) {
    // Contador para o mesmo agente trabalhar em mais de uma tarefa ao mesmo tempo.
    const cur = this.state.get(id) || { status: 'disponivel', jobs: 0 };
    if (status === 'ocupado') cur.jobs += 1;
    if (status === 'disponivel') cur.jobs = Math.max(0, cur.jobs - 1);
    const next = status === 'disponivel' && cur.jobs > 0 ? 'ocupado' : status;
    this.state.set(id, { ...cur, status: next, missionId, taskId, since: now() });
    this.bus?.event('agent_status', { id, status: next, missionId, taskId });
  }

  // Só muda o que o painel mostra (ex.: "aguardando" aprovação), sem mexer no contador de tarefas.
  mark(id, status) {
    const cur = this.state.get(id);
    if (!cur) return;
    cur.status = status;
    this.bus?.event('agent_status', { id, status, missionId: cur.missionId, taskId: cur.taskId });
  }

  directory({ exclude = [] } = {}) {
    return this.list({ includeDisabled: false })
      .filter((a) => !exclude.includes(a.id))
      .map((a) => `- ${a.id} (${a.name}, ${a.role}, ${DEPARTMENTS[a.department]?.name || a.department}): ${a.description}`)
      .join('\n');
  }

  systemPrompt(agent, { toolsAvailable = [], toolsMissing = [] } = {}) {
    const dept = DEPARTMENTS[agent.department]?.name || agent.department;
    return [
      `Você é ${agent.name}, ${agent.role} do OMEGA, uma organização de agentes especialistas coordenada pelo OMEGA CORE.`,
      `Departamento: ${dept}. Experiência: ${agent.experience || 'não informada'} — é um nível simulado de papel, não uma credencial real.`,
      `Especialidade: ${agent.description}`,
      `Objetivos: ${agent.goals.join('; ')}.`,
      `Método de trabalho: ${agent.method}`,
      agent.instructions ? `Instruções específicas:\n${agent.instructions}` : '',
      '',
      'Regras do OMEGA (obrigatórias):',
      ...[...GLOBAL_LIMITATIONS, ...agent.limitations].map((l) => `- ${l}.`),
      '- Use só as ferramentas listadas. Se precisar de algo que não está disponível, diga qual ferramenta faltou e siga com o que dá para fazer.',
      '- Quando uma ferramenta responder erro ou "não configurada", relate isso; nunca finja o resultado.',
      '- Para pedir algo a outro especialista use request_help; para avisar a equipe use share_finding.',
      '- Escreva entregáveis grandes (código, documentos, dados) em arquivos com write_file e cite os caminhos.',
      '- Responda no idioma do pedido (padrão: português do Brasil).',
      '- Ao terminar, chame submit_result uma única vez com o resultado final, confiança (0 a 1), fatos verificados, hipóteses, fontes e pendências.',
      toolsAvailable.length ? `\nFerramentas disponíveis agora: ${toolsAvailable.join(', ')}.` : '',
      toolsMissing.length ? `Ferramentas do seu perfil que NÃO estão configuradas neste ambiente: ${toolsMissing.join(', ')}.` : '',
    ].filter((x) => x !== '').join('\n');
  }
}
