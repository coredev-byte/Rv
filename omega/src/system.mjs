// Monta o OMEGA: banco, barramento, memória, agentes, ferramentas, modelo e núcleo.
import path from 'node:path';
import { openDb } from './db/db.mjs';
import { Bus } from './comms/bus.mjs';
import { Memory } from './memory/memory.mjs';
import { Registry } from './agents/registry.mjs';
import { AgentFactory } from './agents/factory.mjs';
import { ToolRegistry } from './tools/registry.mjs';
import { registerBuiltins } from './tools/builtin.mjs';
import { Approvals } from './security/approvals.mjs';
import { LLM, resolveProvider } from './llm/providers.mjs';
import { OmegaCore } from './core/omega-core.mjs';

export async function createSystem(cfg, { provider = null, dbFile = null } = {}) {
  const db = openDb(dbFile || path.join(cfg.dataDir, 'omega.db'));
  const bus = new Bus(db);
  const sys = { cfg, db, bus };
  sys.memory = new Memory(db, bus);
  sys.registry = new Registry(db, bus);
  sys.registry.seed();
  sys.approvals = new Approvals(db, bus, { timeoutMs: cfg.tools.approvalTimeoutMs });
  sys.tools = new ToolRegistry({ db, bus, approvals: sys.approvals, cfg });
  sys.tools.onApprovalWait = (ctx, waiting) => sys.registry.mark(ctx.agent.id, waiting ? 'aguardando' : 'ocupado');
  registerBuiltins(sys.tools, sys);
  sys.llm = new LLM(provider || await resolveProvider(cfg), db, bus);
  sys.core = new OmegaCore(sys);
  sys.factory = new AgentFactory(sys);
  bus.log('info', 'sistema', `OMEGA iniciado — modelo: ${sys.llm.name}${sys.llm.model ? ` (${sys.llm.model})` : ''}, ${sys.registry.list().length} agentes, ${sys.tools.names().length} ferramentas`);
  return sys;
}
