// OMEGA CORE — o agente supremo. Não faz o trabalho dos especialistas: entende o pedido,
// monta um plano (tarefas com dependências), distribui, acompanha, pede revisão cruzada,
// abre debate quando há abordagens concorrentes e consolida a resposta final.
import { all, get, json, run } from '../db/db.mjs';
import { runAgent } from '../agents/runtime.mjs';
import { clip, newId, now } from '../util/ids.mjs';
import { runDebate } from './debate.mjs';

const ARR = { type: 'array', items: { type: 'string' } };
export const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['title', 'intent', 'complexity', 'tasks', 'review', 'debate'],
  properties: {
    title: { type: 'string' },
    intent: { type: 'string' },
    complexity: { type: 'string', enum: ['simples', 'moderada', 'complexa'] },
    tasks: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['key', 'agent_id', 'title', 'instructions', 'depends_on'],
        properties: { key: { type: 'string' }, agent_id: { type: 'string' }, title: { type: 'string' }, instructions: { type: 'string' }, depends_on: ARR },
      },
    },
    review: { type: 'object', additionalProperties: false, required: ['needed', 'reviewers', 'focus'], properties: { needed: { type: 'boolean' }, reviewers: ARR, focus: { type: 'string' } } },
    debate: { type: 'object', additionalProperties: false, required: ['needed', 'topic', 'proposers'], properties: { needed: { type: 'boolean' }, topic: { type: 'string' }, proposers: ARR } },
  },
};

const REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['approved', 'issues'],
  properties: {
    approved: { type: 'boolean' },
    issues: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['task_key', 'severity', 'description', 'suggestion'],
        properties: { task_key: { type: 'string' }, severity: { type: 'string', enum: ['alta', 'media', 'baixa'] }, description: { type: 'string' }, suggestion: { type: 'string' } },
      },
    },
  },
};

const FINAL_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['answer_markdown', 'confidence', 'contradictions', 'open_issues', 'lesson'],
  properties: {
    answer_markdown: { type: 'string' },
    confidence: { type: 'number' },
    contradictions: ARR,
    open_issues: ARR,
    lesson: { type: 'string' },
  },
};

const CORE_SYSTEM = `Você é o OMEGA CORE, a inteligência central do OMEGA, uma organização de agentes especialistas.
Sua função é coordenar, não fazer tudo sozinho. Regras:
- Nunca invente pesquisas, ferramentas, arquivos, execuções ou resultados. Use só o que os especialistas entregaram.
- Diferencie fatos verificados de hipóteses; aponte contradições entre especialistas.
- Ações externas, publicações, exclusões e gastos exigem aprovação humana.
- Responda no idioma do usuário (padrão: português do Brasil).`;

export function checkPlan(plan, { registry, maxTasks }) {
  const errs = [];
  if (!plan.tasks.length) errs.push('o plano não tem tarefas');
  if (plan.tasks.length > maxTasks) errs.push(`tarefas demais (${plan.tasks.length}; máximo ${maxTasks})`);
  const keys = new Set();
  for (const t of plan.tasks) {
    if (keys.has(t.key)) errs.push(`chave repetida: ${t.key}`);
    keys.add(t.key);
    const a = registry.get(t.agent_id);
    if (!a) errs.push(`agente inexistente: ${t.agent_id}`);
    else if (!a.enabled) errs.push(`agente desativado: ${t.agent_id}`);
    if (t.agent_id === 'omega-core') errs.push('o OMEGA CORE não executa tarefas; delegue a um especialista');
  }
  for (const t of plan.tasks) for (const d of t.depends_on) if (!keys.has(d)) errs.push(`${t.key} depende de ${d}, que não existe`);
  // ciclo?
  const state = {};
  const byKey = Object.fromEntries(plan.tasks.map((t) => [t.key, t]));
  const visit = (k) => {
    if (state[k] === 1) return true;
    if (state[k] === 2) return false;
    state[k] = 1;
    for (const d of byKey[k]?.depends_on || []) if (byKey[d] && visit(d)) return true;
    state[k] = 2; return false;
  };
  if (plan.tasks.some((t) => visit(t.key))) errs.push('as dependências formam um ciclo');
  for (const id of [...plan.review.reviewers, ...plan.debate.proposers]) if (!registry.get(id)) errs.push(`agente inexistente: ${id}`);
  return errs;
}

