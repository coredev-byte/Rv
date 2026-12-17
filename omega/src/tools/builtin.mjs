// Ferramentas nativas do OMEGA. Todas trabalham dentro do workspace da missão
// (workspace/<id-da-missão>/) e nenhuma finge resultado: sem configuração, avisam.
import { execFile, spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { run as dbRun } from '../db/db.mjs';
import { clip, newId, now } from '../util/ids.mjs';

const S = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, required, properties });
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });

// ---------- workspace ----------
export function workspaceFor(cfg, ctx) {
  const id = ctx.missionId || `avulso-${ctx.agent.id}`;
  const dir = path.join(cfg.workspaceDir, id);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function safePath(base, rel = '.') {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new Error('caminho inválido');
  const target = path.resolve(base, rel);
  const baseReal = fs.realpathSync(base);
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error('caminho fora do workspace da missão');
  // Segue links simbólicos do que já existe para não escapar do workspace.
  let probe = target;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const real = fs.realpathSync(probe);
  if (real !== baseReal && !real.startsWith(baseReal + path.sep)) throw new Error('caminho fora do workspace da missão');
  return target;
}

function walk(dir, base, out = [], depth = 0) {
  if (depth > 6 || out.length > 500) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.omega-history' || e.name === '.git' || e.name === '.omega-run') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out, depth + 1);
    else out.push({ path: path.relative(base, p).split(path.sep).join('/'), bytes: fs.statSync(p).size });
  }
  return out;
}

// ---------- rede: bloqueia endereços internos (proteção contra SSRF) ----------
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:127.') || v.startsWith('::ffff:10.') || v.startsWith('::ffff:192.168.');
}

export async function assertPublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error('URL inválida'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('só http/https');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('endereço interno bloqueado');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (addrs.some((a) => privateIp(a.address))) throw new Error('endereço interno bloqueado');
  return u;
}

function htmlToText(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').trim();
  const text = html
    .replace(/<(script|style|noscript|svg|nav|footer)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
  return { title, text };
}

export function recordSource(db, ctx, url, title, via) {
  dbRun(db, 'INSERT INTO sources(id, mission_id, task_id, agent_id, url, title, via, retrieved_at) VALUES (?,?,?,?,?,?,?,?)',
    newId('src'), ctx.missionId || null, ctx.taskId || null, ctx.agent?.id || null, url, title || null, via, now());
}

function execFileP(cmd, args, opts) {
  return new Promise((resolve) => {
    execFile(cmd, args, { ...opts, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

function runProcess(cmd, args, { cwd, timeoutMs, env }) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env, windowsHide: true });
    let out = ''; let errOut = ''; let killed = false;
    const cap = (s, d) => (s.length < 60000 ? s + d : s);
    p.stdout.on('data', (d) => { out = cap(out, d.toString()); });
    p.stderr.on('data', (d) => { errOut = cap(errOut, d.toString()); });
    const timer = setTimeout(() => { killed = true; p.kill('SIGKILL'); }, timeoutMs);
    p.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: `não foi possível iniciar "${cmd}": ${e.message}`, killed }); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err: errOut, killed }); });
  });
}

