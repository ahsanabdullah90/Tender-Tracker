/** Shared TypeScript interfaces for Phase 3 Bid Prep and Phase 4 AI Token/Spend Telemetry. */

export interface AiUsageBucket {
  calls: number;
  promptTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  completionTokens: number;
  cacheHitRatePct: number;
  estimatedCostUsd: number;
}

export interface AiUsageToolBreakdown {
  toolId: string;
  calls: number;
  promptTokens: number;
  cacheHitTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
}

export interface AiUsageModelBreakdown {
  model: string;
  calls: number;
  promptTokens: number;
  cacheHitTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
}

export interface AiUsageSummary {
  pktDate: string;
  days: number;
  today: AiUsageBucket;
  period: AiUsageBucket;
  byTool: AiUsageToolBreakdown[];
  byModel: AiUsageModelBreakdown[];
}

export interface BidPrepStepsSummary {
  leadAssigned: boolean;
  gapAnalysisRan: boolean;
  formsDetected: boolean;
  pack1Generated: boolean;
  technicalPackGenerated: boolean;
}
