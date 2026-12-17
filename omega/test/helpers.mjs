// Provedor de modelo ROTEIRIZADO — só para testes automatizados. Não é usado em produção:
// permite testar orquestração, ferramentas e memória sem gastar chamadas reais de IA.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { createSystem } from '../src/system.mjs';

export class ScriptedProvider {
  constructor(handler) { this.name = 'roteirizado'; this.model = 'roteiro'; this.handler = handler; this.calls = []; this.supportsServerWebTools = false; this.supportsVision = false; }
  async chat(args) {
    this.calls.push(args);
    const out = await this.handler(args, this.calls.length);
    if (out.content) return { stop_reason: out.content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: { input_tokens: 10, output_tokens: 5 }, ...out };
    throw new Error('roteiro sem resposta');
  }
}

export const text = (t) => ({ content: [{ type: 'text', text: t }] });
export const jsonText = (o) => text(JSON.stringify(o));
let n = 0;
export const call = (name, input) => ({ type: 'tool_use', id: `tu_${++n}`, name, input });
export const tools = (...calls) => ({ content: calls });
export const submit = (output, extra = {}) => tools(call('submit_result', { summary: output.slice(0, 80), output, confidence: 0.8, facts: [], hypotheses: [], ...extra }));

// Quem está falando numa chamada: id do agente tirado do prompt de sistema.
export function speaker(args) {
  const m = /Você é (.+?), /.exec(args.system || '');
  return m ? m[1] : null;
}
export const lastUser = (args) => {
  const m = args.messages.at(-1);
  return typeof m.content === 'string' ? m.content : m.content.map((b) => b.text || b.content || '').join('\n');
};
export const firstUser = (args) => (typeof args.messages[0].content === 'string' ? args.messages[0].content : '');
export const isFirstTurn = (args) => args.messages.length === 1;

export async function makeSystem(handler, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-test-'));
  const cfg = loadConfig({ dataDir: dir, workspaceDir: path.join(dir, 'ws'), ...overrides });
  cfg.dataDir = dir; cfg.workspaceDir = path.join(dir, 'ws');
  const provider = new ScriptedProvider(handler);
  const sys = await createSystem(cfg, { provider, dbFile: path.join(dir, 'omega.db') });
  return { sys, provider, dir };
}
