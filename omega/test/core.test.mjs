// Testes do OMEGA. Usam um modelo ROTEIRIZADO (test/helpers.mjs) para exercitar a
// orquestração, ferramentas, memória, debate e factory sem chamadas reais de IA.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildCatalog } from '../src/agents/catalog.mjs';
import { checkPlan } from '../src/core/omega-core.mjs';
import { createServer } from '../src/server.mjs';
import { createSystem } from '../src/system.mjs';
import { loadConfig } from '../src/config.mjs';
import { validate, parseJsonLoose } from '../src/util/schema.mjs';
import { call, firstUser, isFirstTurn, jsonText, makeSystem, speaker, submit, text, tools } from './helpers.mjs';

const plan = (tasks, extra = {}) => jsonText({
  title: 'Missão de teste', intent: 'testar', complexity: 'moderada', tasks,
  review: { needed: false, reviewers: [], focus: '' }, debate: { needed: false, topic: '', proposers: [] }, ...extra,
});
const finalJson = (confidence = 0.8) => jsonText({ answer_markdown: '# Resposta final', confidence, contradictions: [], open_issues: [], lesson: '' });
const isPlan = (a) => !!a.jsonSchema?.properties?.tasks;
const isFinal = (a) => !!a.jsonSchema?.properties?.answer_markdown;
const isReview = (a) => !!a.jsonSchema?.properties?.approved;
const isVerdict = (a) => !!a.jsonSchema?.properties?.winner;
const ctx = (sys, agentId, missionId = 'mis_teste') => ({ agent: sys.registry.get(agentId), missionId, taskId: null });

test('catálogo: 69 especialistas + OMEGA CORE + crítico, ids e nomes únicos, ferramentas existentes', async () => {
  const cat = buildCatalog();
  assert.equal(cat.length, 71);
  assert.equal(new Set(cat.map((a) => a.id)).size, 71);
  assert.equal(new Set(cat.map((a) => a.name)).size, 71);
  const { sys } = await makeSystem(async () => text('x'));
  for (const a of cat) {
    for (const t of a.tools) assert.ok(sys.tools.has(t), `${a.id} usa ferramenta inexistente ${t}`);
    for (const k of ['name', 'role', 'emoji', 'description', 'experience', 'method']) assert.ok(a[k], `${a.id} sem ${k}`);
    assert.ok(a.goals.length && a.limitations.length);
  }
});

test('schema: valida tipos, obrigatórios, enum e campos extras', () => {
  const s = { type: 'object', additionalProperties: false, required: ['a'], properties: { a: { type: 'string', enum: ['x'] }, n: { type: 'integer', maximum: 3 } } };
  assert.deepEqual(validate(s, { a: 'x' }), []);
  assert.equal(validate(s, { a: 'y', n: 5, z: 1 }).length, 3);
  assert.equal(validate(s, {}).length, 1);
  assert.deepEqual(parseJsonLoose('texto ```json\n{"a":1}\n``` fim'), { a: 1 });
});

test('memória: busca FTS, permissões de leitura e escrita por escopo', async () => {
  const { sys } = await makeSystem(async () => text('x'));
  const mem = sys.memory;
  mem.save({ actor: 'humano', scope: 'usuario', kind: 'preferencia', content: 'O usuário prefere TypeScript e respostas em português.' });
  mem.save({ actor: 'python-specialist', scope: 'agente:python-specialist', kind: 'aprendizado', content: 'pandas é lento para arquivos enormes; usar polars.' });
  assert.throws(() => mem.save({ actor: 'python-specialist', scope: 'global', kind: 'fato', content: 'x' }), /sem permissão/);
  assert.throws(() => mem.save({ actor: 'writer', scope: 'agente:python-specialist', kind: 'fato', content: 'x' }), /sem permissão/);
  assert.equal(mem.search({ actor: 'writer', query: 'typescript' }).length, 1);
  assert.equal(mem.search({ actor: 'writer', query: 'polars pandas' }).length, 0, 'não lê a memória de outro agente');
  assert.equal(mem.search({ actor: 'python-specialist', query: 'polars' }).length, 1);
  assert.equal(mem.search({ actor: 'humano', query: 'polars' }).length, 1, 'humano vê tudo');
});