export class OmegaCore {
  constructor(sys) {
    this.sys = sys;
    this.controllers = new Map(); // missionId -> AbortController
    this.dags = new Map();        // missionId -> { pending:Map, mission }
    // Missões interrompidas por queda do servidor ficam marcadas, não "executando" para sempre.
    run(sys.db, `UPDATE missions SET status = 'falhou', error = 'servidor reiniciado durante a execução', updated_at = ? WHERE status NOT IN ('concluida','falhou','cancelada')`, now());
    run(sys.db, `UPDATE tasks SET status = 'cancelada' WHERE status IN ('pendente','executando')`);
  }

  get db() { return this.sys.db; }

  // ---------- missões ----------
  createMission(request, { debate = 'auto', direct = null, instructions = null } = {}) {
    if (!request || !String(request).trim()) throw new Error('pedido vazio');
    const m = { id: newId('mis'), request: String(request).trim(), status: 'planejando', created_at: now() };
    run(this.db, 'INSERT INTO missions(id, title, request, status, created_at, updated_at) VALUES (?,?,?,?,?,?)', m.id, clip(m.request, 80), m.request, m.status, m.created_at, m.created_at);
    this.sys.bus.event('mission', { id: m.id, status: m.status });
    const ctl = new AbortController();
    this.controllers.set(m.id, ctl);
    m.done = this.runMission(m.id, { debate, direct, instructions, signal: ctl.signal })
      .catch((e) => this.sys.bus.log('erro', 'core', `missão ${m.id} quebrou: ${e.message}`))
      .finally(() => { this.controllers.delete(m.id); this.dags.delete(m.id); });
    return m;
  }

  cancel(id) {
    const c = this.controllers.get(id);
    if (!c) throw new Error('essa missão não está em execução');
    c.abort();
    this.setMission(id, { status: 'cancelada', finished_at: now() });
    return true;
  }

