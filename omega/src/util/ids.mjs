import crypto from 'node:crypto';
export const newId = (prefix) => `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
export const now = () => new Date().toISOString();
export const clip = (s, n = 4000) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + `\n…[cortado: ${s.length - n} caracteres a mais]` : s; };
export const slug = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
