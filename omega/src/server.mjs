// Servidor do OMEGA: API REST + eventos em tempo real (SSE) + painel web (public/).
// Por padrão escuta só em 127.0.0.1. Com OMEGA_TOKEN no .env, a API exige o token.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { all, get, json } from './db/db.mjs';
import { ROOT, loadConfig } from './config.mjs';
import { createSystem } from './system.mjs';
import { DEPARTMENTS } from './agents/catalog.mjs';
import { safePath } from './tools/builtin.mjs';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8' };

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function body(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 2e6) throw new HttpError(413, 'corpo grande demais'); chunks.push(c); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'JSON inválido'); }
}

export function analytics(sys) {
  const db = sys.db;
  return {
    missions: all(db, 'SELECT status, COUNT(*) n FROM missions GROUP BY status'),
    missionsPerDay: all(db, `SELECT substr(created_at,1,10) day, COUNT(*) n, SUM(status='concluida') ok FROM missions GROUP BY day ORDER BY day DESC LIMIT 30`).reverse(),
    agents: all(db, `SELECT agent_id, COUNT(*) tasks, SUM(status='concluida') ok, SUM(status='falhou') failed, AVG(confidence) confidence,
      AVG((julianday(finished_at) - julianday(started_at)) * 86400) seconds FROM tasks WHERE kind != 'revisao' GROUP BY agent_id ORDER BY tasks DESC`),
    tools: all(db, `SELECT tool, COUNT(*) calls, SUM(status='ok') ok, SUM(status='erro') errors, SUM(status='negada') denied, SUM(status='nao_configurada') unconfigured, AVG(duration_ms) ms FROM tool_calls GROUP BY tool ORDER BY calls DESC`),
    llm: all(db, `SELECT provider, model, purpose, COUNT(*) calls, SUM(input_tokens) input_tokens, SUM(output_tokens) output_tokens, AVG(duration_ms) ms, SUM(ok=0) errors FROM llm_usage GROUP BY provider, model, purpose`),
    memory: sys.memory.stats(),
    approvals: all(db, 'SELECT status, COUNT(*) n FROM approvals GROUP BY status'),
  };
}

