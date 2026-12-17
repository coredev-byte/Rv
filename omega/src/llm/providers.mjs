// Integração com modelos de IA. Formato interno = formato da Messages API do Claude
// (blocos text / tool_use / tool_result). O adaptador do Ollama converte de/para esse formato.
//
// Provedores:
//   anthropic — Claude via SDK oficial (@anthropic-ai/sdk), pensamento adaptativo, esforço
//               por tipo de chamada, busca/leitura web nativas, reserva em caso de recusa.
//   ollama    — modelo local (http://127.0.0.1:11434), com tool calling.
//   none      — nenhum modelo: toda chamada falha com explicação de como configurar.
import Anthropic from '@anthropic-ai/sdk';
import { run } from '../db/db.mjs';
import { now } from '../util/ids.mjs';
import { parseJsonLoose, validate } from '../util/schema.mjs';

export class LLMUnavailable extends Error {}

export class AnthropicProvider {
  constructor(cfg, apiKey) {
    this.name = 'anthropic';
    this.cfg = cfg;
    this.model = cfg.model;
    this.client = new Anthropic({ ...(apiKey ? { apiKey } : {}), ...(cfg.baseURL ? { baseURL: cfg.baseURL } : {}) });
    this.supportsServerWebTools = !!cfg.serverWebTools;
    this.supportsVision = true;
  }

  async chat({ system, messages, tools = [], purpose = 'specialist', webTools = false, jsonSchema = null, signal }) {
    const effort = this.cfg.effort?.[purpose] || 'medium';
    const params = {
      model: this.model,
      max_tokens: this.cfg.maxTokens || 16000,
      system,
      messages,
      thinking: { type: 'adaptive' },
      output_config: { effort },
    };
    const allTools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
    if (webTools && this.supportsServerWebTools) {
      allTools.push({ type: 'web_search_20260318', name: 'web_search', max_uses: 5 });
      allTools.push({ type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 5 });
    }
    if (allTools.length) params.tools = allTools;
    if (jsonSchema) params.output_config.format = { type: 'json_schema', schema: jsonSchema };
    try {
      const res = this.cfg.fallbacks
        ? await this.client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
        : await this.client.messages.create(params, { signal });
      return { content: res.content, stop_reason: res.stop_reason, stop_details: res.stop_details, usage: res.usage, model: res.model };
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) throw new LLMUnavailable('Claude recusou a credencial (401). Confira ANTHROPIC_API_KEY no .env ou rode `ant auth login`.');
      if (err instanceof Anthropic.RateLimitError) throw new Error('Limite de uso do Claude atingido (429). Tente de novo em instantes.');
      if (err instanceof Anthropic.APIConnectionError) throw new Error(`Sem conexão com a API do Claude: ${err.message}`);
      if (err instanceof Anthropic.APIError) throw new Error(`Erro da API do Claude (${err.status}): ${err.message}`);
      throw err;
    }
  }
}

export class OllamaProvider {
  constructor(cfg) {
    this.name = 'ollama';
    this.cfg = cfg;
    this.model = cfg.model;
    this.supportsServerWebTools = false;
    this.supportsVision = /llava|vision|gemma3|qwen2\.5vl|minicpm-v|llama3\.2-vision/i.test(cfg.model);
  }