  setMission(id, fields) {
    const cols = Object.keys(fields);
    run(this.db, `UPDATE missions SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...cols.map((c) => fields[c]), now(), id);
    this.sys.bus.event('mission', { id, ...fields });
  }

  getMission(id) {
    const m = get(this.db, 'SELECT * FROM missions WHERE id = ?', id);
    if (!m) return null;
    return {
      ...m,
      plan: json(m.plan),
      result: json(m.result, m.result),
      tasks: all(this.db, 'SELECT * FROM tasks WHERE mission_id = ? ORDER BY rowid', id).map((t) => ({ ...t, depends_on: json(t.depends_on, []), output: json(t.output, t.output) })),
      messages: this.sys.bus.list({ missionId: id }),
      tool_calls: all(this.db, 'SELECT * FROM tool_calls WHERE mission_id = ? ORDER BY created_at', id),
      sources: all(this.db, 'SELECT * FROM sources WHERE mission_id = ? ORDER BY retrieved_at', id),
      debates: all(this.db, 'SELECT * FROM debates WHERE mission_id = ?', id).map((d) => ({ ...d, rounds: json(d.rounds, []), verdict: json(d.verdict) })),
      approvals: all(this.db, 'SELECT * FROM approvals WHERE mission_id = ? ORDER BY created_at', id),
    };
  }

  listMissions(limit = 100) {
    return all(this.db, 'SELECT id, title, request, status, confidence, error, created_at, updated_at, finished_at FROM missions ORDER BY created_at DESC LIMIT ?', limit);
  }

  async runMission(id, { debate = 'auto', direct = null, instructions = null, signal }) {
    const { bus, llm, cfg } = this.sys;
    const mission = get(this.db, 'SELECT * FROM missions WHERE id = ?', id);
    const meta = { missionId: id, agentId: 'omega-core' };
    try {
      if (!llm.ready) await llm.chat({}); // lança LLMUnavailable com a explicação de configuração
      this.sys.registry.setStatus('omega-core', 'ocupado', { missionId: id });
      bus.send({ missionId: id, from: 'omega-core', kind: 'sistema', content: 'Missão recebida. Analisando a intenção e montando o plano.' });

      // 1. planejar
      // Conversa direta com um agente (Agent Workspace): sem planejamento, uma tarefa só.
      const plan = direct
        ? { title: clip(mission.request, 80), intent: 'pedido direto a um especialista', complexity: 'simples', tasks: [{ key: 't1', agent_id: direct, title: 'Pedido direto', instructions: instructions || mission.request, depends_on: [] }], review: { needed: false, reviewers: [], focus: '' }, debate: { needed: false, topic: '', proposers: [] } }
        : await this.plan(mission, { debate, meta, signal });
      this.setMission(id, { title: plan.title, plan: JSON.stringify(plan), status: 'executando' });
      bus.send({ missionId: id, from: 'omega-core', kind: 'sistema', content: `Plano (${plan.complexity}): ${plan.tasks.map((t) => `${t.key}→${t.agent_id}${t.depends_on.length ? ` (após ${t.depends_on.join(', ')})` : ''}`).join('; ')}` });

      // 2. executar o grafo de tarefas
      const tasks = plan.tasks.map((t) => this.insertTask(id, t));
      await this.executeDag(mission, tasks, signal);

      // 3. revisão cruzada + correções
      if (plan.review.needed && cfg.orchestrator.reviewRounds > 0) {
        this.setMission(id, { status: 'revisando' });
        await this.reviewCycle(mission, plan, signal);
      }

      // 4. debate
      let verdict = null;
      if (plan.debate.needed) {
        this.setMission(id, { status: 'debatendo' });
        verdict = await runDebate(this, mission, { topic: plan.debate.topic, proposers: plan.debate.proposers, signal });
      }

      // 5. consolidar
      this.setMission(id, { status: 'consolidando' });
      const result = await this.consolidate(mission, plan, verdict, { meta, signal });
      this.setMission(id, { status: 'concluida', result: JSON.stringify(result), confidence: result.confidence, finished_at: now() });
      bus.send({ missionId: id, from: 'omega-core', kind: 'sistema', content: `Missão concluída (confiança ${Math.round(result.confidence * 100)}%).` });

      // 6. aprender
      this.sys.memory.save({ actor: 'omega-core', scope: 'global', kind: 'projeto', content: `Missão "${plan.title}" (${id}): ${clip(result.summary, 600)}`, tags: plan.tasks.map((t) => t.agent_id), source: id, confidence: result.confidence });
      if (result.lesson) this.sys.memory.save({ actor: 'omega-core', scope: 'global', kind: 'aprendizado', content: result.lesson, tags: ['orquestracao'], source: id });
    } catch (e) {
      const cancelled = signal.aborted;
      this.setMission(id, { status: cancelled ? 'cancelada' : 'falhou', error: cancelled ? 'cancelada pelo usuário' : e.message, finished_at: now() });
      run(this.db, `UPDATE tasks SET status = 'cancelada' WHERE mission_id = ? AND status IN ('pendente','executando')`, id);
      bus.send({ missionId: id, from: 'omega-core', kind: 'sistema', content: cancelled ? 'Missão cancelada.' : `Missão falhou: ${e.message}` });
    } finally {
      this.sys.registry.setStatus('omega-core', 'disponivel');
    }
  }

  async plan(mission, { debate, meta, signal }) {
    const { llm, registry, memory, cfg } = this.sys;
    const mems = memory.search({ actor: 'omega-core', query: mission.request, limit: 6 });
    const debateRule = debate === 'sim' ? 'O usuário PEDIU debate: debate.needed = true.'
      : debate === 'nao' ? 'O usuário pediu SEM debate: debate.needed = false.'
        : 'Use debate só se houver duas ou mais abordagens realmente diferentes e viáveis para uma decisão central.';
    const prompt = `Monte o plano de execução para o pedido abaixo.

PEDIDO DO USUÁRIO:
${mission.request}

ESPECIALISTAS DISPONÍVEIS (use exatamente estes ids):
${registry.directory({ exclude: ['omega-core'] })}
${mems.length ? `\nMEMÓRIA RELEVANTE:\n${mems.map((m) => `- (${m.kind}) ${clip(m.content, 300)}`).join('\n')}` : ''}

REGRAS DO PLANO:
- Acione só os especialistas necessários (pedido simples = 1 tarefa). Máximo ${cfg.orchestrator.maxTasks} tarefas.
- key curta (t1, t2…). instructions autossuficientes: o que fazer, o entregável e o formato.
- Se uma tarefa precisa do resultado de outra, coloque em depends_on (assim ninguém trabalha isolado quando há dependência). Tarefas independentes ficam sem dependência e rodam em paralelo.
- Prefira uma tarefa final de integração quando várias partes precisam virar um projeto único.
- review.needed = true quando há código, fatos importantes ou várias partes que precisam ser compatíveis; reviewers: ids adequados (ex.: qa-engineer para código, fact-checker para fatos, editor para textos, critic para riscos). Se false, reviewers = [].
- ${debateRule} proposers: 2 ou 3 ids de especialistas com visões diferentes (vazio se não houver debate). topic: a decisão em disputa.
- title: título curto da missão. intent: a intenção do usuário em uma frase.`;
    let lastErrs = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const plan = await llm.json({ system: CORE_SYSTEM, prompt: attempt ? `${prompt}\n\nSUA TENTATIVA ANTERIOR TEVE ESTES PROBLEMAS, CORRIJA: ${lastErrs.join('; ')}` : prompt, schema: PLAN_SCHEMA, purpose: 'core', meta, signal });
      if (debate === 'nao') plan.debate = { needed: false, topic: '', proposers: [] };
      if (!plan.review.needed) plan.review.reviewers = [];
      if (!plan.debate.needed) plan.debate.proposers = [];
      lastErrs = checkPlan(plan, { registry, maxTasks: cfg.orchestrator.maxTasks });
      if (!lastErrs.length) return plan;
    }
    throw new Error(`não consegui montar um plano válido: ${lastErrs.join('; ')}`);
  }

  insertTask(missionId, t, kind = 'trabalho') {
    const row = { id: newId('tsk'), mission_id: missionId, key: t.key, agent_id: t.agent_id, title: t.title, instructions: t.instructions, depends_on: t.depends_on || [], kind, status: 'pendente' };
    run(this.db, 'INSERT INTO tasks(id, mission_id, key, agent_id, title, instructions, depends_on, kind, status) VALUES (?,?,?,?,?,?,?,?,?)',
      row.id, missionId, row.key, row.agent_id, row.title, row.instructions, JSON.stringify(row.depends_on), kind, row.status);
    this.sys.bus.event('task', { missionId, id: row.id, key: row.key, agentId: row.agent_id, status: row.status, title: row.title });
    return row;
  }

  setTask(id, fields) {
    const cols = Object.keys(fields);
    run(this.db, `UPDATE tasks SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map((c) => fields[c]), id);
    const t = get(this.db, 'SELECT id, mission_id, key, agent_id, status, title FROM tasks WHERE id = ?', id);
    this.sys.bus.event('task', { missionId: t.mission_id, id, key: t.key, agentId: t.agent_id, status: t.status, title: t.title });
  }

