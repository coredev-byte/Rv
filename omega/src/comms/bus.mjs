// OMEGA COMMUNICATION: barramento de eventos (tempo real pro painel) + mensagens
// persistentes entre agentes (diretas, pedidos de ajuda, repasses, descobertas, revisões).
import { EventEmitter } from 'node:events';
import { all, run } from '../db/db.mjs';
import { newId, now } from '../util/ids.mjs';

export const MESSAGE_KINDS = ['direta', 'ajuda', 'resposta', 'repasse', 'descoberta', 'revisao', 'debate', 'sistema'];

export class Bus extends EventEmitter {
  constructor(db) {
    super();
    this.db = db;
    this.setMaxListeners(200);
  }

  // Evento efêmero para o painel (SSE). Também registra log quando é relevante.
  event(type, data = {}) {
    this.emit('event', { type, data, at: now() });
  }

  log(level, scope, message, data) {
    run(this.db, 'INSERT INTO logs(level, scope, message, data, created_at) VALUES (?,?,?,?,?)',
      level, scope, message, data ? JSON.stringify(data) : null, now());
    if (level === 'erro') console.error(`[${scope}] ${message}`, data ?? '');
    this.event('log', { level, scope, message });
  }

  send({ missionId = null, from, to = null, kind = 'direta', content }) {
    if (!MESSAGE_KINDS.includes(kind)) throw new Error(`tipo de mensagem inválido: ${kind}`);
    const msg = { id: newId('msg'), mission_id: missionId, from_agent: from, to_agent: to, kind, content: String(content), created_at: now() };
    run(this.db, 'INSERT INTO messages(id, mission_id, from_agent, to_agent, kind, content, created_at) VALUES (?,?,?,?,?,?,?)',
      msg.id, msg.mission_id, msg.from_agent, msg.to_agent, msg.kind, msg.content, msg.created_at);
    this.event('message', msg);
    return msg;
  }

  // Mensagens que um agente deve ver numa missão: as dirigidas a ele + o mural (to = null).
  inbox(missionId, agentId) {
    return all(this.db, `SELECT * FROM messages WHERE mission_id = ? AND from_agent != ? AND (to_agent = ? OR to_agent IS NULL)
      ORDER BY created_at`, missionId, agentId, agentId);
  }

  list({ missionId, limit = 300 } = {}) {
    if (missionId) return all(this.db, 'SELECT * FROM messages WHERE mission_id = ? ORDER BY created_at LIMIT ?', missionId, limit);
    return all(this.db, 'SELECT * FROM messages ORDER BY created_at DESC LIMIT ?', limit).reverse();
  }
}
