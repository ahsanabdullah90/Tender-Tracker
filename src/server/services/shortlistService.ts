import type { ShortlistRunReport, ShortlistSource, ShortlistStatusResponse } from '../../shared/shortlistTypes.js';
import {
  getAllDomainTracks,
  getDeepSeekApiKey,
  getGeminiApiKey,
  getGroqConfig,
  getInboxTendersForShortlist,
  getShortlistSummaryStats,
  getShortlistTrainingSamples,
  listKnowledgeCards,
  updateTenderShortlistScores,
  type InboxShortlistCandidateRow,
  type TenderShortlistUpdate
} from '../db/index.js';
import { safeJsonParse } from '../db/connection.js';
import { getEmbeddingEngineStatus } from '../domain/embeddingService.js';
import { MIN_POSITIVE_TRAINING_SAMPLES, scoreWithPersonalHistory } from '../domain/personalShortlister.js';
import {
  getRerankerStatus,
  initRerankerModel,
  isRerankerAvailable,
  scoreCrossEncoderPairs
} from '../domain/rerankerService.js';
import { tryConsumeDailyAiText } from './ingestBudget.js';
import { generateWithFallback, getAiClient } from './ocrService.js';
import { parseAiJsonObject } from './ocrResponseParser.js';
import { callTextAiCompletion, type TextAiFetchFn } from './textAiClient.js';

interface AiShortlistItem {
  id: string;
  score: number;
  reason: string;
}

function maskKeySafe(key?: string | null): string | null {
  if (!key) return null;
  return key.length > 8 ? `${key.slice(0, 4)}••••${key.slice(-4)}` : '••••••••';
}

function buildCapabilityProfile(): string {
  const activeTracks = getAllDomainTracks().filter(t => t.is_active === 1);
  const trackSummary = activeTracks.map(t => `${t.name} (${t.positive_keywords.slice(0, 8).join(', ')})`).join('; ');
  const cards = listKnowledgeCards({ verifiedOnly: true }).slice(0, 12);
  const cardSummary = cards.map(c => `${c.card_type}: ${c.title}`).join('; ');
  return [
    trackSummary ? `Target sectors: ${trackSummary}` : 'Target sectors: General public procurement in Pakistan',
    cardSummary ? `Verified firm capabilities: ${cardSummary}` : ''
  ]
    .filter(Boolean)
    .join('\n');
}

function parseAiShortlistResponse(raw: string | null | undefined, validIds: Set<string>): Map<string, AiShortlistItem> {
  const map = new Map<string, AiShortlistItem>();
  const parsed = parseAiJsonObject<{ items?: unknown; scores?: unknown }>(raw);
  const rawList = Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed?.scores) ? parsed.scores : [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || !validIds.has(id)) continue;
    const scoreNum = Number(item.score);
    if (!Number.isFinite(scoreNum)) continue;
    const clamped = Math.max(0, Math.min(100, Math.round(scoreNum)));
    const reason = typeof item.reason === 'string' && item.reason.trim() ? item.reason.trim().slice(0, 180) : 'AI fit';
    map.set(id, { id, score: clamped, reason });
  }
  return map;
}

