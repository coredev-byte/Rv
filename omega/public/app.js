// Painel do OMEGA — JavaScript puro, sem build. Rotas por hash (#/…), dados pela API e
// atualizações em tempo real por SSE (/api/events).
const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const TOKEN = new URLSearchParams(location.search).get('token') || localStorage.getItem('omega-token') || '';
if (TOKEN) localStorage.setItem('omega-token', TOKEN);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ago = (iso) => { if (!iso) return ''; const s = (Date.now() - new Date(iso)) / 1000; return s < 60 ? 'agora' : s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h` : new Date(iso).toLocaleDateString('pt-BR'); };
const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
const LABEL = { disponivel: 'disponível', ocupado: 'ocupado', aguardando: 'aguardando', indisponivel: 'indisponível', nao_configurada: 'não configurada', nao_testado: 'não testado', concluida: 'concluída' };
const pill = (s) => `<span class="pill s-${esc(s)}">${esc(LABEL[s] || s)}</span>`;
const conf = (x) => x == null ? '<span class="dim small">confiança não declarada</span>' : `<div class="row small"><div class="conf"><i style="width:${Math.round(x * 100)}%"></i></div>${pct(x)}</div>`;

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'content-type': 'application/json', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}), ...(opts.headers || {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
function toast(msg, ms = 3500) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms); }

// Markdown mínimo e seguro (escapa tudo antes de formatar).
function md(src) {
  const blocks = String(src ?? '').split(/```/);
  return blocks.map((b, i) => {
    if (i % 2) return `<pre>${esc(b.replace(/^\w*\n/, ''))}</pre>`;
    let h = esc(b);
    h = h.replace(/^#{1,4} (.+)$/gm, '<h3>$1</h3>')
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|\n)((?:[-*] .+(?:\n|$))+)/g, (_, pre, list) => `${pre}<ul>${list.trim().split('\n').map((l) => `<li>${l.replace(/^[-*] /, '')}</li>`).join('')}</ul>`);
    return h.split(/\n{2,}/).map((p) => (/^<(h3|ul|pre)/.test(p.trim()) ? p : `<p>${p.replace(/\n/g, '<br>')}</p>`)).join('');
  }).join('');
}

// Avatar gerado: hexágono com a cor do departamento + emoji do agente.
function avatar(a, cls = '') {
  const c = a.color || '#888';
  const seed = [...(a.id || 'x')].reduce((s, ch) => s + ch.charCodeAt(0), 0);
  const rot = seed % 60;
  return `<svg class="avatar ${cls}" viewBox="0 0 100 100" aria-hidden="true">
    <defs><radialGradient id="g-${esc(a.id)}" cx="35%" cy="30%"><stop offset="0" stop-color="${c}" stop-opacity=".55"/><stop offset="1" stop-color="#0b0f16"/></radialGradient></defs>
    <polygon transform="rotate(${rot} 50 50)" points="50,4 90,27 90,73 50,96 10,73 10,27" fill="url(#g-${esc(a.id)})" stroke="${c}" stroke-opacity=".7" stroke-width="2"/>
    <text x="50" y="63" text-anchor="middle" font-size="38">${esc(a.emoji || '🤖')}</text></svg>`;
}

// ---------- estado ----------
const S = { state: null, events: [], agents: [], live: false };
const agentById = (id) => S.state?.agents.find((a) => a.id === id) || { id, name: id, emoji: id === 'humano' ? '🧑' : '🤖', color: '#888' };

async function refreshState() {
  S.state = await api('/api/state');
  const llm = S.state.llm;
  $('#model').innerHTML = llm.ready
    ? `Modelo: <b>${esc(llm.provider)}</b><br><span class="mono small">${esc(llm.model)}</span>${llm.webTools ? '<br><span class="small">busca web nativa ativa</span>' : ''}`
    : '<b style="color:var(--amber)">Nenhum modelo de IA</b><br><span class="small">Veja o README para configurar Claude ou Ollama.</span>';
  const n = S.state.approvals.length;
  $('#apr-badge').hidden = !n; $('#apr-badge').textContent = n;
}

function connect() {
  const es = new EventSource(`/api/events${TOKEN ? `?token=${encodeURIComponent(TOKEN)}` : ''}`);
  es.onopen = () => $('#live').classList.add('on');
  es.onerror = () => $('#live').classList.remove('on');
  es.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    S.events.unshift(ev); S.events.length = Math.min(S.events.length, 200);
    onEvent(ev);
  };
}

let pending = null;
function onEvent(ev) {
  if (ev.type === 'agent_status' && S.state) {
    const a = S.state.agents.find((x) => x.id === ev.data.id);
    if (a) a.status = ev.data.status;
  }
  if (ev.type === 'approval' && ev.data.status === 'pendente') toast(`⚠ ${ev.data.agent_id} pede aprovação para ${ev.data.tool}. Veja em Tool Center.`, 8000);
  // Re-renderiza a tela atual com atraso curto para agrupar rajadas de eventos.
  clearTimeout(pending);
  pending = setTimeout(async () => {
    await refreshState().catch(() => {});
    // Não redesenha enquanto a pessoa digita num campo da tela.
    const f = document.activeElement;
    if (f && view.contains(f) && /INPUT|TEXTAREA|SELECT/.test(f.tagName)) return;
    route.live?.(ev);
  }, 350);
}