  // Executa tarefas respeitando dependências, em paralelo até o limite de concorrência.
  // Aceita tarefas novas durante a execução (handoff_task).
  async executeDag(mission, tasks, signal) {
    const pending = new Map(tasks.map((t) => [t.key, t]));
    const results = new Map(); // key -> { status, result }
    const running = new Map(); // key -> promise
    this.dags.set(mission.id, { pending, results, running, mission });
    const limit = this.sys.cfg.orchestrator.concurrency;
    while (pending.size || running.size) {
      if (signal.aborted) throw new Error('cancelada');
      for (const [key, t] of pending) {
        if (running.size >= limit) break;
        if (!t.depends_on.every((d) => results.has(d))) continue;
        pending.delete(key);
        const p = this.runTask(mission, t, results, signal).then((r) => { results.set(key, r); running.delete(key); });
        running.set(key, p);
      }
      if (!running.size && pending.size) {
        // dependências que nunca vão chegar (não deveria acontecer com o plano validado)
        for (const [key, t] of pending) { this.setTask(t.id, { status: 'falhou', error: 'dependência inexistente' }); results.set(key, { status: 'falhou' }); }
        pending.clear();
        break;
      }
      if (running.size) await Promise.race(running.values());
    }
    this.dags.get(mission.id).closed = true;
    return results;
  }

