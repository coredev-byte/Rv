// Adaptadores de modelo contra servidores HTTP falsos: confere o formato das requisições
// e a conversão das respostas (sem chamar as APIs reais).
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { AnthropicProvider, OllamaProvider } from '../src/llm/providers.mjs';

function fakeServer(handler) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    seen.push({ url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(handler(seen.at(-1))));
  }).listen(0);
  return { server, seen, url: `http://127.0.0.1:${server.address().port}` };
}

test('Claude: pensamento adaptativo, esforço, ferramentas, busca nativa, reserva e JSON', async () => {
  const f = fakeServer(() => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu_1', name: 'read_file', input: { path: 'a' } }], stop_reason: 'tool_use', stop_details: null, usage: { input_tokens: 3, output_tokens: 2 } }));
  try {
    const p = new AnthropicProvider({ model: 'claude-opus-5-5', effort: { specialist: 'medium' }, maxTokens: 16000, fallbacks: true, serverWebTools: true, baseURL: f.url }, 'chave-falsa');
    const r = await p.chat({ system: 'sys', messages: [{ role: 'user', content: 'oi' }], tools: [{ name: 'read_file', description: 'd', input_schema: { type: 'object', properties: {} } }], webTools: true, purpose: 'specialist' });
    assert.equal(r.stop_reason, 'tool_use');
    const { body, headers, url } = f.seen[0];
    assert.match(url, /\/v1\/messages/);
    assert.equal(body.model, 'claude-opus-5-5');
    assert.deepEqual(body.thinking, { type: 'adaptive' });
    assert.equal(body.output_config.effort, 'medium');
    assert.equal(body.fallbacks, 'default');
    assert.match(headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
    assert.deepEqual(body.tools.map((t) => t.type || t.name), ['read_file', 'web_search_20260318', 'web_fetch_20260318']);
    await p.chat({ system: 's', messages: [{ role: 'user', content: 'x' }], jsonSchema: { type: 'object' }, purpose: 'core' });
    assert.deepEqual(f.seen[1].body.output_config.format, { type: 'json_schema', schema: { type: 'object' } });
  } finally { f.server.close(); }
});

test('Ollama: converte mensagens, ferramentas e chamadas de ferramenta', async () => {
  const f = fakeServer(() => ({ message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'write_file', arguments: { path: 'a.txt', content: 'oi' } } }] }, prompt_eval_count: 7, eval_count: 3 }));
  try {
    const p = new OllamaProvider({ baseUrl: f.url, model: 'qwen2.5:7b', numCtx: 8192 });
    const r = await p.chat({
      system: 'sys',
      messages: [
        { role: 'user', content: 'faça' },
        { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 'x1', name: 'list_files', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x1', content: 'a.txt', is_error: false }] },
      ],
      tools: [{ name: 'write_file', description: 'd', input_schema: { type: 'object', properties: {} } }],
    });
    const b = f.seen[0].body;
    assert.deepEqual(b.messages.map((m) => m.role), ['system', 'user', 'assistant', 'tool']);
    assert.equal(b.messages[2].tool_calls[0].function.name, 'list_files');
    assert.equal(b.messages[3].tool_name, 'list_files');
    assert.equal(b.tools[0].function.name, 'write_file');
    assert.equal(r.stop_reason, 'tool_use');
    assert.deepEqual(r.content[0].input, { path: 'a.txt', content: 'oi' });
    assert.equal(r.usage.input_tokens, 7);
  } finally { f.server.close(); }
});