// ---------- registro ----------
export function registerBuiltins(reg, sys) {
  const { cfg, db } = sys;
  const ws = (ctx) => workspaceFor(cfg, ctx);

  reg.register({
    name: 'list_files', category: 'arquivos',
    description: 'Lista os arquivos do workspace da missão (compartilhado entre os agentes da missão).',
    docs: 'Mostra caminho relativo e tamanho. Pastas internas (.git, histórico) ficam ocultas.',
    input_schema: S({ path: str('Subpasta (opcional, padrão: raiz do workspace)') }, []),
    run: async ({ path: p = '.' }, ctx) => {
      const base = ws(ctx); const dir = safePath(base, p);
      if (!fs.existsSync(dir)) return 'Pasta vazia ou inexistente.';
      const files = walk(dir, base);
      return files.length ? files.map((f) => `${f.path} (${f.bytes} bytes)`).join('\n') : 'Nenhum arquivo ainda.';
    },
  });

  reg.register({
    name: 'read_file', category: 'arquivos',
    description: 'Lê um arquivo de texto do workspace da missão.',
    input_schema: S({ path: str('Caminho relativo ao workspace'), max_chars: { type: 'integer', minimum: 100, maximum: 200000 } }, ['path']),
    run: async ({ path: p, max_chars = 40000 }, ctx) => {
      const f = safePath(ws(ctx), p);
      if (!fs.existsSync(f)) throw new Error(`arquivo não existe: ${p}`);
      const buf = fs.readFileSync(f);
      if (buf.includes(0)) return `Arquivo binário (${buf.length} bytes); não dá para ler como texto.`;
      return clip(buf.toString('utf8'), max_chars);
    },
  });

  reg.register({
    name: 'write_file', category: 'arquivos',
    description: 'Cria ou altera um arquivo de texto no workspace da missão. Ao sobrescrever, a versão anterior é guardada em .omega-history.',
    docs: 'Controle de versões: toda sobrescrita guarda a versão anterior com data. Arquivos ficam em workspace/<missão>/.',
    input_schema: S({ path: str('Caminho relativo ao workspace'), content: str('Conteúdo completo'), mode: { type: 'string', enum: ['overwrite', 'append'] } }, ['path', 'content']),
    run: async ({ path: p, content, mode = 'overwrite' }, ctx) => {
      const base = ws(ctx); const f = safePath(base, p);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (fs.existsSync(f) && mode === 'overwrite') {
        const hist = safePath(base, path.join('.omega-history', `${p}.${Date.now()}`));
        fs.mkdirSync(path.dirname(hist), { recursive: true });
        fs.copyFileSync(f, hist);
      }
      if (mode === 'append') fs.appendFileSync(f, content); else fs.writeFileSync(f, content);
      sys.bus.event('file', { missionId: ctx.missionId, path: p, agentId: ctx.agent.id });
      return `Arquivo salvo: ${p} (${Buffer.byteLength(content)} bytes).`;
    },
  });

  reg.register({
    name: 'delete_file', category: 'arquivos', risk: 'alto', approvalNote: 'sempre',
    description: 'Apaga um arquivo do workspace. Exige aprovação humana.',
    input_schema: S({ path: str('Caminho relativo'), reason: str('Por que apagar') }),
    requiresApproval: ({ path: p, reason }) => `apagar "${p}": ${reason}`,
    run: async ({ path: p }, ctx) => {
      const f = safePath(ws(ctx), p);
      if (!fs.existsSync(f)) throw new Error('arquivo não existe');
      fs.rmSync(f);
      return `Apagado: ${p}`;
    },
  });

  reg.register({
    name: 'run_code', category: 'execução', risk: 'alto', timeoutMs: 180000,
    approvalNote: 'modo processo: sim (configurável); modo docker: não',
    description: 'Executa um programa Python ou JavaScript (Node) dentro do workspace da missão e devolve a saída. Use para cálculos, testes, geração de dados e protótipos.',
    docs: 'Modo "process": roda no computador com o ambiente limpo (sem chaves), pasta = workspace da missão, tempo limite; pede aprovação humana por padrão. Modo "docker": container sem rede, 512 MB, 1 CPU — isolamento real. Configure em omega.config.json → tools.runCode.',
    input_schema: S({ language: { type: 'string', enum: ['python', 'node'] }, code: str('Código completo'), timeout_s: { type: 'integer', minimum: 1, maximum: 120 } }, ['language', 'code']),
    configured: (c) => (['process', 'docker'].includes(c.tools.runCode.mode) ? true : 'tools.runCode.mode deve ser "process" ou "docker"'),
    requiresApproval: ({ language, code }, ctx, c) => (c.tools.runCode.mode === 'process' && c.tools.runCode.requireApproval
      ? `executar ${language} no computador (${code.split('\n').length} linhas)` : false),
    run: async ({ language, code, timeout_s }, ctx) => {
      const base = ws(ctx);
      const rc = cfg.tools.runCode;
      const ext = language === 'python' ? 'py' : 'mjs';
      const file = path.join('.omega-run', `${Date.now()}.${ext}`);
      fs.mkdirSync(path.join(base, '.omega-run'), { recursive: true });
      fs.writeFileSync(path.join(base, file), code);
      const timeoutMs = Math.min((timeout_s || rc.timeoutMs / 1000) * 1000, 120000);
      let cmd; let args;
      if (rc.mode === 'docker') {
        const image = rc.dockerImage[language];
        cmd = 'docker';
        args = ['run', '--rm', '--network', 'none', '--memory', '512m', '--cpus', '1', '-v', `${base}:/work`, '-w', '/work', image, language === 'python' ? 'python' : 'node', file.split(path.sep).join('/')];
      } else {
        cmd = language === 'python' ? (process.platform === 'win32' ? 'python' : 'python3') : process.execPath;
        args = [file];
      }
      const env = { PATH: process.env.PATH, HOME: base, USERPROFILE: base, TEMP: base, TMP: base, LANG: 'C.UTF-8', PYTHONIOENCODING: 'utf-8', SYSTEMROOT: process.env.SYSTEMROOT || '' };
      const r = await runProcess(cmd, args, { cwd: base, timeoutMs, env });
      return [
        `código de saída: ${r.code}${r.killed ? ' (interrompido por tempo)' : ''}`,
        r.out ? `--- stdout ---\n${clip(r.out, 15000)}` : '(sem stdout)',
        r.err ? `--- stderr ---\n${clip(r.err, 8000)}` : '',
      ].filter(Boolean).join('\n');
    },
  });

  reg.register({
    name: 'git', category: 'versões',
    description: 'Controle de versões local do workspace da missão: init, status, diff, log, commit. Não faz push (publicar exige humano).',
    input_schema: S({ action: { type: 'string', enum: ['init', 'status', 'diff', 'log', 'commit'] }, message: str('Mensagem do commit') }, ['action']),
    configured: () => true,
    run: async ({ action, message }, ctx) => {
      const base = ws(ctx);
      const g = (...a) => execFileP('git', ['-c', 'user.name=OMEGA', '-c', `user.email=omega@localhost`, ...a], { cwd: base });
      if (action !== 'init' && !fs.existsSync(path.join(base, '.git'))) await g('init', '-q');
      let r;
      if (action === 'init') r = await g('init', '-q');
      else if (action === 'status') r = await g('status', '--short');
      else if (action === 'diff') r = await g('diff', '--stat', 'HEAD');
      else if (action === 'log') r = await g('log', '--oneline', '-20');
      else {
        if (!message) throw new Error('commit precisa de message');
        await g('add', '-A', '--', '.', ':!.omega-run', ':!.omega-history');
        r = await g('commit', '-q', '-m', `[${ctx.agent.id}] ${message}`);
      }
      if (r.err && !/nothing to commit|does not have any commits/.test(r.stdout + r.stderr)) throw new Error(r.stderr || r.err.message);
      return (r.stdout || r.stderr || 'ok').trim() || 'ok';
    },
  });

  reg.register({
    name: 'sql', category: 'dados',
    description: 'Consulta SQL (SQLite) no banco de dados da missão (data.sqlite no workspace). Comandos que apagam ou alteram estrutura pedem aprovação.',
    input_schema: S({ query: str('Um comando SQL') }),
    requiresApproval: ({ query }) => (/\b(drop|delete|truncate|alter)\b/i.test(query) ? `SQL destrutivo: ${query.slice(0, 120)}` : false),
    run: async ({ query }, ctx) => {
      const sdb = new DatabaseSync(path.join(ws(ctx), 'data.sqlite'));
      try {
        if (/^\s*(select|with|pragma)\b/i.test(query)) {
          const rows = sdb.prepare(query).all();
          return rows.length ? JSON.stringify(rows.slice(0, 200), null, 1) + (rows.length > 200 ? `\n… ${rows.length} linhas no total` : '') : '0 linhas';
        }
        sdb.exec(query);
        return 'ok';
      } finally { sdb.close(); }
    },
  });

  reg.register({
    name: 'search_web', category: 'internet',
    description: 'Pesquisa na internet e devolve resultados (título, URL, trecho). Leia as páginas importantes com fetch_url antes de afirmar algo.',
    docs: 'Usa Tavily (TAVILY_API_KEY) ou Brave Search (BRAVE_API_KEY). Com o Claude como modelo, os agentes usam a busca nativa do Claude e esta ferramenta nem é necessária.',
    input_schema: S({ query: str('Consulta'), max_results: { type: 'integer', minimum: 1, maximum: 10 } }, ['query']),
    configured: (c) => (c.secrets.tavily || c.secrets.brave ? true : 'sem TAVILY_API_KEY nem BRAVE_API_KEY no .env'),
    timeoutMs: 30000,
    run: async ({ query, max_results = 5 }, ctx) => {
      let results;
      if (cfg.secrets.tavily) {
        const r = await fetch('https://api.tavily.com/search', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.secrets.tavily}` }, body: JSON.stringify({ query, max_results }) });
        if (!r.ok) throw new Error(`Tavily respondeu ${r.status}`);
        results = (await r.json()).results.map((x) => ({ title: x.title, url: x.url, snippet: x.content }));
      } else {
        const r = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${max_results}`, { headers: { accept: 'application/json', 'x-subscription-token': cfg.secrets.brave } });
        if (!r.ok) throw new Error(`Brave Search respondeu ${r.status}`);
        results = ((await r.json()).web?.results || []).map((x) => ({ title: x.title, url: x.url, snippet: x.description }));
      }
      results.forEach((x) => recordSource(db, ctx, x.url, x.title, 'search_web'));
      return results.length ? results.map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}\n   ${clip(x.snippet || '', 400)}`).join('\n') : 'Nenhum resultado.';
    },
  });

  reg.register({
    name: 'fetch_url', category: 'internet',
    description: 'Baixa uma página pública da web e devolve o texto. A fonte fica registrada na missão.',
    docs: 'Bloqueia endereços internos (localhost, rede privada). Limite de tamanho e tempo configuráveis.',
    input_schema: S({ url: str('URL http(s) pública'), max_chars: { type: 'integer', minimum: 500, maximum: 100000 } }, ['url']),
    timeoutMs: 30000,
    run: async ({ url, max_chars = 20000 }, ctx) => {
      const u = await assertPublicUrl(url);
      const r = await fetch(u, { redirect: 'manual', headers: { 'user-agent': 'OMEGA-agent/0.1 (+local)' }, signal: AbortSignal.timeout(cfg.tools.fetch.timeoutMs) });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) return `Redireciona para ${new URL(r.headers.get('location'), u)} — chame fetch_url de novo com essa URL.`;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const type = r.headers.get('content-type') || '';
      const buf = Buffer.from(await r.arrayBuffer()).subarray(0, cfg.tools.fetch.maxBytes);
      if (!/text|json|xml|javascript/.test(type)) return `Conteúdo ${type} (${buf.length} bytes), não é texto.`;
      const raw = buf.toString('utf8');
      const { title, text } = /html/.test(type) ? htmlToText(raw) : { title: '', text: raw };
      recordSource(db, ctx, u.toString(), title, 'fetch_url');
      return `Título: ${title || '(sem título)'}\nURL: ${u}\n\n${clip(text, max_chars)}`;
    },
  });

  reg.register({
    name: 'http_request', category: 'apis', risk: 'medio', approvalNote: 'métodos que alteram dados (POST, PUT, PATCH, DELETE)',
    description: 'Chama uma API HTTP externa pública. GET é livre; POST/PUT/PATCH/DELETE exigem aprovação humana.',
    input_schema: S({ method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }, url: str('URL'), headers: { type: 'object' }, body: str('Corpo (texto/JSON)') }, ['method', 'url']),
    requiresApproval: ({ method, url }) => (method !== 'GET' ? `${method} ${url}` : false),
    timeoutMs: 30000,
    run: async ({ method, url, headers = {}, body }) => {
      const u = await assertPublicUrl(url);
      const r = await fetch(u, { method, headers, body: method === 'GET' ? undefined : body, redirect: 'manual', signal: AbortSignal.timeout(25000) });
      return `HTTP ${r.status}\n${clip(await r.text(), 20000)}`;
    },
  });

  reg.register({
    name: 'generate_image', category: 'imagem', risk: 'medio',
    description: 'Gera uma imagem a partir de um prompt e salva como PNG no workspace.',
    docs: 'Usa a API de imagens da OpenAI (OPENAI_API_KEY, modelo gpt-image-1). Sem a chave, os agentes visuais entregam SVG/CSS ou especificações.',
    input_schema: S({ prompt: str('Descrição da imagem'), filename: str('Nome do arquivo .png'), size: { type: 'string', enum: ['1024x1024', '1024x1536', '1536x1024'] } }, ['prompt', 'filename']),
    configured: (c) => (c.secrets.openai ? true : 'sem OPENAI_API_KEY no .env'),
    timeoutMs: 180000,
    run: async ({ prompt, filename, size = '1024x1024' }, ctx) => {
      const r = await fetch('https://api.openai.com/v1/images/generations', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.secrets.openai}` }, body: JSON.stringify({ model: 'gpt-image-1', prompt, size, n: 1 }) });
      if (!r.ok) throw new Error(`API de imagens respondeu ${r.status}: ${(await r.text()).slice(0, 200)}`);
      const b64 = (await r.json()).data?.[0]?.b64_json;
      if (!b64) throw new Error('a API não devolveu imagem');
      const name = filename.endsWith('.png') ? filename : `${filename}.png`;
      const f = safePath(ws(ctx), name);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, Buffer.from(b64, 'base64'));
      return `Imagem salva em ${name}.`;
    },
  });

  reg.register({
    name: 'analyze_image', category: 'imagem',
    description: 'Analisa uma imagem do workspace (PNG/JPG/GIF/WEBP) e responde a uma pergunta sobre ela.',
    docs: 'Usa a visão do modelo configurado (Claude, ou um modelo de visão no Ollama como llava/gemma3).',
    input_schema: S({ path: str('Imagem no workspace'), question: str('O que analisar') }),
    configured: () => (sys.llm?.vision ? true : 'o modelo configurado não tem visão'),
    timeoutMs: 180000,
    run: async ({ path: p, question }, ctx) => {
      const f = safePath(ws(ctx), p);
      const ext = path.extname(f).slice(1).toLowerCase().replace('jpg', 'jpeg');
      if (!['png', 'jpeg', 'gif', 'webp'].includes(ext)) throw new Error('formato não suportado');
      const data = fs.readFileSync(f).toString('base64');
      const res = await sys.llm.chat({
        purpose: 'consult', meta: { missionId: ctx.missionId, agentId: ctx.agent.id }, signal: ctx.signal,
        system: 'Descreva só o que está visível na imagem. Se algo for incerto, diga que é incerto.',
        messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: `image/${ext}`, data } }, { type: 'text', text: question }] }],
      });
      return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') || '(sem resposta)';
    },
  });

  reg.register({
    name: 'transcribe_audio', category: 'áudio',
    planned: 'ainda não implementada (ponto de extensão: adicione um provedor de transcrição em src/tools/builtin.mjs)',
    description: 'Transcreve áudio do workspace.',
    input_schema: S({ path: str('Arquivo de áudio') }),
    run: async () => { throw new Error('não implementada'); },
  });

  // ----- memória e comunicação -----
  reg.register({
    name: 'memory_search', category: 'memória',
    description: 'Busca na memória do OMEGA (global, do usuário, a sua e a da missão).',
    input_schema: S({ query: str('O que procurar'), kind: { type: 'string', enum: ['fato', 'decisao', 'preferencia', 'documento', 'pesquisa', 'aprendizado', 'projeto', 'nota'] } }, ['query']),
    run: async ({ query, kind }, ctx) => {
      const rows = sys.memory.search({ actor: ctx.agent.id, query, missionId: ctx.missionId, kind, limit: 8 });
      return rows.length ? rows.map((m) => `[${m.id}] (${m.scope}, ${m.kind}, por ${m.author}) ${clip(m.content, 600)}`).join('\n') : 'Nada encontrado.';
    },
  });

  reg.register({
    name: 'memory_save', category: 'memória',
    description: 'Guarda algo útil na memória: na sua memória de longo prazo (escopo "agente") ou na memória da missão (escopo "missao").',
    input_schema: S({ content: str('O que guardar'), kind: { type: 'string', enum: ['fato', 'decisao', 'documento', 'pesquisa', 'aprendizado', 'nota'] }, scope: { type: 'string', enum: ['agente', 'missao'] }, tags: { type: 'array', items: { type: 'string' } }, source: str('URL ou arquivo de origem') }, ['content', 'kind']),
    run: async ({ content, kind, scope = 'missao', tags = [], source }, ctx) => {
      const sc = scope === 'agente' || !ctx.missionId ? `agente:${ctx.agent.id}` : `missao:${ctx.missionId}`;
      const m = sys.memory.save({ actor: ctx.agent.id, scope: sc, kind, content, tags, source, missionId: ctx.missionId });
      return `Memória salva (${m.id}, ${sc}).`;
    },
  });

  reg.register({
    name: 'send_message', category: 'comunicação',
    description: 'Envia uma mensagem a outro agente da missão (ele vê na próxima vez que trabalhar). Para resposta imediata use request_help.',
    input_schema: S({ to: str('id do agente'), content: str('Mensagem'), kind: { type: 'string', enum: ['direta', 'repasse'] } }, ['to', 'content']),
    run: async ({ to, content, kind = 'direta' }, ctx) => {
      if (!sys.registry.get(to)) throw new Error(`agente "${to}" não existe`);
      sys.bus.send({ missionId: ctx.missionId, from: ctx.agent.id, to, kind, content });
      return `Mensagem enviada para ${to}.`;
    },
  });

  reg.register({
    name: 'share_finding', category: 'comunicação',
    description: 'Publica uma descoberta no mural da missão para toda a equipe (incompatibilidades, decisões, dados importantes).',
    input_schema: S({ content: str('Descoberta') }),
    run: async ({ content }, ctx) => {
      sys.bus.send({ missionId: ctx.missionId, from: ctx.agent.id, kind: 'descoberta', content });
      return 'Publicado no mural da missão.';
    },
  });

  reg.register({
    name: 'request_help', category: 'comunicação', timeoutMs: 15 * 60 * 1000,
    description: 'Consulta outro especialista agora e espera a resposta (ex.: pedir ao fact-checker para verificar algo, ao arquiteto para opinar). Use o id do agente.',
    input_schema: S({ agent_id: str('id do especialista'), question: str('Pergunta completa e autossuficiente') }),
    run: async ({ agent_id, question }, ctx) => sys.core.consult({ from: ctx.agent.id, to: agent_id, question, missionId: ctx.missionId, depth: ctx.depth || 0, signal: ctx.signal }),
  });

  reg.register({
    name: 'handoff_task', category: 'comunicação',
    description: 'Transfere uma parte do trabalho para outro especialista como nova tarefa da missão (ela começa depois que você terminar e recebe o seu resultado).',
    input_schema: S({ agent_id: str('id do especialista'), title: str('Título curto'), instructions: str('Instruções completas') }),
    run: async (input, ctx) => sys.core.handoff({ ...input, from: ctx.agent.id, missionId: ctx.missionId, taskId: ctx.taskId }),
  });

  reg.register({
    name: 'submit_result', category: 'sistema',
    description: 'Entrega o resultado final da sua tarefa. Chame uma única vez, ao terminar.',
    input_schema: S({
      summary: str('Resumo em 1 a 3 frases'),
      output: str('Resultado completo (markdown). Para entregáveis grandes, cite os arquivos.'),
      confidence: { type: 'number', minimum: 0, maximum: 1, description: '0 a 1' },
      facts: { type: 'array', items: { type: 'string' }, description: 'Fatos verificados nesta tarefa (com fonte ou execução)' },
      hypotheses: { type: 'array', items: { type: 'string' }, description: 'Hipóteses, estimativas e opiniões não verificadas' },
      sources: { type: 'array', items: { type: 'string' }, description: 'URLs ou arquivos realmente consultados' },
      files: { type: 'array', items: { type: 'string' }, description: 'Arquivos criados/alterados no workspace' },
      open_issues: { type: 'array', items: { type: 'string' }, description: 'Pendências, riscos e o que não foi possível fazer' },
    }, ['summary', 'output', 'confidence']),
    run: async () => 'Resultado registrado.',
  });
}
