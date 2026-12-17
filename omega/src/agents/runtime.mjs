// Execução de um agente: loop de raciocínio com ferramentas (tool use manual, para
// permitir aprovação humana, registro e cancelamento), até o agente chamar submit_result.
import { recordSource } from '../tools/builtin.mjs';
import { clip, newId, now } from '../util/ids.mjs';
import { run } from '../db/db.mjs';

export class AgentRunError extends Error {}

function taskPrompt({ instructions, context, memories, inbox, missionRequest }) {
  const parts = [];
  if (missionRequest) parts.push(`## Pedido original do usuário (contexto da missão)\n${missionRequest}`);
  parts.push(`## Sua tarefa\n${instructions}`);
  if (context) parts.push(`## Trabalho de outros especialistas de que você depende\n${context}`);
  if (inbox?.length) parts.push(`## Mensagens e mural da missão\n${inbox.map((m) => `- [${m.kind}] ${m.from_agent}${m.to_agent ? ' → você' : ''}: ${clip(m.content, 800)}`).join('\n')}`);
  if (memories?.length) parts.push(`## Memória relevante do OMEGA (pode estar desatualizada; confira se for decisivo)\n${memories.map((m) => `- (${m.kind}, ${m.scope}) ${clip(m.content, 500)}`).join('\n')}`);
  parts.push('Trabalhe com as ferramentas disponíveis e termine chamando submit_result.');
  return parts.join('\n\n');
}

function textOf(content) {
  return content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
}

function captureServerTools(sys, ctx, content) {
  for (const b of content) {
    if (b.type === 'server_tool_use') {
      run(sys.db, 'INSERT INTO tool_calls(id, mission_id, task_id, agent_id, tool, input, output, status, duration_ms, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        newId('call'), ctx.missionId || null, ctx.taskId || null, ctx.agent.id, `${b.name} (nativa)`, clip(JSON.stringify(b.input), 2000), null, 'ok', 0, now());
      sys.bus.event('tool_call', { missionId: ctx.missionId, taskId: ctx.taskId, agentId: ctx.agent.id, tool: b.name, status: 'ok' });
    }
    if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
      for (const r of b.content) if (r.url) recordSource(sys.db, ctx, r.url, r.title, 'web_search');
    }
    if (b.type === 'web_fetch_tool_result' && b.content?.url) recordSource(sys.db, ctx, b.content.url, b.content.document?.title, 'web_fetch');
  }
}

export async function runAgent(sys, {
  agent, missionId = null, taskId = null, instructions, context = '', missionRequest = '',
  purpose = 'specialist', depth = 0, maxSteps, signal,
}) {
  const { llm, tools, registry, memory, bus, cfg } = sys;
  maxSteps = maxSteps || cfg.orchestrator.maxAgentSteps;
  const { defs, available, missing, webTools } = tools.forAgent(agent, llm);
  const system = registry.systemPrompt(agent, { toolsAvailable: available, toolsMissing: missing });
  const memories = memory.search({ actor: agent.id, query: instructions, missionId, limit: 6 });
  const inbox = missionId ? bus.inbox(missionId, agent.id).slice(-15) : [];
  const messages = [{ role: 'user', content: taskPrompt({ instructions, context, memories, inbox, missionRequest }) }];
  const ctx = { agent, missionId, taskId, depth, signal };
  const meta = { missionId, agentId: agent.id };

  registry.setStatus(agent.id, 'ocupado', { missionId, taskId });
  bus.event('agent_start', { agentId: agent.id, missionId, taskId, purpose });
  let nudged = false;
  let lastText = '';
  try {
    for (let step = 1; step <= maxSteps; step++) {
      if (signal?.aborted) throw new AgentRunError('cancelado');
      const res = await llm.chat({ system, messages, tools: defs, webTools, purpose, meta, signal });
      captureServerTools(sys, ctx, res.content);
      messages.push({ role: 'assistant', content: res.content });
      const text = textOf(res.content);
      if (text) { lastText = text; bus.event('agent_thought', { agentId: agent.id, missionId, taskId, text: clip(text, 600) }); }

      if (res.stop_reason === 'refusal') throw new AgentRunError(`o modelo recusou (${res.stop_details?.category || 'sem categoria'})`);
      if (res.stop_reason === 'pause_turn') continue;

      const uses = res.content.filter((b) => b.type === 'tool_use');
      if (!uses.length) {
        if (res.stop_reason === 'max_tokens') { messages.push({ role: 'user', content: 'A resposta foi cortada por tamanho. Grave o conteúdo longo em arquivo com write_file e finalize com submit_result.' }); continue; }
        if (!nudged) { nudged = true; messages.push({ role: 'user', content: 'Finalize agora chamando submit_result com o resultado, a confiança, fatos, hipóteses, fontes e pendências.' }); continue; }
        return { summary: clip(lastText, 300), output: lastText, confidence: null, facts: [], hypotheses: [], sources: [], files: [], open_issues: ['O agente não declarou confiança nem separou fatos de hipóteses.'], steps: step };
      }

      bus.event('agent_tools', { agentId: agent.id, missionId, taskId, tools: uses.map((u) => u.name) });
      let final = null;
      const results = await Promise.all(uses.map(async (u) => {
        if (u.name === 'submit_result') {
          const r = await tools.execute('submit_result', u.input, ctx);
          if (r.ok) final = u.input;
          return { type: 'tool_result', tool_use_id: u.id, content: r.content, is_error: r.isError };
        }
        const r = await tools.execute(u.name, u.input, ctx);
        return { type: 'tool_result', tool_use_id: u.id, content: r.content, is_error: r.isError };
      }));
      if (final) return { facts: [], hypotheses: [], sources: [], files: [], open_issues: [], ...final, steps: step };
      messages.push({ role: 'user', content: results });
    }
    return {
      summary: clip(lastText || 'Limite de passos atingido sem resultado final.', 300), output: lastText, confidence: 0.2,
      facts: [], hypotheses: [], sources: [], files: [], open_issues: [`Limite de ${maxSteps} passos atingido antes de concluir.`], steps: maxSteps,
    };
  } finally {
    registry.setStatus(agent.id, 'disponivel');
    bus.event('agent_end', { agentId: agent.id, missionId, taskId });
  }
}
