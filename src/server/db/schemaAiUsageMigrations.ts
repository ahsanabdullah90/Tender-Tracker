import type { Migration } from './migrations.js';

/** Schema migrations v15 onwards: Phase 4 AI token, cache-hit, and spend telemetry log. */
export const AI_USAGE_MIGRATIONS: readonly Migration[] = [
  {
    version: 15,
    name: 'ai_usage_telemetry_log',
    up: database => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS ai_usage_logs (
          id TEXT PRIMARY KEY,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          pkt_date TEXT NOT NULL,
          tool_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          prompt_tokens INTEGER NOT NULL DEFAULT 0,
          cache_hit_tokens INTEGER NOT NULL DEFAULT 0,
          cache_miss_tokens INTEGER NOT NULL DEFAULT 0,
          completion_tokens INTEGER NOT NULL DEFAULT 0,
          estimated_cost_usd REAL NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_pkt_date ON ai_usage_logs(pkt_date);
        CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_created_at ON ai_usage_logs(created_at);
      `);
    }
  }
];