function describe(ev) {
  const d = ev.data; const a = (id) => `<b>${esc(agentById(id).emoji)} ${esc(agentById(id).name)}</b>`;
  switch (ev.type) {
    case 'agent_start': return `${a(d.agentId)} começou a trabalhar`;
    case 'agent_end': return `${a(d.agentId)} terminou`;
    case 'agent_tools': return `${a(d.agentId)} usa ${d.tools.map((t) => `<code>${esc(t)}</code>`).join(', ')}`;
    case 'agent_thought': return `${a(d.agentId)}: ${esc(d.text.slice(0, 160))}`;
    case 'tool_call': return `${a(d.agentId)} → <code>${esc(d.tool)}</code> ${pill(d.status)}`;
    case 'task': return `tarefa <b>${esc(d.key)}</b> (${esc(d.agentId)}) ${pill(d.status)}`;
    case 'mission': return `missão <b>${esc(d.title || d.id)}</b> ${d.status ? pill(d.status) : ''}`;
    case 'message': return `${a(d.from_agent)} [${esc(d.kind)}] ${esc(d.content.slice(0, 140))}`;
    case 'approval': return `aprovação ${esc(d.tool || '')} ${pill(d.status)}`;
    case 'memory': return `memória: ${esc(d.action)} ${esc(d.scope || '')}`;
    case 'log': return `${esc(d.scope)}: ${esc(d.message)}`;
    case 'file': return `${a(d.agentId)} salvou <code>${esc(d.path)}</code>`;
    default: return esc(ev.type);
  }
}

// ---------- telas ----------
// Liga eventos depois que a tela é desenhada, e só se ela ainda for a tela atual.
let binders = [];
const later = (fn) => binders.push(fn);
const pages = {};
let route = {};

pages.dashboard = async () => {
  const st = S.state;
  const by = (s) => st.agents.filter((a) => a.status === s).length;
  const active = st.tools.filter((t) => t.status === 'ativa').length;
  const depts = Object.entries(st.departments);
  return {
    title: 'Dashboard',
    html: `${!st.llm.ready ? `<div class="notice" style="margin-bottom:16px">Nenhum modelo de IA configurado. O painel funciona, mas as missões vão avisar que falta um modelo. Coloque <code>ANTHROPIC_API_KEY</code> no arquivo <code>.env</code> (ou rode <code>ant auth login</code>), ou abra o Ollama, e reinicie com <code>npm start</code>.</div>` : ''}
    <div class="grid g4">
      <div class="card kpi"><div class="l">Agentes</div><div class="v">${st.agents.length}</div><div class="small muted">${by('disponivel')} disponíveis · ${by('ocupado')} ocupados · ${by('aguardando')} aguardando · ${by('indisponivel')} indisponíveis</div></div>
      <div class="card kpi"><div class="l">Missões</div><div class="v">${st.counts.missions}</div><div class="small muted">${st.missions.filter((m) => !['concluida', 'falhou', 'cancelada'].includes(m.status)).length} em andamento</div></div>
      <div class="card kpi"><div class="l">Memórias</div><div class="v">${st.counts.memories}</div><div class="small muted">${st.counts.messages} mensagens entre agentes</div></div>
      <div class="card kpi"><div class="l">Ferramentas</div><div class="v">${active}/${st.tools.length}</div><div class="small muted">${st.approvals.length} aprovações pendentes</div></div>
    </div>
    <div class="split" style="margin-top:16px">
      <div class="card"><h2>Departamentos</h2><div class="dept-grid">
        ${depts.map(([id, d]) => `<div><div class="row between"><b style="color:${d.color}">${esc(d.name)}</b><span class="dim small">${st.agents.filter((a) => a.department === id).length}</span></div>
        <div class="dots">${st.agents.filter((a) => a.department === id).map((a) => `<a href="#/agent/${a.id}" class="${a.status}" title="${esc(a.name)} — ${esc(a.role)} (${esc(LABEL[a.status] || a.status)})">${esc(a.emoji)}</a>`).join('')}</div></div>`).join('')}
      </div></div>
      <div class="stack">
        <div class="card"><h2>Atividade ao vivo</h2><div class="feed" id="feed">${S.events.length ? S.events.slice(0, 40).map((e) => `<div class="ev">${describe(e)}</div>`).join('') : '<div class="empty">Sem atividade ainda. Envie uma missão no Command Center.</div>'}</div></div>
        <div class="card"><h2>Missões recentes</h2>${st.missions.length ? st.missions.slice(0, 6).map((m) => `<a class="list-row" href="#/mission/${m.id}"><span>${esc(m.title || m.request)}</span>${pill(m.status)}</a>`).join('') : '<div class="empty">Nenhuma missão.</div>'}</div>
      </div>
    </div>`,
    live: () => render(),
  };
};

