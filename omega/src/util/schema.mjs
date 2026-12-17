// Validador de JSON Schema (subconjunto usado pelo OMEGA: type, properties, required,
// additionalProperties, enum, items, minimum, maximum, minLength, maxLength, maxItems).
export function validate(schema, value, at = '$') {
  const errors = [];
  check(schema, value, at, errors);
  return errors;
}

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (Number.isInteger(v)) return 'integer';
  return typeof v;
}

function check(s, v, at, errors) {
  if (!s) return;
  if (s.type) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    const t = typeOf(v);
    const ok = types.some((x) => x === t || (x === 'number' && t === 'integer'));
    if (!ok) { errors.push(`${at}: esperado ${types.join('|')}, veio ${t}`); return; }
  }
  if (s.enum && !s.enum.includes(v)) errors.push(`${at}: valor fora da lista (${s.enum.join(', ')})`);
  if (typeof v === 'string') {
    if (s.minLength != null && v.length < s.minLength) errors.push(`${at}: texto curto demais`);
    if (s.maxLength != null && v.length > s.maxLength) errors.push(`${at}: texto longo demais (máx ${s.maxLength})`);
  }
  if (typeof v === 'number') {
    if (s.minimum != null && v < s.minimum) errors.push(`${at}: menor que ${s.minimum}`);
    if (s.maximum != null && v > s.maximum) errors.push(`${at}: maior que ${s.maximum}`);
  }
  if (Array.isArray(v)) {
    if (s.maxItems != null && v.length > s.maxItems) errors.push(`${at}: itens demais (máx ${s.maxItems})`);
    if (s.items) v.forEach((x, i) => check(s.items, x, `${at}[${i}]`, errors));
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const r of s.required || []) if (v[r] === undefined) errors.push(`${at}.${r}: obrigatório`);
    const props = s.properties || {};
    for (const [k, x] of Object.entries(v)) {
      if (props[k]) check(props[k], x, `${at}.${k}`, errors);
      else if (s.additionalProperties === false) errors.push(`${at}.${k}: campo não permitido`);
    }
  }
}

// Extrai o primeiro objeto JSON de um texto (modelos locais às vezes cercam com ```json).
export function parseJsonLoose(text) {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text); } catch {}
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) { try { return JSON.parse(fence[1]); } catch {} }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) { try { return JSON.parse(text.slice(start, end + 1)); } catch {} }
  return null;
}
