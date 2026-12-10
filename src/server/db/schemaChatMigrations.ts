import type Database from 'better-sqlite3';
import type { Migration } from './migrations.js';
import {
  PREVIOUS_RECOMMENDED_ROUTING,
  RECOMMENDED_TOOL_ROUTING,
  type AiToolRouteConfig
} from '../../shared/aiTools.js';

const ROUTE_KEYS: (keyof AiToolRouteConfig)[] = [
  'enabled',
  'provider',
  'model',
  'fallbackProvider',
  'fallbackModel',
  'protocol'
];

function sameRoute(a: AiToolRouteConfig | undefined, b: AiToolRouteConfig | undefined): boolean {
  if (!a || !b) return false;
  return ROUTE_KEYS.every(k => (a[k] ?? null) === (b[k] ?? null));
}

/**
 * Moves saved feature choices that still equal the old DeepSeek-first recommendation (Auto-Brief,
 * Scraper Self-Healing) to the new Haiku-first one. Anything the operator changed by hand stays.
 */
export function migrateSavedRoutingToHaikuFirst(database: Database.Database): number {
  const row = database.prepare(`SELECT value FROM app_settings WHERE key = 'text_ai_tool_models'`).get() as
    { value: string | null } | undefined;
  if (!row?.value) return 0;
  let saved: Record<string, AiToolRouteConfig>;
  try {
    saved = JSON.parse(row.value) as Record<string, AiToolRouteConfig>;
  } catch {
    /* malformed setting: the routing repo already ignores it */
    return 0;
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return 0;
  let moved = 0;
  for (const [toolId, previous] of Object.entries(PREVIOUS_RECOMMENDED_ROUTING)) {
    const next = RECOMMENDED_TOOL_ROUTING[toolId as keyof typeof RECOMMENDED_TOOL_ROUTING];
    if (next && sameRoute(saved[toolId], previous)) {
      saved[toolId] = { ...next };
      moved++;
    }
  }
  if (moved > 0) {
    database.prepare(`UPDATE app_settings SET value = ? WHERE key = 'text_ai_tool_models'`).run(JSON.stringify(saved));
  }
  return moved;
}

/** Schema migration v18 (2026-12-10): tender document chat, and Haiku-first saved routing. */
export const CHAT_MIGRATIONS: readonly Migration[] = [
  {
    version: 18,
    name: 'tender_document_chat',
    up: database => {
      database.exec(`
        -- Page-tagged text of a tender's documents; rebuilt when the document list changes.
        CREATE TABLE IF NOT EXISTS tender_chat_corpus (
          tender_id TEXT PRIMARY KEY REFERENCES tenders(id) ON DELETE CASCADE,
          fingerprint TEXT NOT NULL,
          text TEXT NOT NULL,
          token_estimate INTEGER NOT NULL,
          built_at TEXT NOT NULL
        );
        -- Embedded pieces of a large corpus, used to send only the relevant pages.
        CREATE TABLE IF NOT EXISTS tender_chat_chunks (
          tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
          chunk_index INTEGER NOT NULL,
          page_tag TEXT NOT NULL,
          content TEXT NOT NULL,
          embedding BLOB,
          PRIMARY KEY (tender_id, chunk_index)
        );
        CREATE TABLE IF NOT EXISTS tender_chat_messages (
          id TEXT PRIMARY KEY,
          tender_id TEXT NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
          question TEXT NOT NULL,
          answer TEXT NOT NULL,
          citations TEXT NOT NULL DEFAULT '[]',
          model TEXT,
          prompt_tokens INTEGER,
          cache_hit_tokens INTEGER,
          completion_tokens INTEGER,
          mode TEXT NOT NULL DEFAULT 'full',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tender_chat_messages_tender ON tender_chat_messages(tender_id, created_at);
      `);
      migrateSavedRoutingToHaikuFirst(database);
    }
  }
];