async function scoreBatchWithFreeCloudAi(
  batch: InboxShortlistCandidateRow[],
  capabilityProfile: string,
  fetchFn?: TextAiFetchFn
): Promise<{ provider: string | null; scores: Map<string, AiShortlistItem> }> {
  if (batch.length === 0) return { provider: null, scores: new Map() };

  const groq = getGroqConfig();
  const geminiKey = getGeminiApiKey();
  const deepSeekKey = getDeepSeekApiKey();
  if (!groq.apiKey && !geminiKey && !deepSeekKey) {
    return { provider: null, scores: new Map() };
  }
  if (!tryConsumeDailyAiText()) {
    return { provider: null, scores: new Map() };
  }

  const validIds = new Set(batch.map(t => t.id));
  const payload = batch.map(t => ({
    id: t.id,
    title: t.title.slice(0, 180),
    organization: (t.organization || '').slice(0, 100),
    portal: t.portal_name,
    tracks: safeJsonParse<string[]>(t.domain_tracks, []),
    estimated_value: t.estimated_value,
    summary: (t.description || '').replace(/\s+/g, ' ').trim().slice(0, 220)
  }));

  const systemPrompt =
    'You triage Pakistani public procurement notices for a bidding firm. Score each tender 0-100 for commercial fit and give a concise <= 15 word reason. Return strictly valid JSON: {"items":[{"id":"...","score":85,"reason":"..."}]}.';
  const userPrompt = `${capabilityProfile}\n\nTenders to score:\n${JSON.stringify(payload)}`;

  if (groq.apiKey) {
    const raw = await callTextAiCompletion(
      {
        systemPrompt,
        userPrompt,
        jsonMode: true,
        temperature: 0.1,
        maxTokens: 1500,
        timeoutMs: 30_000,
        privacyClass: 'public_tender',
        fetchFn
      },
      { apiKey: groq.apiKey, baseUrl: groq.baseUrl, model: groq.model }
    );
    const parsed = parseAiShortlistResponse(raw, validIds);
    if (parsed.size > 0) return { provider: `groq:${groq.model}`, scores: parsed };
  }

  if (geminiKey) {
    try {
      const ai = getAiClient(geminiKey);
      const raw = await generateWithFallback(ai, {
        contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }],
        config: { responseMimeType: 'application/json' }
      });
      const parsed = parseAiShortlistResponse(raw, validIds);
      if (parsed.size > 0) return { provider: 'gemini', scores: parsed };
    } catch {
      // Fall through to Text AI if configured
    }
  }

  if (deepSeekKey) {
    const raw = await callTextAiCompletion({
      systemPrompt,
      userPrompt,
      jsonMode: true,
      temperature: 0.1,
      maxTokens: 1500,
      timeoutMs: 30_000,
      privacyClass: 'public_tender',
      fetchFn
    });
    const parsed = parseAiShortlistResponse(raw, validIds);
    if (parsed.size > 0) return { provider: 'text_ai', scores: parsed };
  }

  return { provider: null, scores: new Map() };
}

function combineSignals(params: {
  personal: { score: number; reason: string } | null;
  rerankScore: number | null;
  ai: AiShortlistItem | null;
}): { score: number; reason: string; source: ShortlistSource } | null {
  const { personal, rerankScore, ai } = params;
  const parts: Array<{ weight: number; score: number }> = [];
  if (ai) parts.push({ weight: 0.5, score: ai.score });
  if (personal) parts.push({ weight: 0.3, score: personal.score });
  if (rerankScore !== null) parts.push({ weight: 0.2, score: rerankScore });

  if (parts.length === 0) return null;
  const totalWeight = parts.reduce((sum, p) => sum + p.weight, 0);
  const blended = Math.round(parts.reduce((sum, p) => sum + p.score * p.weight, 0) / totalWeight);

  let source: ShortlistSource;
  if (parts.length > 1) {
    source = 'hybrid';
  } else if (ai) {
    source = 'ai';
  } else if (personal) {
    source = 'personal';
  } else {
    source = 'reranker';
  }

  const reasons: string[] = [];
  if (ai) reasons.push(ai.reason);
  if (personal) reasons.push(personal.reason);
  if (rerankScore !== null) reasons.push(`Semantic reranker ${rerankScore}%`);

  return {
    score: Math.max(0, Math.min(100, blended)),
    reason: reasons.join(' · '),
    source
  };
}

/**
 * Runs Inbox shortlisting across open tenders using up to three complementary signals:
 * 1) Personal Tracked/Won vs. Passed history (`personalShortlister`),
 * 2) Local ONNX cross-encoder reranker (`Xenova/ms-marco-MiniLM-L-6-v2`),
 * 3) Free-tier Cloud AI batch triage (Groq -> Gemini Flash-Lite -> Text AI) when `mode !== 'local'`.
 */