pages.agents = async (_, q = {}) => {
  const agents = await api('/api/agents');
  const st = S.state;
  const dept = q.dept || '';
  const draw = () => {
    const term = ($('#q')?.value || '').toLowerCase();
    const d = $('#dept')?.value || dept;
    const list = agents.filter((a) => (!d || a.department === d) && (!term || `${a.name} ${a.role} ${a.description} ${a.id}`.toLowerCase().includes(term)));
    $('#list').innerHTML = list.map((a) => `<a class="card click agent-card" href="#/agent/${a.id}">${avatar(a)}<div class="meta"><div class="row between"><b>${esc(a.name)}</b>${pill(a.status)}</div><div class="role">${esc(a.role)}</div><p>${esc(a.description)}</p><div class="row small dim" style="margin-top:6px"><span>${esc(a.experience || '')}</span>${a.builtin ? '' : `<span class="tag">criado na Factory · ${esc(a.test_status)}</span>`}</div></div></a>`).join('') || '<div class="empty">Nenhum agente encontrado.</div>';
  };
  later(() => { $('#q').oninput = draw; $('#dept').onchange = draw; draw(); });
  return {
    title: 'Agent Directory',
    html: `<div class="row" style="margin-bottom:16px"><input id="q" placeholder="Buscar por nome, cargo ou especialidade…" style="max-width:380px"><select id="dept" style="max-width:300px"><option value="">Todos os departamentos</option>${Object.entries(st.departments).map(([id, d]) => `<option value="${id}" ${id === dept ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select><span class="dim small">${agents.length} agentes</span><a class="btn" href="#/factory" style="margin-left:auto">✚ Novo agente</a></div>
    <div class="dept-grid" id="list"></div>`,
  };
};

pages.agent = async ([id]) => {
  const a = await api(`/api/agents/${id}`);
  later(() => {
    $('#toggle')?.addEventListener('click', async () => { try { await api(`/api/agents/${id}`, { method: 'PATCH', body: { enabled: !a.enabled } }); render(); } catch (e) { toast(e.message); } });
    $('#remove')?.addEventListener('click', async () => { if (!confirm(`Apagar o agente ${a.name}? Esta ação não pode ser desfeita.`)) return; try { await api(`/api/agents/${id}`, { method: 'DELETE' }); location.hash = '#/agents'; } catch (e) { toast(e.message); } });
    $('#direct')?.addEventListener('submit', async (e) => { e.preventDefault(); try { const r = await api(`/api/agents/${id}/run`, { method: 'POST', body: { instructions: $('#direct-text').value } }); location.hash = `#/mission/${r.mission}`; } catch (err) { toast(err.message); } });
  });
  const dept = S.state.departments[a.department] || {};
  return {
    title: `${a.name} — ${a.role}`,
    html: `<div class="split">
      <div class="stack">
        <div class="card"><div class="row" style="gap:18px">${avatar(a, 'lg')}<div style="flex:1"><div class="row between"><h3 style="font-size:20px">${esc(a.name)}</h3>${pill(a.status)}</div><div class="muted">${esc(a.role)} · <span style="color:${dept.color}">${esc(dept.name || a.department)}</span></div><div class="small dim">${esc(a.experience)} · id <code>${esc(a.id)}</code>${a.builtin ? ' · catálogo' : ` · Factory (${esc(a.test_status)})`}</div></div></div>
          <p>${esc(a.description)}</p>
          <div class="row">${a.id !== 'omega-core' ? `<button class="btn" id="toggle">${a.enabled ? 'Desativar' : 'Ativar'}</button>` : ''}${!a.builtin ? '<button class="btn red" id="remove">Apagar</button>' : ''}</div>
        </div>
        ${a.id !== 'omega-core' && a.enabled ? `<form class="card" id="direct"><h2>Trabalhar direto com ${esc(a.name)}</h2><textarea id="direct-text" required placeholder="Descreva a tarefa para este especialista…"></textarea><div class="row" style="margin-top:10px"><button class="btn gold">Enviar tarefa</button><span class="small dim">Vira uma missão de uma tarefa só, sem planejamento do OMEGA CORE.</span></div></form>` : ''}
        <div class="card"><h2>Tarefas recentes</h2>${a.tasks.length ? `<table><tr><th>Missão</th><th>Tarefa</th><th>Status</th><th>Confiança</th></tr>${a.tasks.map((t) => `<tr><td><a href="#/mission/${t.mission_id}">${esc(t.mission_title || t.mission_id)}</a></td><td>${esc(t.title)} <span class="tag">${esc(t.kind)}</span></td><td>${pill(t.status)}</td><td>${pct(t.confidence)}</td></tr>`).join('')}</table>` : '<div class="empty">Ainda não trabalhou.</div>'}</div>
        <div class="card"><h2>Mensagens</h2>${a.messages.length ? a.messages.slice(0, 20).map(msgHtml).join('') : '<div class="empty">Sem mensagens.</div>'}</div>
      </div>
      <div class="stack">
        <div class="card"><h2>Objetivos</h2><ul>${a.goals.map((g) => `<li>${esc(g)}</li>`).join('')}</ul><h2>Limitações</h2><ul>${a.limitations.map((g) => `<li>${esc(g)}</li>`).join('')}</ul><h2>Método de trabalho</h2><p>${esc(a.method)}</p></div>
        <div class="card"><h2>Ferramentas</h2><div class="row">${a.tools.map((t) => { const s = S.state.tools.find((x) => x.name === t); return `<span class="pill s-${s?.status || 'erro'}">${esc(t)}</span>`; }).join('')}</div></div>
        <div class="card"><h2>Memória própria</h2>${a.memories.length ? a.memories.map((m) => `<div class="ev"><span class="tag">${esc(m.kind)}</span> ${esc(m.content.slice(0, 300))}</div>`).join('') : '<div class="dim small">Nada guardado ainda.</div>'}</div>
        ${a.test_report ? `<div class="card"><h2>Teste de admissão</h2><pre>${esc(JSON.stringify(a.test_report, null, 2))}</pre></div>` : ''}
        <div class="card"><details><summary>Prompt de sistema</summary><pre>${esc(a.system_prompt)}</pre></details></div>
      </div>
    </div>`,
    live: (ev) => { if (['agent_status', 'task', 'message'].includes(ev.type)) render(); },
  };
};

function msgHtml(m) {
  const a = agentById(m.from_agent);
  const to = m.to_agent ? ` → ${esc(agentById(m.to_agent).name)}` : '';
  return `<div class="msg k-${esc(m.kind)}">${avatar(a)}<div class="bubble"><div class="hd"><b>${esc(a.name)}</b>${to}<span class="tag">${esc(m.kind)}</span><span class="dim">${ago(m.created_at)}</span></div><div class="md">${md(m.content)}</div></div></div>`;
}