  dependencyContext(missionId, keys) {
    if (!keys.length) return '';
    return keys.map((k) => {
      const t = get(this.db, `SELECT * FROM tasks WHERE mission_id = ? AND key = ? ORDER BY rowid DESC LIMIT 1`, missionId, k);
      if (!t) return '';
      const out = json(t.output, {});
      return `### ${t.key} — ${t.title} (por ${t.agent_id}, ${t.status})\n${t.status === 'concluida' ? clip(out.output || out.summary || '', 6000) : `Esta tarefa ${t.status}: ${t.error || 'sem detalhes'}. Trabalhe com o que der e registre a lacuna.`}${out.files?.length ? `\nArquivos: ${out.files.join(', ')}` : ''}`;
    }).filter(Boolean).join('\n\n');
  }

  async runTask(mission, t, _results, signal) {
    const { registry, bus, cfg } = this.sys;
    const agent = registry.get(t.agent_id);
    const context = this.dependencyContext(mission.id, t.depends_on);
    let attempt = 0;
    let lastErr = null;
    while (attempt <= cfg.orchestrator.taskRetries) {
      attempt += 1;
      this.setTask(t.id, { status: 'executando', attempts: attempt, started_at: now() });
      try {
        const result = await runAgent(this.sys, { agent, missionId: mission.id, taskId: t.id, instructions: t.instructions, context, missionRequest: mission.request, signal });
        this.setTask(t.id, { status: 'concluida', output: JSON.stringify(result), confidence: result.confidence, finished_at: now(), error: null });
        bus.send({ missionId: mission.id, from: t.agent_id, kind: 'descoberta', content: `[${t.key}] ${t.title}: ${result.summary}` });
        return { status: 'concluida', result };
      } catch (e) {
        lastErr = e;
        if (signal.aborted) break;
        bus.log('aviso', 'core', `tarefa ${t.key} (${t.agent_id}) falhou na tentativa ${attempt}: ${e.message}`);
      }
    }
    this.setTask(t.id, { status: signal.aborted ? 'cancelada' : 'falhou', error: lastErr?.message, finished_at: now() });
    if (!signal.aborted) bus.send({ missionId: mission.id, from: 'omega-core', kind: 'sistema', content: `[${t.key}] falhou: ${lastErr?.message}. As tarefas que dependem dela seguem com essa lacuna registrada.` });
    return { status: 'falhou', error: lastErr?.message };
  }

  latestTasks(missionId) {
    // Última versão de cada key (correções substituem o trabalho original).
    const rows = all(this.db, `SELECT * FROM tasks WHERE mission_id = ? AND kind IN ('trabalho','correcao') ORDER BY rowid`, missionId);
    const byKey = new Map();
    for (const r of rows) byKey.set(r.key, r);
    return [...byKey.values()];
  }

  workSummary(missionId, maxEach = 5000) {
    return this.latestTasks(missionId).map((t) => {
      const o = json(t.output, {});
      return `### ${t.key} — ${t.title} (${t.agent_id}, ${t.status}, confiança ${o.confidence ?? 'não declarada'})\n${t.status === 'concluida' ? clip(o.output || '', maxEach) : `FALHOU: ${t.error}`}${o.files?.length ? `\nArquivos: ${o.files.join(', ')}` : ''}${o.open_issues?.length ? `\nPendências: ${o.open_issues.join('; ')}` : ''}`;
    }).join('\n\n');
  }

