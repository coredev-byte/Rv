// OMEGA MEMORY
// - Curto prazo: memória de trabalho da missão (escopo missao:<id>), apagada quando a missão
//   é removida; mais o mural de mensagens da missão.
// - Longo prazo: global, usuario e agente:<id>, com busca textual FTS5 (bm25) e recência.
// - Permissões: cada agente lê global, usuario, a própria memória e a da missão atual;
//   escreve na própria e na da missão. Global/usuario só com permissão (núcleo ou humano).
import { all, get, run } from '../db/db.mjs';
import { newId, now } from '../util/ids.mjs';

export const MEMORY_KINDS = ['fato', 'decisao', 'preferencia', 'documento', 'pesquisa', 'aprendizado', 'projeto', 'nota'];
const PRIVILEGED = new Set(['omega-core', 'humano']);

export class Memory {
  constructor(db, bus) { this.db = db; this.bus = bus; }

  canRead(actor, scope, missionId) {
    if (PRIVILEGED.has(actor)) return true;
    if (scope === 'global' || scope === 'usuario') return true;
    if (scope === `agente:${actor}`) return true;
    if (missionId && scope === `missao:${missionId}`) return true;
    return false;
  }

  canWrite(actor, scope, missionId) {
    if (PRIVILEGED.has(actor)) return true;
    if (scope === `agente:${actor}`) return true;
    if (missionId && scope === `missao:${missionId}`) return true;
    return false;
  }

  save({ actor, scope, kind = 'nota', content, tags = [], source = null, confidence = null, missionId = null, ttlDays = null }) {
    if (!content || !String(content).trim()) throw new Error('memória vazia');
    if (!MEMORY_KINDS.includes(kind)) throw new Error(`tipo de memória inválido: ${kind} (use: ${MEMORY_KINDS.join(', ')})`);
    if (!/^(global|usuario|agente:[\w-]+|missao:[\w-]+)$/.test(scope)) throw new Error(`escopo inválido: ${scope}`);
    if (!this.canWrite(actor, scope, missionId)) throw new Error(`sem permissão para gravar em "${scope}" (agentes gravam na própria memória ou na da missão)`);
    const m = {
      id: newId('mem'), scope, kind, content: String(content).slice(0, 8000),
      tags: Array.isArray(tags) ? tags.join(' ') : String(tags || ''),
      source, author: actor, confidence, created_at: now(),
      expires_at: ttlDays ? new Date(Date.now() + ttlDays * 864e5).toISOString() : null,
    };
    run(this.db, 'INSERT INTO memories(id, scope, kind, content, tags, source, author, confidence, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      m.id, m.scope, m.kind, m.content, m.tags, m.source, m.author, m.confidence, m.created_at, m.expires_at);
    this.bus?.event('memory', { action: 'save', id: m.id, scope, kind });
    return m;
  }

  // Busca contextual: termos da consulta viram OR no FTS5, filtrados pelos escopos visíveis.
  search({ actor = 'humano', query = '', scopes = null, missionId = null, kind = null, limit = 8 }) {
    const visible = scopes ?? this.visibleScopes(actor, missionId);
    const allowed = visible.filter((s) => this.canRead(actor, s, missionId));
    if (!allowed.length) return [];
    const marks = allowed.map(() => '?').join(',');
    const terms = ftsTerms(query);
    const kindSql = kind ? ' AND m.kind = ?' : '';
    const params = kind ? [kind] : [];
    const live = ` AND (m.expires_at IS NULL OR m.expires_at > '${now()}')`;
    if (!terms) {
      return all(this.db, `SELECT m.* FROM memories m WHERE m.scope IN (${marks})${kindSql}${live} ORDER BY m.created_at DESC LIMIT ?`,
        ...allowed, ...params, limit);
    }
    return all(this.db, `SELECT m.*, bm25(memories_fts) AS score FROM memories_fts
      JOIN memories m ON m.rowid = memories_fts.rowid
      WHERE memories_fts MATCH ? AND m.scope IN (${marks})${kindSql}${live}
      ORDER BY score LIMIT ?`, terms, ...allowed, ...params, limit);
  }

  visibleScopes(actor, missionId) {
    const s = ['global', 'usuario'];
    if (actor && !PRIVILEGED.has(actor)) s.push(`agente:${actor}`);
    if (missionId) s.push(`missao:${missionId}`);
    if (PRIVILEGED.has(actor)) {
      for (const r of all(this.db, 'SELECT DISTINCT scope FROM memories')) if (!s.includes(r.scope)) s.push(r.scope);
    }
    return s;
  }

  list({ scope = null, kind = null, limit = 200 } = {}) {
    const where = []; const p = [];
    if (scope) { where.push('scope = ?'); p.push(scope); }
    if (kind) { where.push('kind = ?'); p.push(kind); }
    return all(this.db, `SELECT * FROM memories ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`, ...p, limit);
  }

  get(id) { return get(this.db, 'SELECT * FROM memories WHERE id = ?', id); }

  update(id, { content, tags, kind }) {
    const m = this.get(id);
    if (!m) throw new Error('memória não encontrada');
    run(this.db, 'UPDATE memories SET content = ?, tags = ?, kind = ? WHERE id = ?',
      content ?? m.content, tags != null ? (Array.isArray(tags) ? tags.join(' ') : tags) : m.tags, kind ?? m.kind, id);
    return this.get(id);
  }

  // Exclusão só pelo humano (painel/API); agentes não têm ferramenta de apagar memória.
  remove(id) {
    const r = run(this.db, 'DELETE FROM memories WHERE id = ?', id);
    this.bus?.event('memory', { action: 'delete', id });
    return r.changes > 0;
  }

  stats() {
    return all(this.db, 'SELECT scope, kind, COUNT(*) AS n FROM memories GROUP BY scope, kind ORDER BY n DESC');
  }
}

export function ftsTerms(q) {
  const words = String(q || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .match(/[a-z0-9]{3,}/g) || [];
  const stop = new Set(['que', 'para', 'com', 'uma', 'como', 'por', 'dos', 'das', 'the', 'and', 'for', 'sobre', 'mais', 'isso', 'esta', 'este', 'crie', 'criar', 'fazer', 'quero']);
  const uniq = [...new Set(words.filter((w) => !stop.has(w)))].slice(0, 12);
  return uniq.length ? uniq.map((w) => `"${w}"*`).join(' OR ') : '';
}