pages.command = async () => {
  const missions = await api('/api/missions');
  let debate = 'auto';
  later(() => {
    $('#cmd').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#cmd button.gold'); btn.disabled = true;
      try { const r = await api('/api/missions', { method: 'POST', body: { request: $('#req').value, debate } }); location.hash = `#/mission/${r.id}`; } catch (err) { toast(err.message); btn.disabled = false; }
    });
    $('#req').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#cmd').requestSubmit(); });
    document.querySelectorAll('#deb button').forEach((b) => b.addEventListener('click', () => { debate = b.dataset.v; document.querySelectorAll('#deb button').forEach((x) => x.classList.toggle('on', x === b)); }));
  });
  const done = missions.filter((m) => m.status === 'concluida').slice(0, 5);
  const full = await Promise.all(done.map((m) => api(`/api/missions/${m.id}`).catch(() => null)));
  return {
    title: 'Command Center',
    html: `<form class="card" id="cmd"><h2>Fale com o OMEGA CORE</h2>
      <textarea id="req" required placeholder="Ex.: Crie um jogo de navegador de corrida com física simples, trilha sonora especificada e testes." style="min-height:120px"></textarea>
      <div class="row between" style="margin-top:12px"><div class="row"><span class="small muted">Debate entre especialistas:</span><div class="seg" id="deb"><button type="button" class="on" data-v="auto">automático</button><button type="button" data-v="sim">forçar</button><button type="button" data-v="nao">não</button></div></div>
      <div class="row"><span class="small dim">Ctrl+Enter envia</span><button class="btn gold">Enviar missão</button></div></div></form>
      <div class="stack" style="margin-top:16px">
      ${full.filter(Boolean).map((m) => `<div class="card"><div class="msg"><div class="bubble" style="background:#0d1320"><div class="hd"><b>🧑 Você</b><span class="dim">${ago(m.created_at)}</span></div>${esc(m.request)}</div></div>
        <div class="msg" style="margin-top:10px"><span class="omega" style="width:44px;height:44px">Ω</span><div class="bubble result"><div class="hd"><b>OMEGA CORE</b>${conf(m.result?.confidence)}<a href="#/mission/${m.id}" class="small">ver missão →</a></div><div class="md">${md(m.result?.answer || '')}</div></div></div></div>`).join('') || '<div class="empty">As respostas consolidadas das missões aparecem aqui.</div>'}
      </div>`,
  };
};

pages.missions = async () => {
  const missions = await api('/api/missions');
  return {
    title: 'Mission Control',
    html: `<div class="card">${missions.length ? `<table><tr><th>Missão</th><th>Status</th><th>Confiança</th><th>Criada</th></tr>${missions.map((m) => `<tr><td><a href="#/mission/${m.id}">${esc(m.title || m.request)}</a>${m.error ? `<div class="small" style="color:var(--red)">${esc(m.error)}</div>` : ''}</td><td>${pill(m.status)}</td><td>${pct(m.confidence)}</td><td class="dim">${ago(m.created_at)}</td></tr>`).join('')}</table>` : '<div class="empty">Nenhuma missão ainda. <a href="#/command">Envie a primeira</a>.</div>'}</div>`,
    live: (ev) => { if (ev.type === 'mission') render(); },
  };
};

function levels(tasks) {
  const work = tasks.filter((t) => t.kind === 'trabalho');
  const depth = {};
  const byKey = Object.fromEntries(work.map((t) => [t.key, t]));
  const d = (k, seen = new Set()) => { if (depth[k] != null) return depth[k]; if (seen.has(k)) return 0; seen.add(k); const t = byKey[k]; depth[k] = t?.depends_on.length ? 1 + Math.max(...t.depends_on.map((x) => d(x, seen))) : 0; return depth[k]; };
  work.forEach((t) => d(t.key));
  const cols = [];
  work.forEach((t) => { (cols[depth[t.key]] ||= []).push(t); });
  const extra = tasks.filter((t) => t.kind !== 'trabalho');
  if (extra.length) cols.push(extra);
  return cols;
}

