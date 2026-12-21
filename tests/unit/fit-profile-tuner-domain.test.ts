import { describe, expect, it } from 'vitest';
import { diffWords } from '../../src/client/utils/wordDiff.js';
import {
  buildTunePrompt,
  countNewDisagreements,
  isTuneWeekOver,
  parseTuneReply,
  TUNE_MAX_DISAGREEMENTS
} from '../../src/server/domain/fitProfileTuner.js';
import { FIT_PROFILE_MAX_CHARS } from '../../src/shared/tenderFit.js';

const NOW = Date.parse('2026-12-13T10:00:00Z');

describe('Fit line-of-work suggestion: pure logic (MATCH-10)', () => {
  it('is due only a week after the AI was last asked', () => {
    expect(isTuneWeekOver(null, NOW)).toBe(true);
    expect(isTuneWeekOver('2026-12-07T10:00:00.000Z', NOW)).toBe(false);
    expect(isTuneWeekOver('2026-12-06T10:00:00.000Z', NOW)).toBe(true);
  });

  it('counts only disagreements decided since then, reading SQLite times as UTC', () => {
    const items = [{ decidedAt: '2026-12-10 09:00:00' }, { decidedAt: '2026-12-01 09:00:00' }];
    expect(countNewDisagreements(items, null)).toBe(2);
    expect(countNewDisagreements(items, '2026-12-10T08:59:59.000Z')).toBe(1);
    expect(countNewDisagreements(items, '2026-12-10T09:00:01.000Z')).toBe(0);
  });

  it('sends the current text and at most twenty titles with score and decision', () => {
    const many = Array.from({ length: 25 }, (_, i) => ({
      title: `Supervision consultancy ${i}`,
      fitScore: 85,
      decision: 'pass' as const
    }));
    const prompt = buildTunePrompt('We train teachers.', [
      { title: 'Science lab kits', fitScore: 30, decision: 'track' },
      {
        title: 'Road construction',
        fitScore: 82,
        decision: 'pass',
        passReason: 'Out of scope\n— construction only'
      },
      ...many
    ]);
    expect(prompt.user).toContain('We train teachers.');
    expect(prompt.user).toContain('- scored 30, we wanted it: Science lab kits');
    expect(prompt.user).toContain('- scored 82, we passed (Out of scope — construction only): Road construction');
    expect(prompt.user).toContain('- scored 85, we passed: Supervision consultancy 0');
    expect(prompt.user.split('\n').filter(line => line.startsWith('- '))).toHaveLength(TUNE_MAX_DISAGREEMENTS);
  });

  it('truncates oversized pass reasons and flattens newlines in buildTunePrompt', () => {
    const prompt = buildTunePrompt('We train teachers.', [
      {
        title: 'Bridge\nrehab',
        fitScore: 90,
        decision: 'pass',
        passReason: `Not eligible\n${'x'.repeat(200)}`
      }
    ]);
    const line = prompt.user.split('\n').find(l => l.startsWith('- '))!;
    expect(line).toContain('we passed (Not eligible ');
    expect(line).toContain('): Bridge rehab');
    expect(line).not.toContain('x'.repeat(121));
  });

  it('reads the new text and at most three reasons, and refuses unusable replies', () => {
    const reply = JSON.stringify({ text: 'We train teachers and supply kits.', reasons: ['a', ' ', 'b', 'c', 'd'] });
    expect(parseTuneReply(`\`\`\`json\n${reply}\n\`\`\``, 'We train teachers.')).toEqual({
      text: 'We train teachers and supply kits.',
      reasons: ['a', 'b', 'c']
    });
    expect(parseTuneReply('{"text":"We  train teachers.","reasons":[]}', 'We train teachers.')).toBe('unchanged');
    expect(parseTuneReply('{"text":""}', 'x')).toBeNull();
    expect(parseTuneReply(JSON.stringify({ text: 'a'.repeat(FIT_PROFILE_MAX_CHARS + 1) }), 'x')).toBeNull();
    expect(parseTuneReply('Sure! Here it is', 'x')).toBeNull();
    expect(parseTuneReply(null, 'x')).toBeNull();
  });

  it('marks added and removed words', () => {
    expect(diffWords('We bid on solar and audit work.', 'We bid on solar work and labs.')).toEqual([
      { kind: 'same', text: 'We bid on solar' },
      { kind: 'added', text: 'work' },
      { kind: 'same', text: 'and' },
      { kind: 'removed', text: 'audit work.' },
      { kind: 'added', text: 'labs.' }
    ]);
    expect(diffWords('same text', 'same text')).toEqual([{ kind: 'same', text: 'same text' }]);
  });
});
