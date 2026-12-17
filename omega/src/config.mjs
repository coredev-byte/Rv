// Configuração do OMEGA: valores padrão < omega.config.json < variáveis de ambiente (.env).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadDotEnv(file = path.join(ROOT, '.env')) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2].replace(/^["']|["']$/g, '');
    if (v && process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

export const DEFAULTS = {
  host: '127.0.0.1',
  port: 4747,
  dataDir: 'data',
  workspaceDir: 'workspace',
  llm: {
    // auto: usa Claude se houver credencial, senão Ollama se estiver rodando, senão nenhum.
    provider: 'auto',
    anthropic: {
      model: 'claude-opus-5-5',
      effort: { core: 'high', specialist: 'medium', review: 'medium', consult: 'low' },
      maxTokens: 16000,
      // Se o Claude recusar por segurança, a API tenta de novo num modelo reserva (beta server-side-fallback).
      fallbacks: true,
      // Busca e leitura de páginas nativas do Claude (registram as fontes automaticamente).
      serverWebTools: true,
    },
    ollama: { baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:7b', numCtx: 16384 },
  },
  orchestrator: {
    maxTasks: 10,         // subtarefas por missão
    concurrency: 4,       // agentes trabalhando ao mesmo tempo
    maxAgentSteps: 12,    // chamadas de modelo por agente por tarefa
    reviewRounds: 1,      // rodadas de revisão cruzada + correção
    consultDepth: 2,      // agente pode consultar agente que consulta agente (e para aí)
    taskRetries: 1,
  },
  debate: { maxRounds: 2, proposers: 2 },
  tools: {
    approvalTimeoutMs: 15 * 60 * 1000,
    runCode: { mode: 'process', timeoutMs: 20000, requireApproval: true, dockerImage: { node: 'node:22-alpine', python: 'python:3.13-alpine' } },
    fetch: { maxBytes: 2_000_000, timeoutMs: 20000 },
  },
};

function merge(a, b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return b === undefined ? a : b;
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = merge(a?.[k], b[k]);
  return out;
}

export function loadConfig(overrides = {}) {
  loadDotEnv();
  let file = {};
  const p = path.join(ROOT, 'omega.config.json');
  if (fs.existsSync(p)) file = JSON.parse(fs.readFileSync(p, 'utf8'));
  let cfg = merge(merge(DEFAULTS, file), overrides);
  const env = process.env;
  if (env.OMEGA_PORT) cfg.port = Number(env.OMEGA_PORT);
  if (env.OMEGA_HOST) cfg.host = env.OMEGA_HOST;
  if (env.OMEGA_PROVIDER) cfg.llm.provider = env.OMEGA_PROVIDER;
  if (env.OLLAMA_BASE_URL) cfg.llm.ollama.baseUrl = env.OLLAMA_BASE_URL;
  if (env.OLLAMA_MODEL) cfg.llm.ollama.model = env.OLLAMA_MODEL;
  cfg.secrets = {
    anthropic: env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || '',
    tavily: env.TAVILY_API_KEY || '',
    brave: env.BRAVE_API_KEY || '',
    openai: env.OPENAI_API_KEY || '',
  };
  cfg.token = env.OMEGA_TOKEN || '';
  cfg.dataDir = path.resolve(ROOT, cfg.dataDir);
  cfg.workspaceDir = path.resolve(ROOT, cfg.workspaceDir);
  return cfg;
}