pages.mission = async ([id], q = {}) => {
  const m = await api(`/api/missions/${id}`);
  const running = !['concluida', 'falhou', 'cancelada'].includes(m.status);
  const sel = m.tasks.find((t) => t.id === q.task);
  later(() => {
    $('#cancel')?.addEventListener('click', async () => { if (!confirm('Cancelar esta missão?')) return; try { await api(`/api/missions/${id}/cancel`, { method: 'POST' }); } catch (e) { toast(e.message); } });
    document.querySelectorAll('.task').forEach((el) => el.addEventListener('click', () => { location.hash = `#/mission/${id}?task=${el.dataset.id}`; }));
  });
  const cols = levels(m.tasks);
  const out = sel?.output || {};
  return {
    title: m.title || 'Missão',
    html: `<div class="row between" style="margin-bottom:14px"><div class="row">${pill(m.status)}<span class="dim small">${esc(m.id)} · ${ago(m.created_at)}</span>${m.plan ? `<span class="tag">${esc(m.plan.complexity)}</span>` : ''}</div><div class="row"><a class="btn" href="#/collab?mission=${id}">⇄ Colaboração</a><a class="btn" href="#/projects?mission=${id}">▤ Arquivos</a>${running ? '<button class="btn red" id="cancel">Cancelar</button>' : ''}</div></div>
    <div class="card" style="margin-bottom:16px"><h2>Pedido</h2><div>${esc(m.request)}</div>${m.plan ? `<div class="small muted" style="margin-top:6px">Intenção entendida: ${esc(m.plan.intent)}</div>` : ''}${m.error ? `<div class="notice err" style="margin-top:10px">${esc(m.error)}</div>` : ''}</div>
    ${m.approvals.filter((a) => a.status === 'pendente').map(approvalCard).join('')}
    <div class="card" style="margin-bottom:16px"><h2>Plano e execução</h2>${cols.length ? `<div class="dag">${cols.map((c, i) => `<div class="col"><h4>${i < cols.length - (m.tasks.some((t) => t.kind !== 'trabalho') ? 1 : 0) ? `etapa ${i + 1}` : 'revisão e correções'}</h4>${c.map((t) => { const a = agentById(t.agent_id); return `<div class="task st-${t.status}" data-id="${t.id}"><div class="row between"><span class="k">${esc(t.key)}</span>${pill(t.status)}</div><div style="margin:4px 0"><b>${esc(t.title)}</b></div><div class="row small muted">${esc(a.emoji)} ${esc(a.name)}${t.depends_on.length ? `<span class="dim">após ${esc(t.depends_on.join(', '))}</span>` : ''}</div></div>`; }).join('')}</div>`).join('')}</div>` : `<div class="empty">${running ? 'OMEGA CORE está montando o plano…' : 'Sem tarefas.'}</div>`}</div>
    ${sel ? `<div class="card" style="margin-bottom:16px"><div class="row between"><h2>${esc(sel.key)} — ${esc(sel.title)}</h2>${conf(sel.confidence)}</div><details><summary>Instruções</summary><pre>${esc(sel.instructions)}</pre></details>
      ${sel.error ? `<div class="notice err">${esc(sel.error)}</div>` : ''}<div class="md" style="margin-top:10px">${md(out.output || '')}</div>
      <div class="grid g2" style="margin-top:12px"><div><h2>Fatos verificados</h2><ul>${(out.facts || []).map((f) => `<li>${esc(f)}</li>`).join('') || '<li class="dim">nenhum declarado</li>'}</ul></div><div><h2>Hipóteses</h2><ul>${(out.hypotheses || []).map((f) => `<li>${esc(f)}</li>`).join('') || '<li class="dim">nenhuma declarada</li>'}</ul></div></div>
      ${(out.open_issues || []).length ? `<h2>Pendências</h2><ul>${out.open_issues.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}</div>` : ''}
    ${m.result ? `<div class="result" style="margin-bottom:16px"><div class="row between"><h2 style="color:var(--gold)">Resultado consolidado</h2>${conf(m.result.confidence)}</div><div class="md">${md(m.result.answer)}</div>
      ${m.result.contradictions?.length ? `<h2 style="margin-top:14px">Contradições detectadas</h2><ul>${m.result.contradictions.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
      ${m.result.open_issues?.length ? `<h2 style="margin-top:14px">Pendências</h2><ul>${m.result.open_issues.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}</div>` : ''}
    ${m.debates.map((d) => `<div class="card" style="margin-bottom:16px"><h2>OMEGA DEBATE — ${esc(d.topic)}</h2><div class="small muted">${d.rounds.length} rodada(s) · ${esc(d.status)}</div>${d.verdict ? `<p><b>Decisão:</b> ${esc(d.verdict.winner)} — ${esc(d.verdict.rationale)}</p><table><tr><th>Propositor</th><th>Qualidade</th><th>Viabilidade</th><th>Evidência</th></tr>${d.verdict.scores.map((s) => `<tr><td>${esc(s.proposer)}</td><td>${s.quality}</td><td>${s.feasibility}</td><td>${s.evidence}</td></tr>`).join('')}</table>` : ''}</div>`).join('')}
    <div class="grid g2"><div class="card"><h2>Fontes consultadas (${m.sources.length})</h2>${m.sources.length ? m.sources.map((s) => `<div class="small"><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title || s.url)}</a> <span class="dim">· ${esc(s.via)} · ${esc(s.agent_id || '')}</span></div>`).join('') : '<div class="dim small">Nenhuma fonte registrada.</div>'}</div>
    <div class="card"><h2>Log de ferramentas (${m.tool_calls.length})</h2><div class="feed" style="max-height:300px">${m.tool_calls.map((c) => `<div class="ev"><b>${esc(agentById(c.agent_id).name)}</b> → <code>${esc(c.tool)}</code> ${pill(c.status)} <span class="dim">${c.duration_ms ?? 0} ms</span></div>`).join('') || '<div class="dim small">Nenhuma chamada.</div>'}</div></div></div>`,
    live: (ev) => { if ((ev.data?.missionId || ev.data?.mission_id || ev.data?.id) === id || ev.type === 'approval') render(); },
  };
};

function approvalCard(a) {
  let input = a.input; try { input = JSON.stringify(JSON.parse(a.input), null, 2); } catch {}
  return `<div class="card" style="border-color:#6b5a20;margin-bottom:12px"><div class="row between"><div><b>${esc(agentById(a.agent_id).name)}</b> pede aprovação para <code>${esc(a.tool)}</code></div>${pill(a.status)}</div><div class="muted" style="margin:6px 0">${esc(a.reason)}</div><details><summary>Detalhes da ação</summary><pre>${esc(input)}</pre></details>
  ${a.status === 'pendente' ? `<div class="row" style="margin-top:10px"><button class="btn green" onclick="decide('${a.id}',true)">Aprovar</button><button class="btn red" onclick="decide('${a.id}',false)">Negar</button></div>` : ''}</div>`;
}
window.decide = async (id, approve) => {
  const note = approve ? '' : prompt('Motivo (opcional):') || '';
  try { await api(`/api/approvals/${id}`, { method: 'POST', body: { approve, note } }); toast(approve ? 'Aprovado.' : 'Negado.'); render(); } catch (e) { toast(e.message); }
};

pages.collab = async (_, q = {}) => {
  const missions = await api('/api/missions');
  const mid = q.mission || '';
  const msgs = await api(`/api/messages${mid ? `?mission=${mid}` : ''}`);
  later(() => { $('#mfilter').onchange = (e) => { location.hash = `#/collab${e.target.value ? `?mission=${e.target.value}` : ''}`; }; const f = $('#chat'); f.scrollTop = f.scrollHeight; });
  return {
    title: 'Collaboration Room',
    html: `<div class="row" style="margin-bottom:14px"><select id="mfilter" style="max-width:420px"><option value="">Todas as missões</option>${missions.map((m) => `<option value="${m.id}" ${m.id === mid ? 'selected' : ''}>${esc(m.title || m.request)}</option>`).join('')}</select><span class="small dim">Mensagens diretas, pedidos de ajuda, repasses, descobertas, revisões e debates.</span></div>
    <div class="card"><div class="feed" id="chat" style="max-height:70vh;gap:12px">${msgs.length ? msgs.map(msgHtml).join('') : '<div class="empty">Sem conversas ainda.</div>'}</div></div>`,
    live: (ev) => { if (ev.type === 'message' && (!mid || ev.data.mission_id === mid)) render(); },
  };
};

pages.memory = async (_, q = {}) => {
  const params = new URLSearchParams(q).toString();
  const [rows, stats] = await Promise.all([api(`/api/memory${params ? `?${params}` : ''}`), api('/api/memory/stats')]);
  const kinds = ['fato', 'decisao', 'preferencia', 'documento', 'pesquisa', 'aprendizado', 'projeto', 'nota'];
  later(() => {
    $('#msearch').addEventListener('submit', (e) => { e.preventDefault(); const p = new URLSearchParams(); if ($('#mq').value) p.set('q', $('#mq').value); if ($('#mk').value) p.set('kind', $('#mk').value); if ($('#ms').value) p.set('scope', $('#ms').value); location.hash = `#/memory?${p}`; });
    $('#madd').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/memory', { method: 'POST', body: { content: $('#mc').value, kind: $('#mak').value, scope: $('#mas').value, tags: $('#mt').value.split(',').map((x) => x.trim()).filter(Boolean) } }); toast('Memória salva.'); render(); } catch (err) { toast(err.message); } });
    document.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Apagar esta memória? Não dá para desfazer.')) return; await api(`/api/memory/${b.dataset.del}`, { method: 'DELETE' }); render(); }));
  });
  const scopes = [...new Set(stats.map((s) => s.scope))];
  return {
    title: 'Memory Center',
    html: `<div class="split"><div class="stack">
      <form class="card row" id="msearch"><input id="mq" placeholder="Busca contextual…" value="${esc(q.q || '')}" style="flex:2"><select id="mk" style="flex:1"><option value="">todo tipo</option>${kinds.map((k) => `<option ${q.kind === k ? 'selected' : ''}>${k}</option>`).join('')}</select><select id="ms" style="flex:1"><option value="">todo escopo</option>${scopes.map((s) => `<option ${q.scope === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select><button class="btn">Buscar</button></form>
      <div class="card">${rows.length ? `<table><tr><th>Conteúdo</th><th>Tipo</th><th>Escopo</th><th>Autor</th><th></th></tr>${rows.map((m) => `<tr><td>${esc(m.content.slice(0, 400))}${m.tags ? `<div class="small dim">${esc(m.tags)}</div>` : ''}</td><td><span class="tag">${esc(m.kind)}</span></td><td class="small mono">${esc(m.scope)}</td><td class="small">${esc(m.author)}<div class="dim">${ago(m.created_at)}</div></td><td><button class="btn red" data-del="${m.id}">×</button></td></tr>`).join('')}</table>` : '<div class="empty">Nenhuma memória.</div>'}</div>
    </div><div class="stack">
      <form class="card" id="madd"><h2>Adicionar memória</h2><label>Conteúdo</label><textarea id="mc" required placeholder="Ex.: Prefiro respostas em português e código em TypeScript."></textarea><div class="grid g2" style="margin-top:8px"><div><label>Tipo</label><select id="mak">${kinds.map((k) => `<option ${k === 'preferencia' ? 'selected' : ''}>${k}</option>`).join('')}</select></div><div><label>Escopo</label><select id="mas"><option>usuario</option><option>global</option></select></div></div><label style="margin-top:8px">Tags (vírgula)</label><input id="mt"><button class="btn gold" style="margin-top:10px">Salvar</button></form>
      <div class="card"><h2>Distribuição</h2><table>${stats.map((s) => `<tr><td class="mono small">${esc(s.scope)}</td><td>${esc(s.kind)}</td><td>${s.n}</td></tr>`).join('') || '<tr><td class="dim">vazia</td></tr>'}</table>
      <p class="small dim">Curto prazo: escopo <code>missao:&lt;id&gt;</code> (memória de trabalho). Longo prazo: global, usuário e <code>agente:&lt;id&gt;</code>. Agentes leem global, usuário, a própria e a da missão; gravam só na própria e na da missão.</p></div>
    </div></div>`,
  };
};

pages.tools = async () => {
  const [tools, approvals] = await Promise.all([api('/api/tools'), api('/api/approvals')]);
  const pend = approvals.filter((a) => a.status === 'pendente');
  return {
    title: 'Tool Center',
    html: `${pend.length ? `<h2>Aprovações pendentes</h2>${pend.map(approvalCard).join('')}` : ''}
    <div class="card"><h2>Ferramentas e integrações</h2><table><tr><th>Ferramenta</th><th>Status</th><th>Risco</th><th>Aprovação humana</th><th>Uso</th></tr>${tools.map((t) => `<tr><td><b class="mono">${esc(t.name)}</b> <span class="tag">${esc(t.category)}</span><div class="small muted">${esc(t.description)}</div>${t.docs ? `<div class="small dim">${esc(t.docs)}</div>` : ''}${t.reason ? `<div class="small" style="color:var(--amber)">${esc(t.reason)}</div>` : ''}<details class="small"><summary>schema de entrada</summary><pre>${esc(JSON.stringify(t.input_schema, null, 2))}</pre></details></td><td>${pill(t.status)}</td><td>${esc(t.risk)}</td><td class="small">${esc(t.approval || 'não')}</td><td class="small">${t.calls} chamadas<br><span class="dim">${t.ok} ok</span></td></tr>`).join('')}</table></div>
    <div class="card" style="margin-top:16px"><h2>Histórico de aprovações</h2>${approvals.length ? `<table>${approvals.slice(0, 30).map((a) => `<tr><td>${esc(a.agent_id)}</td><td><code>${esc(a.tool)}</code></td><td class="small">${esc(a.reason)}</td><td>${pill(a.status)}</td><td class="dim small">${ago(a.created_at)}</td></tr>`).join('')}</table>` : '<div class="dim small">Nenhuma.</div>'}</div>`,
    live: (ev) => { if (ev.type === 'approval') render(); },
  };
};

pages.projects = async (_, q = {}) => {
  const missions = await api('/api/missions');
  const mid = q.mission || missions[0]?.id;
  const files = mid ? await api(`/api/missions/${mid}/files`) : [];
  const fpath = q.file;
  let content = '';
  if (fpath) {
    const r = await fetch(`/api/missions/${mid}/file?path=${encodeURIComponent(fpath)}${TOKEN ? `&token=${encodeURIComponent(TOKEN)}` : ''}`);
    const type = r.headers.get('content-type') || '';
    content = type.startsWith('image/') ? `<img src="/api/missions/${mid}/file?path=${encodeURIComponent(fpath)}${TOKEN ? `&token=${encodeURIComponent(TOKEN)}` : ''}" style="max-width:100%;border-radius:8px">` : `<pre>${esc(await r.text())}</pre>`;
  }
  return {
    title: 'Project Hub',
    html: `<div class="grid" style="grid-template-columns:300px 260px 1fr">
      <div class="card" style="padding:0">${missions.map((m) => `<a class="list-row ${m.id === mid ? 'on' : ''}" href="#/projects?mission=${m.id}"><span class="small">${esc(m.title || m.request)}</span>${pill(m.status)}</a>`).join('') || '<div class="empty">Sem projetos.</div>'}</div>
      <div class="card files"><h2>Arquivos</h2>${files.length ? files.filter((f) => !f.path.startsWith('.omega-history')).map((f) => `<a class="${f.path === fpath ? 'on' : ''}" href="#/projects?mission=${mid}&file=${encodeURIComponent(f.path)}">${esc(f.path)} <span class="dim">${f.bytes}b</span></a>`).join('') : '<div class="dim small">Nenhum arquivo.</div>'}
      ${files.some((f) => f.path.startsWith('.omega-history')) ? `<details class="small" style="margin-top:10px"><summary>versões anteriores</summary>${files.filter((f) => f.path.startsWith('.omega-history')).map((f) => `<a href="#/projects?mission=${mid}&file=${encodeURIComponent(f.path)}">${esc(f.path.replace('.omega-history/', ''))}</a>`).join('')}</details>` : ''}</div>
      <div class="card">${fpath ? `<div class="row between"><h2 class="mono">${esc(fpath)}</h2><a href="#/mission/${mid}" class="small">missão →</a></div>${content}` : mid ? `<div class="empty">Escolha um arquivo. <a href="#/mission/${mid}">Abrir a missão</a>.</div>` : ''}</div>
    </div>`,
  };
};

pages.analytics = async () => {
  const a = await api('/api/analytics');
  const max = (arr, k) => Math.max(1, ...arr.map((x) => x[k] || 0));
  const mt = max(a.agents, 'tasks'); const tt = max(a.tools, 'calls');
  return {
    title: 'Analytics',
    html: `<div class="grid g4">${['concluida', 'falhou', 'cancelada', 'executando'].map((s) => `<div class="card kpi"><div class="l">${esc(LABEL[s] || s)}</div><div class="v">${a.missions.find((m) => m.status === s)?.n || 0}</div></div>`).join('')}</div>
    <div class="grid g2" style="margin-top:16px">
      <div class="card"><h2>Desempenho por agente</h2>${a.agents.length ? `<table><tr><th>Agente</th><th>Tarefas</th><th></th><th>Sucesso</th><th>Confiança</th><th>Tempo médio</th></tr>${a.agents.map((r) => `<tr><td>${esc(agentById(r.agent_id).emoji)} ${esc(agentById(r.agent_id).name)}</td><td>${r.tasks}</td><td style="width:25%"><div class="bar"><i style="width:${(r.tasks / mt) * 100}%"></i></div></td><td>${r.tasks ? Math.round((r.ok / r.tasks) * 100) : 0}%</td><td>${pct(r.confidence)}</td><td>${r.seconds ? `${Math.round(r.seconds)} s` : '—'}</td></tr>`).join('')}</table>` : '<div class="empty">Sem dados.</div>'}</div>
      <div class="card"><h2>Ferramentas</h2>${a.tools.length ? `<table><tr><th>Ferramenta</th><th>Chamadas</th><th></th><th>Erros</th><th>Negadas</th><th>ms</th></tr>${a.tools.map((r) => `<tr><td class="mono">${esc(r.tool)}</td><td>${r.calls}</td><td style="width:25%"><div class="bar"><i style="width:${(r.calls / tt) * 100}%"></i></div></td><td>${r.errors + r.unconfigured}</td><td>${r.denied}</td><td>${Math.round(r.ms || 0)}</td></tr>`).join('')}</table>` : '<div class="empty">Sem dados.</div>'}</div>
      <div class="card"><h2>Uso de modelos de IA</h2>${a.llm.length ? `<table><tr><th>Provedor</th><th>Uso</th><th>Chamadas</th><th>Tokens entrada</th><th>Tokens saída</th><th>Erros</th></tr>${a.llm.map((r) => `<tr><td>${esc(r.provider)}<div class="small dim mono">${esc(r.model)}</div></td><td>${esc(r.purpose)}</td><td>${r.calls}</td><td>${(r.input_tokens || 0).toLocaleString('pt-BR')}</td><td>${(r.output_tokens || 0).toLocaleString('pt-BR')}</td><td>${r.errors}</td></tr>`).join('')}</table>` : '<div class="empty">Sem dados.</div>'}</div>
      <div class="card"><h2>Missões por dia</h2>${a.missionsPerDay.length ? `<table>${a.missionsPerDay.map((r) => `<tr><td class="mono small">${esc(r.day)}</td><td style="width:60%"><div class="bar"><i style="width:${(r.n / max(a.missionsPerDay, 'n')) * 100}%"></i></div></td><td>${r.n}</td><td class="small dim">${r.ok} ok</td></tr>`).join('')}</table>` : '<div class="empty">Sem dados.</div>'}</div>
    </div>`,
  };
};

pages.factory = async () => {
  const depts = await api('/api/factory/departments');
  const tools = S.state.tools.map((t) => t.name).filter((n) => n !== 'submit_result');
  later(() => {
    $('#fai').addEventListener('submit', async (e) => {
      e.preventDefault(); const b = $('#fai button.gold'); b.disabled = true; b.textContent = 'Projetando e testando…';
      try { const r = await api('/api/factory', { method: 'POST', body: { description: $('#fdesc').value, runTest: $('#ftest').checked } }); toast(r.report ? `${r.agent.name}: ${r.report.passed ? 'aprovado e publicado' : 'reprovado no teste (salvo desativado)'}` : `${r.agent.name} criado (não testado).`, 6000); location.hash = `#/agent/${r.agent.id}`; } catch (err) { toast(err.message, 8000); b.disabled = false; b.textContent = 'Criar com IA'; }
    });
    $('#fman').addEventListener('submit', async (e) => {
      e.preventDefault(); const v = (id) => $(id).value; const lines = (id) => v(id).split('\n').map((x) => x.trim()).filter(Boolean);
      const spec = { id: v('#f-id'), name: v('#f-name'), role: v('#f-role'), emoji: v('#f-emoji'), department: v('#f-dept'), description: v('#f-desc'), tools: [...document.querySelectorAll('#f-tools input:checked')].map((i) => i.value), goals: lines('#f-goals'), limitations: lines('#f-lim'), method: v('#f-method'), instructions: v('#f-instr') };
      try { const r = await api('/api/factory', { method: 'POST', body: { spec, runTest: $('#f-test').checked && !!v('#f-tp'), testPrompt: v('#f-tp') || undefined } }); toast(`${r.agent.name} salvo.`); location.hash = `#/agent/${r.agent.id}`; } catch (err) { toast(err.message, 8000); }
    });
  });
  return {
    title: 'Agent Factory',
    html: `<div class="grid g2">
      <form class="card" id="fai"><h2>Criar a partir de uma descrição</h2><p class="small muted">A IA define responsabilidades, instruções, ferramentas e permissões; o agente faz um teste de admissão julgado pelo OMEGA CORE e só entra ativo no catálogo se passar.</p>
        <textarea id="fdesc" required placeholder="Ex.: Especialista em acessibilidade digital (WCAG 2.2) que audita páginas e propõe correções em HTML/CSS."></textarea>
        <label class="row" style="margin-top:8px"><input type="checkbox" id="ftest" checked style="width:auto"> executar teste de admissão</label>
        <button class="btn gold" style="margin-top:10px" ${S.state.llm.ready ? '' : 'disabled title="configure um modelo de IA"'}>Criar com IA</button>${S.state.llm.ready ? '' : '<div class="small" style="color:var(--amber);margin-top:6px">Precisa de um modelo de IA configurado. Use o formulário manual ao lado.</div>'}</form>
      <form class="card" id="fman"><h2>Criar manualmente</h2>
        <div class="grid g3"><div><label>id</label><input id="f-id" required placeholder="accessibility-auditor"></div><div><label>Nome</label><input id="f-name" required placeholder="Lumen"></div><div><label>Emoji</label><input id="f-emoji" required value="🤖"></div></div>
        <div class="grid g2" style="margin-top:8px"><div><label>Cargo</label><input id="f-role" required></div><div><label>Departamento</label><select id="f-dept">${depts.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></div></div>
        <label style="margin-top:8px">Descrição / especialidade</label><textarea id="f-desc" required style="min-height:60px"></textarea>
        <label>Ferramentas</label><div class="row" id="f-tools">${tools.map((t) => `<label class="row small" style="width:auto;margin:0"><input type="checkbox" value="${t}" style="width:auto" ${['memory_search', 'memory_save', 'request_help', 'share_finding', 'read_file', 'write_file', 'list_files'].includes(t) ? 'checked' : ''}>${t}</label>`).join('')}</div>
        <div class="grid g2" style="margin-top:8px"><div><label>Objetivos (um por linha)</label><textarea id="f-goals" style="min-height:60px"></textarea></div><div><label>Limitações (uma por linha)</label><textarea id="f-lim" style="min-height:60px"></textarea></div></div>
        <label>Método de trabalho</label><input id="f-method" required>
        <label style="margin-top:8px">Instruções específicas</label><textarea id="f-instr" style="min-height:60px"></textarea>
        <label>Tarefa de teste (opcional)</label><input id="f-tp"><label class="row" style="margin-top:6px"><input type="checkbox" id="f-test" checked style="width:auto"> testar antes de publicar</label>
        <button class="btn gold" style="margin-top:10px">Salvar agente</button></form>
    </div>`,
  };
};

// ---------- roteador ----------
async function render() {
  const [pathPart, qs] = (location.hash.slice(1) || '/').split('?');
  const parts = pathPart.split('/').filter(Boolean);
  const name = parts[0] || 'dashboard';
  const q = Object.fromEntries(new URLSearchParams(qs || ''));
  const navKey = { agent: 'agents', mission: 'missions' }[name] || name;
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.r === navKey));
  const page = pages[name] || pages.dashboard;
  try {
    const scroll = window.scrollY;
    if (!S.state) await refreshState();
    const my = ++render.n;
    binders = [];
    const r = await page(parts.slice(1), q);
    const mine = binders;
    if (my !== render.n) return; // outra renderização começou depois desta
    route = r;
    $('#title').textContent = r.title;
    document.title = `${r.title} · OMEGA`;
    view.innerHTML = r.html;
    mine.forEach((fn) => { try { fn(); } catch {} });
    window.scrollTo(0, scroll);
  } catch (e) {
    view.innerHTML = `<div class="notice err">${esc(e.message)}</div>`;
  }
}
render.n = 0;
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });
connect();
render();
