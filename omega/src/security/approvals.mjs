// Aprovação humana: ações externas importantes, exclusões, execução de código fora de
// container e operações irreversíveis ficam paradas até alguém aprovar ou negar no painel.
import { all, get, run } from '../db/db.mjs';
import { newId, now } from '../util/ids.mjs';

export class Approvals {
  constructor(db, bus, { timeoutMs = 15 * 60 * 1000 } = {}) {
    this.db = db; this.bus = bus; this.timeoutMs = timeoutMs;
    this.waiting = new Map(); // id -> { resolve, timer }
    // Pedidos que ficaram pendentes de uma execução anterior do servidor não têm mais quem espere.
    run(db, `UPDATE approvals SET status = 'expirada', decided_at = ? WHERE status = 'pendente'`, now());
  }

  request({ missionId, taskId, agentId, tool, input, reason, signal }) {
    const a = { id: newId('apr'), mission_id: missionId, task_id: taskId, agent_id: agentId, tool, input: JSON.stringify(input), reason, status: 'pendente', created_at: now() };
    run(this.db, 'INSERT INTO approvals(id, mission_id, task_id, agent_id, tool, input, reason, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      a.id, a.mission_id, a.task_id, a.agent_id, a.tool, a.input, a.reason, a.status, a.created_at);
    this.bus.event('approval', { ...a, input });
    this.bus.log('info', 'aprovacao', `${agentId} pediu aprovação para ${tool}: ${reason}`);
    return new Promise((resolve) => {
      const finish = (status, note) => {
        if (!this.waiting.has(a.id)) return;
        clearTimeout(this.waiting.get(a.id).timer);
        this.waiting.delete(a.id);
        run(this.db, 'UPDATE approvals SET status = ?, note = ?, decided_at = ? WHERE id = ? AND status = ?', status, note || null, now(), a.id, 'pendente');
        this.bus.event('approval', { id: a.id, status });
        resolve({ approved: status === 'aprovada', status, note });
      };
      const timer = setTimeout(() => finish('expirada', 'tempo esgotado sem resposta humana'), this.timeoutMs);
      timer.unref?.();
      this.waiting.set(a.id, { finish, timer });
      signal?.addEventListener('abort', () => finish('expirada', 'missão cancelada'), { once: true });
    });
  }

  decide(id, approve, note = '') {
    const w = this.waiting.get(id);
    if (!w) {
      const row = get(this.db, 'SELECT status FROM approvals WHERE id = ?', id);
      throw new Error(row ? `este pedido já está "${row.status}"` : 'pedido de aprovação não encontrado');
    }
    w.finish(approve ? 'aprovada' : 'negada', note);
    return get(this.db, 'SELECT * FROM approvals WHERE id = ?', id);
  }

  list({ status = null, limit = 100 } = {}) {
    return status
      ? all(this.db, 'SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC LIMIT ?', status, limit)
      : all(this.db, 'SELECT * FROM approvals ORDER BY created_at DESC LIMIT ?', limit);
  }
}