test('ferramentas: permissão, validação, workspace isolado, versões e não configuradas', async () => {
  const { sys } = await makeSystem(async () => text('x'));
  const T = sys.tools;
  const dev = ctx(sys, 'python-specialist');
  let r = await T.execute('write_file', { path: 'src/a.py', content: 'print(1)' }, dev);
  assert.ok(r.ok);
  r = await T.execute('write_file', { path: 'src/a.py', content: 'print(2)' }, dev);
  const files = await T.execute('list_files', {}, dev);
  assert.match(files.content, /src\/a\.py/);
  const hist = fs.readdirSync(path.join(sys.cfg.workspaceDir, 'mis_teste', '.omega-history', 'src'));
  assert.equal(hist.length, 1, 'versão anterior guardada');
  r = await T.execute('read_file', { path: '../../etc/passwd' }, dev);
  assert.ok(r.isError); assert.match(r.content, /fora do workspace/);
  r = await T.execute('write_file', { path: 'x' }, dev);
  assert.match(r.content, /Entrada inválida/);
  r = await T.execute('run_code', { language: 'python', code: '1' }, ctx(sys, 'writer'));
  assert.match(r.content, /permissão/);
  r = await T.execute('search_web', { query: 'x' }, ctx(sys, 'web-researcher'));
  assert.match(r.content, /indisponível neste ambiente/);
  r = await T.execute('fetch_url', { url: 'http://127.0.0.1:4747/api/state' }, ctx(sys, 'web-researcher'));
  assert.match(r.content, /interno bloqueado/);
  const calls = sys.db.prepare('SELECT status, COUNT(*) n FROM tool_calls GROUP BY status').all();
  assert.ok(calls.find((c) => c.status === 'nao_configurada'));
});

test('aprovação humana: ação para até alguém aprovar ou negar', async () => {
  const { sys } = await makeSystem(async () => text('x'));
  const dev = ctx(sys, 'python-specialist');
  await sys.tools.execute('write_file', { path: 'velho.txt', content: 'x' }, dev);
  const p = sys.tools.execute('delete_file', { path: 'velho.txt', reason: 'limpeza' }, dev);
  await new Promise((r) => setTimeout(r, 20));
  const [pend] = sys.approvals.list({ status: 'pendente' });
  assert.equal(pend.tool, 'delete_file');
  sys.approvals.decide(pend.id, false, 'não');
  const r = await p;
  assert.ok(r.isError); assert.match(r.content, /não autorizada/);
  assert.ok(fs.existsSync(path.join(sys.cfg.workspaceDir, 'mis_teste', 'velho.txt')));

  const p2 = sys.tools.execute('run_code', { language: 'node', code: 'console.log(6*7)' }, dev);
  await new Promise((r) => setTimeout(r, 20));
  sys.approvals.decide(sys.approvals.list({ status: 'pendente' })[0].id, true);
  const r2 = await p2;
  assert.ok(r2.ok); assert.match(r2.content, /42/);
});

test('plano: valida agentes, dependências e ciclos', async () => {
  const { sys } = await makeSystem(async () => text('x'));
  const base = { review: { needed: false, reviewers: [], focus: '' }, debate: { needed: false, topic: '', proposers: [] } };
  const errs = checkPlan({ ...base, tasks: [
    { key: 'a', agent_id: 'nao-existe', title: '', instructions: '', depends_on: ['b'] },
    { key: 'b', agent_id: 'writer', title: '', instructions: '', depends_on: ['a'] },
    { key: 'c', agent_id: 'writer', title: '', instructions: '', depends_on: ['z'] }] }, { registry: sys.registry, maxTasks: 10 });
  assert.ok(errs.some((e) => /inexistente: nao-existe/.test(e)));
  assert.ok(errs.some((e) => /ciclo/.test(e)));
  assert.ok(errs.some((e) => /z, que não existe/.test(e)));
});