  toOllama(system, messages) {
    const out = [];
    if (system) out.push({ role: 'system', content: system });
    const toolNames = new Map();
    for (const m of messages) {
      if (typeof m.content === 'string') { out.push({ role: m.role, content: m.content }); continue; }
      if (m.role === 'assistant') {
        const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
        const calls = m.content.filter((b) => b.type === 'tool_use');
        calls.forEach((c) => toolNames.set(c.id, c.name));
        out.push({ role: 'assistant', content: text, ...(calls.length ? { tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.input } })) } : {}) });
      } else {
        const texts = []; const images = [];
        for (const b of m.content) {
          if (b.type === 'tool_result') {
            const content = typeof b.content === 'string' ? b.content : (b.content || []).map((x) => x.text || '').join('\n');
            out.push({ role: 'tool', tool_name: toolNames.get(b.tool_use_id) || 'tool', content: (b.is_error ? 'ERRO: ' : '') + content });
          } else if (b.type === 'text') texts.push(b.text);
          else if (b.type === 'image' && b.source?.type === 'base64') images.push(b.source.data);
        }
        if (texts.length || images.length) out.push({ role: 'user', content: texts.join('\n'), ...(images.length ? { images } : {}) });
      }
    }
    return out;
  }

  async chat({ system, messages, tools = [], jsonSchema = null, signal }) {
    const body = {
      model: this.model,
      messages: this.toOllama(system, messages),
      stream: false,
      options: { num_ctx: this.cfg.numCtx || 16384 },
    };
    if (tools.length) body.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
    if (jsonSchema) body.format = jsonSchema;
    let res;
    try {
      res = await fetch(`${this.cfg.baseUrl}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    } catch (e) {
      throw new LLMUnavailable(`Ollama não respondeu em ${this.cfg.baseUrl} (${e.message}). Ele está aberto?`);
    }
    if (!res.ok) throw new Error(`Ollama respondeu ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    const content = [];
    if (data.message?.content) content.push({ type: 'text', text: data.message.content });
    for (const [i, c] of (data.message?.tool_calls || []).entries()) {
      let input = c.function?.arguments ?? {};
      if (typeof input === 'string') input = parseJsonLoose(input) ?? {};
      content.push({ type: 'tool_use', id: `ollama_${Date.now().toString(36)}_${i}`, name: c.function?.name, input });
    }
    return {
      content,
      stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
      usage: { input_tokens: data.prompt_eval_count || 0, output_tokens: data.eval_count || 0 },
      model: this.model,
    };
  }
}

class NoProvider {
  constructor(reason) { this.name = 'none'; this.model = null; this.reason = reason; this.supportsServerWebTools = false; this.supportsVision = false; }
  async chat() {
    throw new LLMUnavailable(`Nenhum modelo de IA configurado. ${this.reason} Configure ANTHROPIC_API_KEY no arquivo .env (ou rode \`ant auth login\`), ou instale o Ollama e rode \`ollama pull qwen2.5:7b\`.`);
  }
}

async function ollamaAvailable(baseUrl) {
  try {
    const r = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return null;
    return (await r.json()).models?.map((m) => m.name) || [];
  } catch { return null; }
}

export async function resolveProvider(cfg) {
  const want = cfg.llm.provider;
  if (want === 'anthropic' || (want === 'auto' && cfg.secrets.anthropic)) return new AnthropicProvider(cfg.llm.anthropic, cfg.secrets.anthropic);
  if (want === 'ollama' || want === 'auto') {
    const models = await ollamaAvailable(cfg.llm.ollama.baseUrl);
    if (models) {
      const o = { ...cfg.llm.ollama };
      if (models.length && !models.some((m) => m === o.model || m.startsWith(o.model + ':'))) {
        if (want === 'auto') o.model = models[0];
      }
      return new OllamaProvider(o);
    }
    if (want === 'ollama') return new NoProvider(`O Ollama não respondeu em ${cfg.llm.ollama.baseUrl}.`);
  }
  return new NoProvider('Não encontrei ANTHROPIC_API_KEY e o Ollama não está rodando.');
}

// Camada que registra uso (tokens, tempo, erros) de toda chamada de modelo.
export class LLM {
  constructor(provider, db, bus) { this.provider = provider; this.db = db; this.bus = bus; }
  get name() { return this.provider.name; }
  get model() { return this.provider.model; }
  get ready() { return this.provider.name !== 'none'; }
  get webTools() { return !!this.provider.supportsServerWebTools; }
  get vision() { return !!this.provider.supportsVision; }

  async chat(args) {
    const t0 = Date.now();
    const meta = args.meta || {};
    try {
      const res = await this.provider.chat(args);
      this.record(meta, args.purpose, res.usage, Date.now() - t0, true, res.model);
      return res;
    } catch (e) {
      this.record(meta, args.purpose, null, Date.now() - t0, false);
      throw e;
    }
  }

  record(meta, purpose, usage, ms, ok, model) {
    run(this.db, 'INSERT INTO llm_usage(mission_id, agent_id, provider, model, purpose, input_tokens, output_tokens, duration_ms, ok, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      meta.missionId || null, meta.agentId || null, this.provider.name, model || this.provider.model, purpose || null,
      usage?.input_tokens || 0, usage?.output_tokens || 0, ms, ok ? 1 : 0, now());
  }

  // Pede uma resposta JSON validada contra um schema (com uma tentativa de correção).
  async json({ system, prompt, schema, purpose = 'core', meta, signal }) {
    const messages = [{ role: 'user', content: prompt }];
    let lastErr = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.chat({ system, messages, jsonSchema: schema, purpose, meta, signal });
      if (res.stop_reason === 'refusal') throw new Error(`O modelo recusou a solicitação (${res.stop_details?.category || 'sem categoria'}).`);
      const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const obj = parseJsonLoose(text);
      const errs = obj ? validate(schema, obj) : ['a resposta não é um JSON válido'];
      if (!errs.length) return obj;
      lastErr = errs.slice(0, 6).join('; ');
      messages.push({ role: 'assistant', content: res.content });
      messages.push({ role: 'user', content: `O JSON não passou na validação: ${lastErr}. Responda somente com o JSON corrigido.` });
    }
    throw new Error(`Resposta do modelo fora do formato esperado: ${lastErr}`);
  }
}