  async reviewCycle(mission, plan, signal) {
    const { registry, bus, cfg, llm } = this.sys;
    const reviewers = plan.review.reviewers.length ? plan.review.reviewers : ['critic'];
    for (let round = 1; round <= cfg.orchestrator.reviewRounds; round++) {
      const work = this.workSummary(mission.id);
      const reviews = await Promise.all(reviewers.map(async (rid) => {
        const t = this.insertTask(mission.id, { key: `rev${round}-${rid}`, agent_id: rid, title: `Revisão cruzada ${round} (${rid})`, instructions: 'revisão', depends_on: [] }, 'revisao');
        this.setTask(t.id, { status: 'executando', started_at: now() });
        try {
          const r = await runAgent(this.sys, {
            agent: registry.get(rid), missionId: mission.id, taskId: t.id, purpose: 'review', signal, missionRequest: mission.request,
            instructions: `Revise o trabalho da equipe com foco em: ${plan.review.focus || 'qualidade, correção e compatibilidade entre as partes'}.
Procure erros, incompatibilidades entre as partes, afirmações sem evidência e lacunas. Você pode ler arquivos e executar testes.
Para cada problema diga a key da tarefa (t1, t2…), a gravidade (alta, media, baixa) e como corrigir. Se estiver tudo bem, diga que aprova.`,
            context: work,
          });
          this.setTask(t.id, { status: 'concluida', output: JSON.stringify(r), confidence: r.confidence, finished_at: now() });
          bus.send({ missionId: mission.id, from: rid, kind: 'revisao', content: clip(r.output || r.summary, 3000) });
          return { reviewer: rid, text: r.output || r.summary };
        } catch (e) {
          this.setTask(t.id, { status: 'falhou', error: e.message, finished_at: now() });
          return { reviewer: rid, text: `(revisão falhou: ${e.message})` };
        }
      }));
      if (signal.aborted) throw new Error('cancelada');
      const keys = this.latestTasks(mission.id).map((t) => t.key);
      const verdict = await llm.json({
        system: CORE_SYSTEM, purpose: 'core', signal, meta: { missionId: mission.id, agentId: 'omega-core' }, schema: REVIEW_SCHEMA,
        prompt: `Revisões recebidas:\n${reviews.map((r) => `## ${r.reviewer}\n${clip(r.text, 5000)}`).join('\n\n')}\n\nKeys de tarefa válidas: ${keys.join(', ')}.\nExtraia os problemas que exigem correção (só o que os revisores apontaram). approved = true se não houver problema de gravidade alta ou media.`,
      });
      const fix = verdict.issues.filter((i) => i.severity !== 'baixa' && keys.includes(i.task_key));
      if (verdict.approved || !fix.length) { bus.send({ missionId: mission.id, from: 'omega-core', kind: 'sistema', content: `Revisão ${round}: aprovado${verdict.issues.length ? ` com ${verdict.issues.length} observação(ões) menores` : ''}.` }); return; }
      bus.send({ missionId: mission.id, from: 'omega-core', kind: 'sistema', content: `Revisão ${round}: ${fix.length} problema(s) para corrigir. Devolvendo aos responsáveis.` });
      const byKey = new Map();
      for (const i of fix) byKey.set(i.task_key, [...(byKey.get(i.task_key) || []), i]);
      const corrections = [...byKey].map(([key, issues]) => {
        const orig = this.latestTasks(mission.id).find((t) => t.key === key);
        return this.insertTask(mission.id, {
          key, agent_id: orig.agent_id, title: `Correção: ${orig.title}`, depends_on: [],
          instructions: `Corrija o seu trabalho anterior (${key}: ${orig.title}) considerando a revisão:\n${issues.map((i) => `- [${i.severity}] ${i.description} → ${i.suggestion}`).join('\n')}\n\nSeu resultado anterior:\n${clip(json(orig.output, {}).output || '', 8000)}\n\nEntregue a versão corrigida completa.`,
        }, 'correcao');
      });
      await Promise.all(corrections.map((t) => this.runTask(mission, t, null, signal)));
    }
  }