test('orquestração: paralelismo, dependências com contexto, ferramentas, consolidação e memória', async () => {
  let running = 0; let maxRunning = 0;
  const seen = {};
  const { sys } = await makeSystem(async (a) => {
    if (isPlan(a)) return plan([
      { key: 't1', agent_id: 'web-researcher', title: 'Pesquisa', instructions: 'pesquise X', depends_on: [] },
      { key: 't2', agent_id: 'python-specialist', title: 'Código', instructions: 'calcule Y', depends_on: [] },
      { key: 't3', agent_id: 'technical-writer', title: 'Documento', instructions: 'documente', depends_on: ['t1', 't2'] }]);
    if (isFinal(a)) return finalJson(0.9);
    const who = speaker(a);
    if (isFirstTurn(a)) {
      seen[who] = firstUser(a);
      running += 1; maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 40));
      running -= 1;
      if (who === 'Pythia') return tools(call('write_file', { path: 'calc.py', content: 'print(42)' }));
    }
    return submit(`RESULTADO-${who}`, { files: who === 'Pythia' ? ['calc.py'] : [] });
  });
  const m = sys.core.createMission('Faça uma pesquisa, um cálculo e um documento');
  await m.done;
  const r = sys.core.getMission(m.id);
  assert.equal(r.status, 'concluida', r.error);
  assert.deepEqual(r.tasks.map((t) => t.status), ['concluida', 'concluida', 'concluida']);
  assert.equal(maxRunning, 2, 't1 e t2 rodaram em paralelo');
  assert.match(seen.Docs, /RESULTADO-Atlas/); assert.match(seen.Docs, /RESULTADO-Pythia/);
  assert.doesNotMatch(seen.Atlas, /RESULTADO-Pythia/, 't1 não depende de t2');
  assert.equal(r.result.confidence, 0.9);
  assert.ok(r.messages.some((x) => x.kind === 'descoberta' && x.from_agent === 'python-specialist'));
  assert.ok(r.tool_calls.some((c) => c.tool === 'write_file' && c.status === 'ok'));
  assert.equal(sys.memory.search({ actor: 'humano', query: 'Missão de teste', kind: 'projeto' }).length, 1, 'missão vira memória de longo prazo');
});

test('falha de tarefa: tentativa extra, dependentes seguem com a lacuna, confiança limitada', async () => {
  const { sys } = await makeSystem(async (a) => {
    if (isPlan(a)) return plan([
      { key: 't1', agent_id: 'data-collector', title: 'Coleta', instructions: 'colete', depends_on: [] },
      { key: 't2', agent_id: 'data-scientist', title: 'Análise', instructions: 'analise', depends_on: ['t1'] }]);
    if (isFinal(a)) return finalJson(0.95);
    if (speaker(a) === 'Harvest') throw new Error('falha simulada do modelo');
    return submit(firstUser(a).includes('falhou') ? 'analisei com lacuna' : 'sem aviso');
  });
  const m = sys.core.createMission('colete e analise');
  await m.done;
  const r = sys.core.getMission(m.id);
  assert.equal(r.status, 'concluida');
  const [t1, t2] = r.tasks;
  assert.equal(t1.status, 'falhou'); assert.equal(t1.attempts, 2);
  assert.equal(t2.output.output, 'analisei com lacuna');
  assert.ok(r.result.confidence <= 0.5);
  assert.ok(r.result.open_issues.some((x) => /t1/.test(x)));
});

