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
      user_id TEXT NOT NULL DEFAULT 'default',
      title TEXT NOT NULL DEFAULT 'Conversa com a Monika',
      summary TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    ALTER TABLE monika_sessions
    ADD COLUMN IF NOT EXISTS user_id TEXT NOT NULL DEFAULT 'default'
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_monika_sessions_user
    ON monika_sessions(user_id, updated_at DESC)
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
      user_id TEXT NOT NULL DEFAULT 'default',
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      embedding VECTOR(2048),
      importance INT NOT NULL DEFAULT 5,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    ALTER TABLE monika_memories
    ADD COLUMN IF NOT EXISTS user_id TEXT NOT NULL DEFAULT 'default'
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_monika_memories_user_kind
    ON monika_memories(user_id, kind, updated_at DESC)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS monika_followups (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      chain_count INT NOT NULL DEFAULT 1,
      trigger_at TIMESTAMPTZ NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_monika_followups_pending
    ON monika_followups(user_id, session_id, status, trigger_at)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS monika_prs (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'default',
      branch TEXT NOT NULL,
      title TEXT NOT NULL,
      pr_url TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS monika_projects (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'default',
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT 'typescript',
      repo_url TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS monika_twitter_posts (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'default',
      tweet_id TEXT NOT NULL DEFAULT '',
      author TEXT NOT NULL DEFAULT 'monika',
      direction TEXT NOT NULL DEFAULT 'post',
      content TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS monika_twitter_follow_queue (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'default',
      handle TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      followed_at TIMESTAMPTZ
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_monika_follow_queue_user
    ON monika_twitter_follow_queue(user_id, status, created_at)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS monika_activity (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'idle',
      label TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  schemaInitialized = true;
}
