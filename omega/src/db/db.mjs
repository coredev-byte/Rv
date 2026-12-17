// Banco de dados do OMEGA (SQLite nativo do Node, arquivo em data/omega.db).
// Guarda agentes, missões, tarefas, mensagens, memória (com busca FTS5), chamadas de
// ferramentas, aprovações humanas, fontes, uso de modelos e logs.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  spec TEXT NOT NULL,              -- JSON completo do agente
  builtin INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  test_status TEXT,                -- aprovado | reprovado | nao_testado
  test_report TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS missions (
  id TEXT PRIMARY KEY,
  title TEXT,
  request TEXT NOT NULL,
  status TEXT NOT NULL,            -- planejando | executando | revisando | debatendo | consolidando | concluida | falhou | cancelada
  plan TEXT,
  result TEXT,
  confidence REAL,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL,
  key TEXT NOT NULL,               -- id curto dentro do plano (t1, t2…)
  agent_id TEXT NOT NULL,
  title TEXT NOT NULL,
  instructions TEXT NOT NULL,
  depends_on TEXT NOT NULL DEFAULT '[]',
  kind TEXT NOT NULL DEFAULT 'trabalho', -- trabalho | revisao | correcao | debate
  status TEXT NOT NULL,            -- pendente | executando | concluida | falhou | cancelada
  output TEXT,
  confidence REAL,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS tasks_mission ON tasks(mission_id);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  mission_id TEXT,
  from_agent TEXT NOT NULL,
  to_agent TEXT,                   -- null = mural da missão (todos)
  kind TEXT NOT NULL,              -- direta | ajuda | resposta | repasse | descoberta | revisao | debate | sistema
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_mission ON messages(mission_id);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,             -- global | usuario | agente:<id> | missao:<id>
  kind TEXT NOT NULL,              -- fato | decisao | preferencia | documento | pesquisa | aprendizado | projeto | nota
  content TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  source TEXT,
  author TEXT NOT NULL,
  confidence REAL,
  created_at TEXT NOT NULL,
  expires_at TEXT
);
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(content, tags, content='memories', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, content, tags) VALUES (new.rowid, new.content, new.tags);
END;
CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, content, tags) VALUES('delete', old.rowid, old.content, old.tags);
END;
CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, content, tags) VALUES('delete', old.rowid, old.content, old.tags);
  INSERT INTO memories_fts(rowid, content, tags) VALUES (new.rowid, new.content, new.tags);
END;

CREATE TABLE IF NOT EXISTS tool_calls (
  id TEXT PRIMARY KEY,
  mission_id TEXT, task_id TEXT, agent_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  input TEXT, output TEXT,
  status TEXT NOT NULL,            -- ok | erro | negada | nao_configurada
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tool_calls_mission ON tool_calls(mission_id);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  mission_id TEXT, task_id TEXT, agent_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  input TEXT,
  reason TEXT,
  status TEXT NOT NULL,            -- pendente | aprovada | negada | expirada
  note TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  mission_id TEXT, task_id TEXT, agent_id TEXT,
  url TEXT NOT NULL, title TEXT,
  via TEXT,                        -- ferramenta que trouxe a fonte
  retrieved_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS debates (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  status TEXT NOT NULL,
  rounds TEXT NOT NULL DEFAULT '[]',
  verdict TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS llm_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mission_id TEXT, agent_id TEXT,
  provider TEXT, model TEXT, purpose TEXT,
  input_tokens INTEGER, output_tokens INTEGER,
  duration_ms INTEGER, ok INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level TEXT NOT NULL, scope TEXT, message TEXT NOT NULL, data TEXT,
  created_at TEXT NOT NULL
);
`;

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  db.exec(`INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', '1')`);
  return db;
}

// Pequenos atalhos para não repetir prepare() em todo lugar.
export const all = (db, sql, ...p) => db.prepare(sql).all(...p);
export const get = (db, sql, ...p) => db.prepare(sql).get(...p);
export const run = (db, sql, ...p) => db.prepare(sql).run(...p);
export const json = (s, fallback = null) => { try { return s == null ? fallback : JSON.parse(s); } catch { return fallback; } };
