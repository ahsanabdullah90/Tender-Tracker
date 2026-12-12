import { describe, it, expect } from 'vitest';
import { DEFAULT_PRIORITY_WEIGHTS, priorityReasons, priorityScore } from '../../src/shared/priorityModel.js';
import {
  MIN_DECISIONS_FOR_LEARNING,
  trainPriorityModel,
  type TrainingDecision
} from '../../src/server/domain/priorityLearner.js';

const NOW = Date.parse('2026-12-12T10:00:00Z');
const DAY = 86_400_000;

function decision(idx: number, overrides: Partial<TrainingDecision> = {}): TrainingDecision {
  return {
    tenderId: `td-${idx}`,
    decision: 'track',
    decidedAt: new Date(NOW - idx * DAY).toISOString(),
    matchScore: 70,
    fitScore: null,
    daysToDeadline: 12,
    domainTracks: ['Solar'],
    matchedKeywords: ['solar'],
    portalId: 'epms_ppra',
    organization: 'Sukkur IBA University',
    estimatedValue: 'PKR 80,000,000',
    ...overrides
  };
}

describe('Priority learner (ML from triage_decisions)', () => {
  it('stays inactive with default weights until minimum samples and both classes are met', () => {
    const few = Array.from({ length: MIN_DECISIONS_FOR_LEARNING - 1 }, (_, i) =>
      decision(i, { decision: i % 2 === 0 ? 'track' : 'pass' })
    );
    const rFew = trainPriorityModel(few, { nowMs: NOW });
    expect(rFew.active).toBe(false);
    expect(rFew.confidence).toBe(0);
    expect(rFew.weights).toEqual(DEFAULT_PRIORITY_WEIGHTS);
    expect(rFew.cvAuc).toBeNull();

    const oneSided = Array.from({ length: 14 }, (_, i) => decision(i, { decision: i < 2 ? 'pass' : 'track' }));
    const rOneSided = trainPriorityModel(oneSided, { nowMs: NOW });
    expect(rOneSided.active).toBe(false);
    expect(rOneSided.positiveDecisions).toBe(12);
    expect(rOneSided.negativeDecisions).toBe(2);
  });

  it('learns sector, portal, buyer, and keyword affinities and ranks preferred tenders higher', () => {
    const pos = Array.from({ length: 14 }, (_, i) =>
      decision(i, {
        decision: 'track',
        matchScore: 75 + (i % 15),
        daysToDeadline: 10 + (i % 8),
        domainTracks: ['Solar'],
        matchedKeywords: ['solar', 'inverter'],
        portalId: 'undp',
        organization: 'Sukkur IBA University',
        estimatedValue: 'PKR 120,000,000'
      })
    );
    const neg = Array.from({ length: 14 }, (_, i) =>
      decision(20 + i, {
        decision: 'pass',
        matchScore: 55 + (i % 10),
        daysToDeadline: 3 + (i % 4),
        domainTracks: ['Stationery'],
        matchedKeywords: ['paper'],
        portalId: 'punjab_eproc',
        organization: 'District Office',
        estimatedValue: 'PKR 10,000,000'
      })
    );

    const model = trainPriorityModel([...pos, ...neg], { nowMs: NOW });
    expect(model.active).toBe(true);
    expect(model.confidence).toBeGreaterThan(0.25);
    expect(model.affinities.tracks.Solar).toBeGreaterThan(0);
    expect(model.affinities.tracks.Stationery).toBeLessThan(0);
    expect(model.affinities.portals.undp).toBeGreaterThan(0);
    expect(model.affinities.organizations['sukkur iba university']).toBeGreaterThan(0);
    expect(model.cvAuc).not.toBeNull();
    expect(model.cvAuc!).toBeGreaterThan(0.75);
    expect(model.cvAccuracy!).toBeGreaterThan(0.7);
    expect(model.topBoosts.length).toBeGreaterThan(0);
    expect(model.topPenalties.length).toBeGreaterThan(0);

    const baseFields = {
      closing_date: new Date(NOW + 12 * DAY).toISOString(),
      match_score: 70,
      is_bookmarked: 0,
      has_corrigendum: 0
    };
    const solarTender = {
      ...baseFields,
      domain_tracks: ['Solar'],
      matched_keywords: ['solar'],
      portal_id: 'undp',
      organization: 'Sukkur IBA University',
      estimated_value: 'PKR 120,000,000'
    };
    const stationeryTender = {
      ...baseFields,
      domain_tracks: ['Stationery'],
      matched_keywords: ['paper'],
      portal_id: 'punjab_eproc',
      organization: 'District Office',
      estimated_value: 'PKR 10,000,000'
    };
    expect(priorityScore(solarTender, NOW, model.weights, model.affinities)).toBeGreaterThan(
      priorityScore(stationeryTender, NOW, model.weights, model.affinities)
    );
    expect(priorityReasons(solarTender, NOW, model.affinities)).toContain('Preferred buyer');
  });

  it('deduplicates by tenderId (latest wins), ignores restore, and respects resetAt', () => {
    const history: TrainingDecision[] = [
      ...Array.from({ length: 6 }, (_, i) => decision(i, { decision: 'track' })),
      ...Array.from({ length: 6 }, (_, i) => decision(10 + i, { decision: 'pass' })),
      // Same tender: first pass, then restore (ignored), then track -> should count once as positive
      decision(99, { tenderId: 'dup-1', decision: 'pass', decidedAt: new Date(NOW - 5 * DAY).toISOString() }),
      decision(100, { tenderId: 'dup-1', decision: 'restore', decidedAt: new Date(NOW - 3 * DAY).toISOString() }),
      decision(101, { tenderId: 'dup-1', decision: 'track', decidedAt: new Date(NOW - 1 * DAY).toISOString() })
    ];
    const model = trainPriorityModel(history, { nowMs: NOW });
    expect(model.totalDecisions).toBe(13);
    expect(model.positiveDecisions).toBe(7);
    expect(model.negativeDecisions).toBe(6);

    const afterReset = trainPriorityModel(history, {
      nowMs: NOW,
      resetAt: new Date(NOW - 2 * DAY).toISOString()
    });
    expect(afterReset.totalDecisions).toBe(4);
    expect(afterReset.active).toBe(false);
  });

  it('returns default weights when disabled', () => {
    const data = Array.from({ length: 16 }, (_, i) => decision(i, { decision: i % 2 === 0 ? 'track' : 'pass' }));
    const disabled = trainPriorityModel(data, { enabled: false, nowMs: NOW });
    expect(disabled.enabled).toBe(false);
    expect(disabled.active).toBe(false);
    expect(disabled.weights).toEqual(DEFAULT_PRIORITY_WEIGHTS);
  });
});