  async consolidate(mission, plan, verdict, { meta, signal }) {
    const tasks = this.latestTasks(mission.id);
    const failed = tasks.filter((t) => t.status !== 'concluida');
    const outs = tasks.map((t) => json(t.output, {}));
    const sources = all(this.db, 'SELECT DISTINCT url, title FROM sources WHERE mission_id = ?', mission.id);
    const final = await this.sys.llm.json({
      system: CORE_SYSTEM, purpose: 'core', meta, signal, schema: FINAL_SCHEMA,
      prompt: `Consolide a resposta final para o usuário.

PEDIDO: ${mission.request}

TRABALHO DOS ESPECIALISTAS:
${this.workSummary(mission.id, 7000)}
${verdict ? `\nVEREDITO DO DEBATE:\n${JSON.stringify(verdict)}` : ''}

FATOS DECLARADOS: ${outs.flatMap((o) => o.facts || []).slice(0, 40).join(' | ') || 'nenhum'}
HIPÓTESES DECLARADAS: ${outs.flatMap((o) => o.hypotheses || []).slice(0, 40).join(' | ') || 'nenhuma'}
FONTES REGISTRADAS PELO SISTEMA: ${sources.map((s) => s.url).slice(0, 40).join(' ') || 'nenhuma'}

Escreva answer_markdown: a resposta integrada (não uma colagem), dizendo o que foi produzido, onde estão os arquivos, o que é fato verificado e o que é hipótese. Cite só fontes da lista acima.
confidence de 0 a 1, coerente com as confianças dos especialistas${failed.length ? ' (houve tarefas que falharam: reduza a confiança)' : ''}.
contradictions: contradições entre especialistas (vazio se nenhuma). open_issues: pendências reais. lesson: um aprendizado curto sobre como coordenar melhor missões parecidas (ou vazio).`,
    });
    let confidence = Math.max(0, Math.min(1, final.confidence));
    if (failed.length) confidence = Math.min(confidence, 0.5);
    return {
      summary: clip(final.answer_markdown.replace(/[#*`>]/g, ''), 400),
      answer: final.answer_markdown,
      confidence,
      contradictions: final.contradictions,
      open_issues: [...final.open_issues, ...failed.map((t) => `${t.key} (${t.agent_id}) não concluiu: ${t.error}`)],
      lesson: final.lesson,
      sources,
      agents: [...new Set(tasks.map((t) => t.agent_id))],
      per_task: tasks.map((t, i) => ({ key: t.key, agent: t.agent_id, title: t.title, status: t.status, confidence: outs[i].confidence ?? null, files: outs[i].files || [] })),
    };
  }

  // ---------- colaboração entre agentes ----------
  async consult({ from, to, question, missionId, depth = 0, signal }) {
    const { registry, bus, cfg } = this.sys;
    if (depth + 1 > cfg.orchestrator.consultDepth) throw new Error(`limite de consultas encadeadas (${cfg.orchestrator.consultDepth}) atingido; resolva com o que tem`);
    if (from === to) throw new Error('não dá para consultar a si mesmo');
    const agent = registry.get(to);
    if (!agent) throw new Error(`agente "${to}" não existe`);
    if (!agent.enabled) throw new Error(`agente "${to}" está desativado`);
    bus.send({ missionId, from, to, kind: 'ajuda', content: question });
    const r = await runAgent(this.sys, {
      agent, missionId, purpose: 'consult', depth: depth + 1, maxSteps: 6, signal,
      instructions: `O especialista ${from} pediu sua ajuda:\n${question}\n\nResponda de forma objetiva e verificável.`,
    });
    const answer = `${r.output || r.summary}\n\n(confiança declarada: ${r.confidence ?? 'não declarada'}${r.sources?.length ? `; fontes: ${r.sources.join(', ')}` : ''})`;
    bus.send({ missionId, from: to, to: from, kind: 'resposta', content: clip(answer, 6000) });
    return answer;
  }

  handoff({ from, agent_id, title, instructions, missionId, taskId }) {
    const dag = this.dags.get(missionId);
    if (!dag || dag.closed) throw new Error('repasse só funciona durante a fase de execução da missão; descreva a pendência no resultado');
    const agent = this.sys.registry.get(agent_id);
    if (!agent?.enabled) throw new Error(`agente "${agent_id}" não existe ou está desativado`);
    const total = all(this.db, `SELECT COUNT(*) n FROM tasks WHERE mission_id = ? AND kind = 'trabalho'`, missionId)[0].n;
    if (total >= this.sys.cfg.orchestrator.maxTasks + 4) throw new Error('limite de tarefas da missão atingido');
    const parent = get(this.db, 'SELECT key FROM tasks WHERE id = ?', taskId);
    const key = `h${total + 1}`;
    const t = this.insertTask(missionId, { key, agent_id, title, instructions: `${instructions}\n\n(Repassado por ${from}.)`, depends_on: parent ? [parent.key] : [] });
    dag.pending.set(key, t);
    this.sys.bus.send({ missionId, from, to: agent_id, kind: 'repasse', content: `${title}: ${instructions}` });
    return `Tarefa ${key} criada para ${agent_id}; começa quando você terminar.`;
  }
}