export async function runInboxShortlist(
  opts: {
    mode?: 'auto' | 'local' | 'ai';
    limit?: number;
    onlyUnscored?: boolean;
    fetchFn?: TextAiFetchFn;
  } = {}
): Promise<ShortlistRunReport> {
  const mode = opts.mode ?? 'auto';
  const candidates = getInboxTendersForShortlist({
    limit: opts.limit ?? 60,
    onlyUnscored: opts.onlyUnscored ?? false
  });
  if (candidates.length === 0) {
    return {
      scored: 0,
      skipped: 0,
      usedPersonal: false,
      usedReranker: false,
      usedAi: false,
      aiProvider: null,
      topScore: null
    };
  }

  const samples = getShortlistTrainingSamples();
  const capabilityProfile = buildCapabilityProfile();

  if (mode !== 'ai' && !isRerankerAvailable()) {
    await initRerankerModel().catch(() => false);
  }

  let rerankScores: number[] | null = null;
  if (mode !== 'ai' && isRerankerAvailable()) {
    const docs = candidates.map(c =>
      `${c.title}. ${c.organization || ''}. ${(c.description || '').slice(0, 400)}`.trim()
    );
    rerankScores = await scoreCrossEncoderPairs(capabilityProfile, docs);
  }

  const aiScores = new Map<string, AiShortlistItem>();
  let aiProvider: string | null = null;
  if (mode !== 'local') {
    const BATCH_SIZE = 15;
    for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
      const batch = candidates.slice(i, i + BATCH_SIZE);
      const res = await scoreBatchWithFreeCloudAi(batch, capabilityProfile, opts.fetchFn);
      if (res.provider && !aiProvider) aiProvider = res.provider;
      for (const [id, item] of res.scores) {
        aiScores.set(id, item);
      }
      if (!res.provider) break;
    }
  }

  const updates: TenderShortlistUpdate[] = [];
  let usedPersonal = false;
  let usedReranker = false;
  let usedAi = false;
  let skipped = 0;
  let topScore: number | null = null;

  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    const personal =
      mode !== 'ai'
        ? scoreWithPersonalHistory(
            {
              id: cand.id,
              title: cand.title,
              organization: cand.organization,
              description: cand.description,
              embedding: cand.embedding
            },
            samples
          )
        : null;
    const rerankScore = rerankScores ? rerankScores[i] : null;
    const ai = aiScores.get(cand.id) ?? null;

    if (personal) usedPersonal = true;
    if (rerankScore !== null) usedReranker = true;
    if (ai) usedAi = true;

    const combined = combineSignals({ personal, rerankScore, ai });
    if (!combined) {
      skipped++;
      continue;
    }

    if (topScore === null || combined.score > topScore) topScore = combined.score;
    updates.push({
      id: cand.id,
      score: combined.score,
      reason: combined.reason,
      source: combined.source
    });
  }

  const scored = updateTenderShortlistScores(updates);
  return {
    scored,
    skipped,
    usedPersonal,
    usedReranker,
    usedAi,
    aiProvider,
    topScore
  };
}

/** Fast post-scan hook: scores newly discovered Inbox tenders locally with zero cloud calls. */
export async function refreshLocalShortlist(limit: number = 60): Promise<ShortlistRunReport> {
  return runInboxShortlist({ mode: 'local', limit, onlyUnscored: true });
}

export function getShortlistStatus(): ShortlistStatusResponse {
  const emb = getEmbeddingEngineStatus();
  const reranker = getRerankerStatus();
  const stats = getShortlistSummaryStats();
  const groq = getGroqConfig();
  return {
    embedding: {
      modelId: emb.modelId,
      space: emb.space,
      state: emb.state,
      onnxPipelineLoaded: emb.onnxPipelineLoaded
    },
    reranker,
    personalTraining: {
      positiveCount: stats.positiveCount,
      negativeCount: stats.negativeCount,
      ready: stats.positiveCount >= MIN_POSITIVE_TRAINING_SAMPLES
    },
    inboxScoredCount: stats.inboxScoredCount,
    inboxTotalCount: stats.inboxTotalCount,
    aiProvider: {
      groqConfigured: Boolean(groq.apiKey),
      groqMaskedKey: maskKeySafe(groq.apiKey),
      groqModel: groq.model,
      geminiConfigured: Boolean(getGeminiApiKey()),
      textAiConfigured: Boolean(getDeepSeekApiKey())
    }
  };
}