test('revisão cruzada: problema apontado vira correção feita pelo autor', async () => {
  let corrected = false;
  const { sys } = await makeSystem(async (a) => {
    if (isPlan(a)) return plan([{ key: 't1', agent_id: 'backend-developer', title: 'API', instructions: 'crie a API', depends_on: [] }],
      { review: { needed: true, reviewers: ['qa-engineer'], focus: 'bugs' } });
    if (isReview(a)) return jsonText({ approved: false, issues: [{ task_key: 't1', severity: 'alta', description: 'sem validação de entrada', suggestion: 'validar' }] });
    if (isFinal(a)) return finalJson();
    if (speaker(a) === 'Sentinel') return submit('t1 não valida a entrada (alta)');
    if (firstUser(a).includes('Corrija')) { corrected = true; return submit('API com validação'); }
    return submit('API v1');
  }, { orchestrator: { reviewRounds: 1 } });
  const m = sys.core.createMission('crie uma API');
  await m.done;
  const r = sys.core.getMission(m.id);
  assert.ok(corrected);
  assert.deepEqual(r.tasks.map((t) => t.kind), ['trabalho', 'revisao', 'correcao']);
  assert.ok(r.messages.some((x) => x.kind === 'revisao' && x.from_agent === 'qa-engineer'));
});

test('debate: propostas, crítica, verificação, juiz e limite de rodadas', async () => {
  let verdicts = 0;
  const { sys } = await makeSystem(async (a) => {
    if (isPlan(a)) return plan([{ key: 't1', agent_id: 'software-architect', title: 'Contexto', instructions: 'levante requisitos', depends_on: [] }],
      { debate: { needed: true, topic: 'SQL ou NoSQL?', proposers: ['backend-developer', 'data-scientist'] } });
    if (isVerdict(a)) { verdicts += 1; return jsonText({ decision: 'nova_rodada', winner: 'backend-developer', rationale: 'r', scores: [{ proposer: 'backend-developer', quality: 8, feasibility: 8, evidence: 6 }], must_address: ['custo'] }); }
    if (isFinal(a)) return finalJson();
    return submit(`posição de ${speaker(a)}`);
  }, { debate: { maxRounds: 2, proposers: 2 } });
  const m = sys.core.createMission('escolha o banco');
  await m.done;
  const r = sys.core.getMission(m.id);
  assert.equal(r.status, 'concluida', r.error);
  assert.equal(verdicts, 2, 'para no limite mesmo se o juiz pedir mais');
  const [d] = r.debates;
  assert.equal(d.rounds.length, 2); assert.equal(d.verdict.decision, 'decidir');
  assert.match(d.rounds[0].critique, /Nêmesis/); assert.match(d.rounds[0].verification, /Veritas/);
});

test('colaboração: consulta síncrona entre agentes (com limite) e repasse de tarefa', async () => {
  const { sys } = await makeSystem(async (a) => {
    if (isPlan(a)) return plan([{ key: 't1', agent_id: 'writer', title: 'Artigo', instructions: 'escreva', depends_on: [] }]);
    if (isFinal(a)) return finalJson();
    const who = speaker(a);
    if (who === 'Quill' && isFirstTurn(a)) return tools(call('request_help', { agent_id: 'fact-checker', question: 'A água ferve a 100 °C ao nível do mar?' }), call('handoff_task', { agent_id: 'translator', title: 'Traduzir', instructions: 'traduza para inglês' }));
    if (who === 'Veritas') return submit('Confirmado: 100 °C a 1 atm.');
    return submit(`ok ${who}`);
  });
  const m = sys.core.createMission('escreva e traduza');
  await m.done;
  const r = sys.core.getMission(m.id);
  assert.ok(r.messages.some((x) => x.kind === 'ajuda' && x.to_agent === 'fact-checker'));
  assert.ok(r.messages.some((x) => x.kind === 'resposta' && x.from_agent === 'fact-checker' && /Confirmado/.test(x.content)));
  const h = r.tasks.find((t) => t.agent_id === 'translator');
  assert.ok(h && h.status === 'concluida' && h.depends_on[0] === 't1');
  await assert.rejects(sys.core.consult({ from: 'writer', to: 'editor', question: 'x', depth: 2 }), /limite de consultas/);
});

