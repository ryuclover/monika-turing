import { neon } from "@neondatabase/serverless";

export function getSql() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL não configurada.");
  }
  return neon(url);
}

let schemaInitialized = false;

export async function ensureSchema() {
  if (schemaInitialized) return;
  const sql = getSql();

  await sql`CREATE EXTENSION IF NOT EXISTS vector`;

  await sql`
    CREATE TABLE IF NOT EXISTS monika_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT 'Conversa com a Monika',
      summary TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS monika_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES monika_sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      mood TEXT NOT NULL DEFAULT 'sweet',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_monika_messages_session
    ON monika_messages(session_id, created_at ASC)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS monika_memories (
      id SERIAL PRIMARY KEY,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      embedding VECTOR(2048),
      importance INT NOT NULL DEFAULT 5,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  schemaInitialized = true;
}
