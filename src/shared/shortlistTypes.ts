export type ShortlistSource = 'personal' | 'reranker' | 'ai' | 'hybrid';

export interface ShortlistRunReport {
  scored: number;
  skipped: number;
  usedPersonal: boolean;
  usedReranker: boolean;
  usedAi: boolean;
  aiProvider: string | null;
  topScore: number | null;
}

export interface ShortlistStatusResponse {
  embedding: {
    modelId: string;
    space: string;
    state: string;
    onnxPipelineLoaded: boolean;
  };
  reranker: {
    modelId: string;
    state: string;
    loaded: boolean;
    lastError: string | null;
  };
  personalTraining: {
    positiveCount: number;
    negativeCount: number;
    ready: boolean;
  };
  inboxScoredCount: number;
  inboxTotalCount: number;
  aiProvider: {
    groqConfigured: boolean;
    groqMaskedKey: string | null;
    groqModel: string;
    geminiConfigured: boolean;
    textAiConfigured: boolean;
  };
}

export interface GroqConfigStatus {
  configured: boolean;
  maskedKey: string | null;
  model: string;
}