test('cancelamento e falta de modelo são relatados, não inventados', async () => {
  const { sys } = await makeSystem(async (a) => {
    if (isPlan(a)) return plan([{ key: 't1', agent_id: 'writer', title: 'Lento', instructions: 'x', depends_on: [] }]);
    await new Promise((r) => setTimeout(r, 200));
    return submit('tarde demais');
  });
  const m = sys.core.createMission('algo lento');
  await new Promise((r) => setTimeout(r, 50));
  sys.core.cancel(m.id);
  await m.done;
  assert.equal(sys.core.getMission(m.id).status, 'cancelada');

  const dir = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'omega-none-'));
  const cfg = loadConfig({ llm: { provider: 'none' } });
  cfg.dataDir = dir; cfg.workspaceDir = path.join(dir, 'ws');
  const sys2 = await createSystem(cfg, { dbFile: path.join(dir, 'o.db') });
  const m2 = sys2.core.createMission('qualquer coisa');
  await m2.done;
  const r2 = sys2.core.getMission(m2.id);
  assert.equal(r2.status, 'falhou'); assert.match(r2.error, /Nenhum modelo de IA configurado/);
});

test('Agent Factory: projeta, testa, publica; rejeita especificação inválida', async () => {
  const { sys } = await makeSystem(async (a) => {
    if (a.jsonSchema?.properties?.test_prompt) return jsonText({ id: 'accessibility-auditor', name: 'Lumen', role: 'Accessibility Auditor', emoji: '♿', department: 'visual', description: 'Audita acessibilidade WCAG 2.2 e propõe correções.', tools: ['read_file', 'write_file', 'fetch_url'], goals: ['Páginas acessíveis'], limitations: ['Não certifica conformidade legal'], method: 'Inspecionar → listar falhas → corrigir', instructions: 'Use os critérios WCAG 2.2.', test_prompt: 'Audite <img src=a.png>', success_criteria: ['Aponta falta de alt'] });
    if (a.jsonSchema?.properties?.passed) return jsonText({ passed: true, score: 8, notes: 'apontou o alt ausente' });
    return submit('Falta o atributo alt (WCAG 1.1.1).', { facts: ['img sem alt'] });
  });
  const r = await sys.factory.create({ description: 'especialista em acessibilidade' });
  assert.equal(r.report.passed, true);
  const a = sys.registry.get('accessibility-auditor');
  assert.ok(a.enabled); assert.equal(a.test_status, 'aprovado');
  assert.ok(sys.registry.directory().includes('accessibility-auditor'), 'entra no catálogo do OMEGA CORE');
  await assert.rejects(sys.factory.create({ spec: { id: 'x', name: 'X', role: 'r', emoji: '🤖', department: 'ia', description: 'curta', tools: ['teleporte'], goals: [], limitations: [], method: 'm' }, runTest: false }), /ferramentas inexistentes: teleporte/);
  await assert.rejects(sys.factory.create({ spec: { id: 'writer', name: 'W', role: 'r', emoji: '🤖', department: 'ia', description: 'descrição longa o bastante', tools: [], goals: [], limitations: [], method: 'm' }, runTest: false }), /catálogo/);
});

test('API HTTP: estado, missões, memória, ferramentas e token', async () => {
  const { sys } = await makeSystem(async () => text('x'));
  sys.cfg.token = 'segredo';
  const server = createServer(sys).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const H = { authorization: 'Bearer segredo', 'content-type': 'application/json' };
  try {
    assert.equal((await fetch(`${base}/api/state`)).status, 401);
    const st = await (await fetch(`${base}/api/state`, { headers: H })).json();
    assert.equal(st.agents.length, 71);
    const mem = await (await fetch(`${base}/api/memory`, { method: 'POST', headers: H, body: JSON.stringify({ content: 'gosto de jogos', kind: 'preferencia' }) })).json();
    assert.equal(mem.scope, 'usuario');
    const found = await (await fetch(`${base}/api/memory?q=jogos`, { headers: H })).json();
    assert.equal(found.length, 1);
    const tl = await (await fetch(`${base}/api/tools`, { headers: H })).json();
    assert.ok(tl.find((t) => t.name === 'transcribe_audio').status === 'planejada');
    assert.equal((await fetch(`${base}/api/missions/nada`, { headers: H })).status, 404);
    assert.equal((await fetch(`${base}/`)).status, 200, 'painel é servido');
  } finally { server.close(); }
});
