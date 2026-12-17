// Arquitetura de ferramentas: cada ferramenta tem documentação, schema de entrada
// validado, verificação de configuração, controle de acesso por agente, aprovação humana
// quando o risco pede, limite de tempo, tratamento de erro e registro em tool_calls.
import { all, run } from '../db/db.mjs';
import { clip, newId, now } from '../util/ids.mjs';
import { validate } from '../util/schema.mjs';

export class ToolRegistry {
  constructor({ db, bus, approvals, cfg }) {
    this.db = db; this.bus = bus; this.approvals = approvals; this.cfg = cfg;
    this.tools = new Map();
  }

  register(def) {
    for (const k of ['name', 'description', 'input_schema', 'run']) if (!def[k]) throw new Error(`ferramenta sem ${k}`);
    if (this.tools.has(def.name)) throw new Error(`ferramenta duplicada: ${def.name}`);
    this.tools.set(def.name, { category: 'geral', risk: 'baixo', timeoutMs: 60000, configured: () => true, requiresApproval: () => false, ...def });
  }

  has(name) { return this.tools.has(name); }
  names() { return [...this.tools.keys()]; }

  status(name, ctx = {}) {
    const t = this.tools.get(name);
    if (!t) return { ok: false, reason: 'não existe' };
    if (t.planned) return { ok: false, reason: t.planned };
    const c = t.configured(this.cfg, ctx);
    return c === true ? { ok: true } : { ok: false, reason: c };
  }

  // Ferramentas que um agente recebe nesta execução (só as do perfil dele e configuradas).
  forAgent(agent, llm) {
    const defs = []; const available = []; const missing = [];
    let webTools = false;
    const wantsWeb = agent.tools.includes('search_web');
    if (wantsWeb && llm?.webTools) webTools = true; // busca/leitura nativas do Claude substituem search_web e fetch_url
    for (const name of agent.tools) {
      const t = this.tools.get(name);
      if (!t) { missing.push(name); continue; }
      if (webTools && (name === 'search_web' || name === 'fetch_url')) { available.push(name === 'search_web' ? 'web_search (nativa)' : 'web_fetch (nativa)'); continue; }
      const st = this.status(name, { llm });
      if (!st.ok) { missing.push(`${name} (${st.reason})`); continue; }
      defs.push({ name: t.name, description: t.description, input_schema: t.input_schema });
      available.push(name);
    }
    const submit = this.tools.get('submit_result');
    if (submit) defs.push({ name: submit.name, description: submit.description, input_schema: submit.input_schema });
    return { defs, available, missing, webTools };
  }

  async execute(name, input, ctx) {
    const t = this.tools.get(name);
    const t0 = Date.now();
    const record = (status, output) => {
      run(this.db, 'INSERT INTO tool_calls(id, mission_id, task_id, agent_id, tool, input, output, status, duration_ms, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        newId('call'), ctx.missionId || null, ctx.taskId || null, ctx.agent.id, name, clip(JSON.stringify(input), 4000), clip(output, 4000), status, Date.now() - t0, now());
      this.bus.event('tool_call', { missionId: ctx.missionId, taskId: ctx.taskId, agentId: ctx.agent.id, tool: name, status, ms: Date.now() - t0 });
    };
    const fail = (status, msg) => { record(status, msg); return { ok: false, isError: true, content: msg }; };

    if (!t) return fail('erro', `Ferramenta "${name}" não existe.`);
    if (name !== 'submit_result' && !ctx.agent.tools.includes(name)) return fail('negada', `Você não tem permissão para usar "${name}".`);
    const st = this.status(name, ctx);
    if (!st.ok) return fail('nao_configurada', `Ferramenta "${name}" indisponível neste ambiente: ${st.reason}. Não invente o resultado; informe a limitação.`);
    const errs = validate(t.input_schema, input ?? {});
    if (errs.length) return fail('erro', `Entrada inválida para ${name}: ${errs.slice(0, 5).join('; ')}`);

    const why = t.requiresApproval(input, ctx, this.cfg);
    if (why) {
      this.onApprovalWait?.(ctx, true);
      const d = await this.approvals.request({ missionId: ctx.missionId, taskId: ctx.taskId, agentId: ctx.agent.id, tool: name, input, reason: typeof why === 'string' ? why : `${name} exige aprovação`, signal: ctx.signal });
      this.onApprovalWait?.(ctx, false);
      if (!d.approved) return fail('negada', `Ação não autorizada pelo humano (${d.status}${d.note ? ': ' + d.note : ''}). Siga sem ela e registre a pendência.`);
    }

    try {
      const out = await withTimeout(t.run(input, ctx), t.timeoutMs, name);
      const text = typeof out === 'string' ? out : JSON.stringify(out, null, 2);
      record('ok', text);
      return { ok: true, isError: false, content: clip(text, 30000) };
    } catch (e) {
      return fail('erro', `Erro em ${name}: ${e.message}`);
    }
  }

  catalog() {
    const usage = Object.fromEntries(all(this.db, `SELECT tool, COUNT(*) n, SUM(status='ok') ok FROM tool_calls GROUP BY tool`).map((r) => [r.tool, r]));
    return [...this.tools.values()].map((t) => {
      const st = this.status(t.name);
      return {
        name: t.name, description: t.description, category: t.category, risk: t.risk,
        docs: t.docs || '', input_schema: t.input_schema,
        status: t.planned ? 'planejada' : st.ok ? 'ativa' : 'nao_configurada',
        reason: st.ok ? null : st.reason,
        approval: t.approvalNote || null,
        calls: usage[t.name]?.n || 0, ok: usage[t.name]?.ok || 0,
      };
    });
  }
}

function withTimeout(p, ms, name) {
  let timer;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${name} passou de ${Math.round(ms / 1000)}s`)), ms); }),
  ]);
}
