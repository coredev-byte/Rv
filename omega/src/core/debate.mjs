// OMEGA DEBATE: propostas concorrentes → crítica → verificação de evidências →
// julgamento do OMEGA CORE. Termina quando o juiz decide, ou no limite de rodadas.
import { get, json, run } from '../db/db.mjs';
import { runAgent } from '../agents/runtime.mjs';
import { clip, newId, now } from '../util/ids.mjs';

export const VERDICT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['decision', 'winner', 'rationale', 'scores', 'must_address'],
  properties: {
    decision: { type: 'string', enum: ['decidir', 'nova_rodada'] },
    winner: { type: 'string' },
    rationale: { type: 'string' },
    scores: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['proposer', 'quality', 'feasibility', 'evidence'],
        properties: { proposer: { type: 'string' }, quality: { type: 'number' }, feasibility: { type: 'number' }, evidence: { type: 'number' } },
      },
    },
    must_address: { type: 'array', items: { type: 'string' } },
  },
};

export async function runDebate(core, mission, { topic, proposers, signal }) {
  const { registry, bus, llm, cfg } = core.sys;
  const maxRounds = Math.max(1, cfg.debate.maxRounds);
  let ids = [...new Set(proposers)].filter((id) => registry.get(id)?.enabled && id !== 'omega-core');
  if (ids.length < 2) {
    const used = core.latestTasks(mission.id).map((t) => t.agent_id);
    ids = [...new Set([...ids, ...used])].slice(0, Math.max(2, cfg.debate.proposers));
  }
  if (ids.length < 2) return null;
  ids = ids.slice(0, 3);
  const critic = registry.get('critic')?.enabled ? 'critic' : null;
  const verifier = registry.get('fact-checker')?.enabled ? 'fact-checker' : null;
  const debateId = newId('deb');
  run(core.db, 'INSERT INTO debates(id, mission_id, topic, status, created_at) VALUES (?,?,?,?,?)', debateId, mission.id, topic, 'em_andamento', now());
  bus.send({ missionId: mission.id, from: 'omega-core', kind: 'debate', content: `Debate aberto: "${topic}". Propositores: ${ids.join(', ')}. Máximo de ${maxRounds} rodada(s).` });

  const work = core.workSummary(mission.id, 3000);
  const rounds = [];
  let proposals = {};
  let verdict = null;
  const step = async (agentId, instructions, context) => {
    const r = await runAgent(core.sys, { agent: registry.get(agentId), missionId: mission.id, purpose: 'review', maxSteps: 8, instructions, context, missionRequest: mission.request, signal });
    bus.send({ missionId: mission.id, from: agentId, kind: 'debate', content: clip(r.output || r.summary, 3000) });
    return r;
  };

  for (let round = 1; round <= maxRounds; round++) {
    if (signal.aborted) throw new Error('cancelada');
    // 1. propostas (em paralelo)
    const prev = rounds.at(-1);
    const results = await Promise.all(ids.map((id) => step(id,
      round === 1
        ? `DEBATE — rodada 1. Tema: ${topic}\nApresente SUA abordagem: proposta concreta, justificativa, riscos e evidências (com fonte ou execução, quando houver). Seja diferente das outras visões se discordar.`
        : `DEBATE — rodada ${round}. Tema: ${topic}\nRevise sua proposta respondendo às críticas e pontos obrigatórios abaixo. Pode mudar de posição se os argumentos forem melhores.\nPONTOS OBRIGATÓRIOS: ${prev.verdict.must_address.join('; ') || 'nenhum'}`,
      round === 1 ? work : `CRÍTICA:\n${clip(prev.critique, 4000)}\n\nVERIFICAÇÃO:\n${clip(prev.verification, 3000)}\n\nSUA PROPOSTA ANTERIOR:\n${clip(proposals[id], 4000)}`)));
    proposals = Object.fromEntries(ids.map((id, i) => [id, results[i].output || results[i].summary]));
    const block = ids.map((id) => `## Proposta de ${id}\n${clip(proposals[id], 5000)}`).join('\n\n');

    // 2. crítica e 3. verificação (em paralelo)
    const [crit, ver] = await Promise.all([
      critic ? step(critic, `DEBATE — rodada ${round}. Tema: ${topic}\nCritique as propostas: falhas, riscos, premissas fracas, custos ignorados. Diga se alguma tem falha grave.`, block) : null,
      verifier ? step(verifier, `DEBATE — rodada ${round}. Verifique as afirmações factuais das propostas (confirmada, contestada, falsa, inconclusiva), com fonte. Não opine sobre gosto, só sobre evidência.`, block) : null,
    ]);
    const critique = crit ? crit.output || crit.summary : '(sem crítico ativo)';
    const verification = ver ? ver.output || ver.summary : '(sem verificador ativo)';

    // 4. julgamento
    const last = round === maxRounds;
    verdict = await llm.json({
      purpose: 'core', signal, meta: { missionId: mission.id, agentId: 'omega-core' }, schema: VERDICT_SCHEMA,
      system: 'Você é o OMEGA CORE julgando um debate entre especialistas. Julgue por qualidade, viabilidade e evidência; nunca por eloquência. Notas de 0 a 10.',
      prompt: `Tema: ${topic}\n\n${block}\n\n## Crítica\n${clip(critique, 4000)}\n\n## Verificação de evidências\n${clip(verification, 3000)}\n\nIds válidos para winner: ${ids.join(', ')} ou "sintese" (combinação). ${last ? 'Esta é a ÚLTIMA rodada: decision deve ser "decidir".' : 'Use "nova_rodada" só se houver ponto decisivo ainda sem resposta e listado em must_address; senão "decidir".'}`,
    });
    if (last) verdict.decision = 'decidir';
    rounds.push({ round, proposals, critique, verification, verdict });
    run(core.db, 'UPDATE debates SET rounds = ? WHERE id = ?', JSON.stringify(rounds), debateId);
    bus.send({ missionId: mission.id, from: 'omega-core', kind: 'debate', content: `Rodada ${round}: ${verdict.decision === 'decidir' ? `decisão → ${verdict.winner}` : 'nova rodada necessária'}. ${clip(verdict.rationale, 600)}` });
    if (verdict.decision === 'decidir') break;
  }
  run(core.db, 'UPDATE debates SET status = ?, verdict = ? WHERE id = ?', 'encerrado', JSON.stringify(verdict), debateId);
  return { topic, rounds: rounds.length, ...verdict, proposals: Object.fromEntries(Object.entries(proposals).map(([k, v]) => [k, clip(v, 2000)])) };
}

export function getDebate(db, id) {
  const d = get(db, 'SELECT * FROM debates WHERE id = ?', id);
  return d && { ...d, rounds: json(d.rounds, []), verdict: json(d.verdict) };
}