export function createServer(sys) {
  const { cfg, core, registry, memory, tools, approvals, bus, factory, llm, db } = sys;
  const clients = new Set();
  bus.on('event', (ev) => {
    const line = `data: ${JSON.stringify(ev)}\n\n`;
    for (const res of clients) res.write(line);
  });
  const ping = setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000);
  ping.unref();

  const routes = [];
  const route = (method, pattern, fn) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), fn });

  route('GET', '/api/state', () => ({
    llm: { provider: llm.name, model: llm.model, ready: llm.ready, webTools: llm.webTools, vision: llm.vision },
    agents: registry.list().map(({ id, name, role, emoji, color, department, status, enabled, current }) => ({ id, name, role, emoji, color, department, status, enabled, current })),
    departments: DEPARTMENTS,
    missions: core.listMissions(20),
    approvals: approvals.list({ status: 'pendente' }),
    tools: tools.catalog().map(({ name, status }) => ({ name, status })),
    counts: get(db, `SELECT (SELECT COUNT(*) FROM missions) missions, (SELECT COUNT(*) FROM memories) memories, (SELECT COUNT(*) FROM messages) messages, (SELECT COUNT(*) FROM tool_calls) tool_calls`),
  }));

  route('GET', '/api/agents', () => registry.list());
  route('GET', '/api/agents/:id', ({ id }) => {
    const a = registry.get(id);
    if (!a) throw new HttpError(404, 'agente não encontrado');
    return {
      ...a,
      system_prompt: registry.systemPrompt(a, tools.forAgent(a, llm)),
      tasks: all(db, 'SELECT t.id, t.mission_id, t.key, t.title, t.status, t.confidence, t.kind, t.started_at, t.finished_at, m.title AS mission_title FROM tasks t LEFT JOIN missions m ON m.id = t.mission_id WHERE t.agent_id = ? ORDER BY t.rowid DESC LIMIT 50', id),
      messages: all(db, 'SELECT * FROM messages WHERE from_agent = ? OR to_agent = ? ORDER BY created_at DESC LIMIT 50', id, id),
      memories: memory.list({ scope: `agente:${id}` }),
      tool_calls: all(db, 'SELECT tool, status, created_at, duration_ms, mission_id FROM tool_calls WHERE agent_id = ? ORDER BY created_at DESC LIMIT 50', id),
    };
  });
  route('PATCH', '/api/agents/:id', async ({ id }, req) => {
    const b = await body(req);
    if (b.enabled !== undefined) return registry.setEnabled(id, !!b.enabled);
    throw new HttpError(400, 'nada para alterar (use {"enabled": true|false})');
  });
  route('DELETE', '/api/agents/:id', ({ id }) => ({ deleted: registry.remove(id) }));
  route('POST', '/api/agents/:id/run', async ({ id }, req) => {
    // Conversa direta com um agente (Agent Workspace), fora de missão.
    const b = await body(req);
    if (!b.instructions) throw new HttpError(400, 'informe instructions');
    const a = registry.get(id);
    if (!a?.enabled) throw new HttpError(404, 'agente não encontrado ou desativado');
    const m = core.createMission(`[Direto para ${a.name}] ${b.instructions}`, { debate: 'nao', direct: id, instructions: b.instructions });
    return { mission: m.id };
  });

  route('GET', '/api/factory/departments', () => Object.entries(DEPARTMENTS).map(([id, d]) => ({ id, ...d })));
  route('POST', '/api/factory', async (_, req) => {
    const b = await body(req);
    return factory.create({ description: b.description, spec: b.spec, runTest: b.runTest !== false, testPrompt: b.testPrompt, criteria: b.criteria });
  });

  route('GET', '/api/missions', () => core.listMissions(200));
  route('POST', '/api/missions', async (_, req) => {
    const b = await body(req);
    const m = core.createMission(b.request, { debate: b.debate || 'auto' });
    return { id: m.id, status: m.status };
  });
  route('GET', '/api/missions/:id', ({ id }) => core.getMission(id) || (() => { throw new HttpError(404, 'missão não encontrada'); })());
  route('POST', '/api/missions/:id/cancel', ({ id }) => ({ cancelled: core.cancel(id) }));
  route('GET', '/api/missions/:id/files', ({ id }) => {
    const dir = path.join(cfg.workspaceDir, id);
    if (!fs.existsSync(dir)) return [];
    const out = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (['.git', '.omega-run'].includes(e.name)) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push({ path: path.relative(dir, p).split(path.sep).join('/'), bytes: fs.statSync(p).size, modified: fs.statSync(p).mtime }); } };
    walk(dir);
    return out;
  });
  route('GET', '/api/missions/:id/file', ({ id }, req, url) => {
    const dir = path.join(cfg.workspaceDir, id);
    if (!fs.existsSync(dir)) throw new HttpError(404, 'sem arquivos');
    const f = safePath(dir, url.searchParams.get('path') || '');
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) throw new HttpError(404, 'arquivo não encontrado');
    return { raw: fs.readFileSync(f), type: MIME[path.extname(f)] || 'text/plain; charset=utf-8' };
  });

  route('GET', '/api/messages', (_, req, url) => bus.list({ missionId: url.searchParams.get('mission') || undefined, limit: 300 }));

  route('GET', '/api/memory', (_, req, url) => {
    const q = url.searchParams.get('q');
    const scope = url.searchParams.get('scope') || null;
    const kind = url.searchParams.get('kind') || null;
    return q ? memory.search({ actor: 'humano', query: q, scopes: scope ? [scope] : null, kind, limit: 50 }) : memory.list({ scope, kind });
  });
  route('GET', '/api/memory/stats', () => memory.stats());
  route('POST', '/api/memory', async (_, req) => {
    const b = await body(req);
    return memory.save({ actor: 'humano', scope: b.scope || 'usuario', kind: b.kind || 'nota', content: b.content, tags: b.tags || [], source: b.source || 'painel' });
  });
  route('PATCH', '/api/memory/:id', async ({ id }, req) => memory.update(id, await body(req)));
  route('DELETE', '/api/memory/:id', ({ id }) => ({ deleted: memory.remove(id) }));

  route('GET', '/api/tools', () => tools.catalog());
  route('GET', '/api/approvals', (_, req, url) => approvals.list({ status: url.searchParams.get('status') }));
  route('POST', '/api/approvals/:id', async ({ id }, req) => {
    const b = await body(req);
    if (typeof b.approve !== 'boolean') throw new HttpError(400, 'informe {"approve": true|false}');
    return approvals.decide(id, b.approve, b.note);
  });

  route('GET', '/api/analytics', () => analytics(sys));
  route('GET', '/api/logs', () => all(db, 'SELECT * FROM logs ORDER BY id DESC LIMIT 200'));
  route('GET', '/api/debates/:id', ({ id }) => {
    const d = get(db, 'SELECT * FROM debates WHERE id = ?', id);
    if (!d) throw new HttpError(404, 'debate não encontrado');
    return { ...d, rounds: json(d.rounds, []), verdict: json(d.verdict) };
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    try {
      if (url.pathname.startsWith('/api/')) {
        if (cfg.token && req.headers.authorization !== `Bearer ${cfg.token}` && url.searchParams.get('token') !== cfg.token) throw new HttpError(401, 'token inválido');
        if (url.pathname === '/api/events') {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
          res.write('retry: 3000\n\n');
          clients.add(res);
          req.on('close', () => clients.delete(res));
          return;
        }
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = r.re.exec(url.pathname);
          if (!m) continue;
          const out = await r.fn(m.groups || {}, req, url);
          if (out && out.raw) { res.writeHead(200, { 'content-type': out.type }); return res.end(out.raw); }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify(out ?? null));
        }
        throw new HttpError(404, 'rota não encontrada');
      }
      // arquivos estáticos do painel
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
      const pub = path.join(ROOT, 'public');
      const f = path.resolve(pub, rel);
      if (!f.startsWith(pub) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) throw new HttpError(404, 'não encontrado');
      res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    } catch (e) {
      const status = e.status || (/não encontrad|não existe/.test(e.message) ? 404 : 400);
      if (!res.headersSent) res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message, details: e.details }));
    }
  });
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(ROOT, 'src/server.mjs');
if (isMain) {
  const cfg = loadConfig();
  const sys = await createSystem(cfg);
  const server = createServer(sys);
  server.listen(cfg.port, cfg.host, () => {
    console.log(`\n  Ω OMEGA no ar: http://${cfg.host}:${cfg.port}`);
    console.log(`  modelo: ${sys.llm.ready ? `${sys.llm.name} (${sys.llm.model})` : 'NENHUM — veja o README para configurar'}`);
    console.log(`  agentes: ${sys.registry.list().length} | ferramentas ativas: ${sys.tools.catalog().filter((t) => t.status === 'ativa').length}/${sys.tools.names().length}\n`);
  });
}
