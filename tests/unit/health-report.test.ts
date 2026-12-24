import { describe, expect, it } from 'vitest';
import {
  deriveHealthReport,
  healthNoticeLine,
  hoursSince,
  type HealthFacts,
  type HealthSectionId,
  type HealthTone
} from '../../src/shared/healthReport.js';
import type { PortalActivity, PortalHealthState, PortalHealthTone } from '../../src/shared/portalHealth.js';

const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const GB = 1024 ** 3;
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

function portal(id: string, state: PortalHealthState, tone: PortalHealthTone, lastGood: string | null): PortalActivity {
  return {
    portal_id: id,
    portal_name: id.toUpperCase(),
    lastGoodScanAt: lastGood,
    health: { state, tone, label: state, line: `${state} line`, quietAfterDays: 7, usualGapDays: null }
  } as PortalActivity;
}

function facts(over: Partial<HealthFacts> = {}): HealthFacts {
  return {
    nowMs: NOW,
    portals: [portal('kppra', 'healthy', 'ok', ago(3))],
    keyPortalIds: ['kppra'],
    documents: { waiting: 0, processing: 0, failed: 0, oldestWaitingAt: null },
    ai: {
      connections: [{ id: 'deepseek', name: 'DeepSeek', hasKey: true }],
      spentTodayUsd: 0.4,
      capUsd: 3,
      capReached: false
    },
    lastBackupAt: ago(5),
    lastSyncAt: ago(20),
    disk: { freeBytes: 80 * GB, totalBytes: 400 * GB },
    quickCheck: { at: ago(6), ok: true, detail: null },
    lastCrash: null,
    ...over
  };
}

function tone(id: HealthSectionId, over: Partial<HealthFacts>): HealthTone {
  return deriveHealthReport(facts(over)).sections.find(s => s.id === id)!.tone;
}

describe('UP-2: health report rules', () => {
  it('marks a portal whose layout alarm is raised, so the page can offer to accept it (UP-3b)', () => {
    const flagged = { ...portal('kppra', 'layout_changed', 'warn', ago(3)), layout_changed_at: ago(2) };
    const report = deriveHealthReport(facts({ portals: [flagged, portal('sppra', 'healthy', 'ok', ago(3))] }));
    expect(report.portals.map(p => [p.id, p.layoutAlarm])).toEqual([
      ['kppra', true],
      ['sppra', false]
    ]);
  });

  it('is green with no notice when every part is fine', () => {
    const report = deriveHealthReport(facts());
    expect(report.overall).toBe('ok');
    expect(report.sections.map(s => s.id)).toEqual([
      'portals',
      'documents',
      'ai',
      'backup',
      'sync',
      'disk',
      'database',
      'stops'
    ]);
    expect(healthNoticeLine(report)).toBeNull();
  });

  it('shows an unexpected stop amber for a day, then green, and never starts a tray notice (UP-10)', () => {
    const crash = (hours: number) => ({
      at: ago(hours),
      kind: 'uncaughtException' as const,
      message: 'Error: boom',
      stack: null
    });
    expect(tone('stops', { lastCrash: null })).toBe('ok');
    expect(tone('stops', { lastCrash: crash(2) })).toBe('warn');
    expect(tone('stops', { lastCrash: crash(30) })).toBe('ok');
    const report = deriveHealthReport(facts({ lastCrash: crash(2) }));
    expect(report.sections.find(s => s.id === 'stops')!.line).toContain('Error: boom');
    expect(healthNoticeLine(report)).toBeNull();
  });

  it('shows quiet clients amber, never red, and only when the client list is given (EX-4a)', () => {
    expect(deriveHealthReport(facts({})).sections.map(s => s.id)).not.toContain('clients');
    expect(tone('clients', { clients: { total: 0, quiet: [] } })).toBe('muted');
    expect(tone('clients', { clients: { total: 3, quiet: [] } })).toBe('ok');
    const report = deriveHealthReport(facts({ clients: { total: 3, quiet: ['Quiet Org'] } }));
    expect(report.sections.find(s => s.id === 'clients')).toMatchObject({ tone: 'warn' });
    expect(report.sections.find(s => s.id === 'clients')!.line).toContain('Quiet Org');
    expect(healthNoticeLine(report)).toBeNull();
  });

  it('turns a statutory board red only after a day without a good scan', () => {
    const others = portal('ok', 'healthy', 'ok', ago(1));
    expect(tone('portals', { portals: [others, portal('kppra', 'blocked', 'danger', ago(23))] })).toBe('warn');
    expect(tone('portals', { portals: [others, portal('kppra', 'blocked', 'danger', ago(24))] })).toBe('danger');
    expect(tone('portals', { portals: [others, portal('kppra', 'blocked', 'danger', null)] })).toBe('danger');
    // Any other portal being blocked is amber: it never starts a daily notice.
    expect(tone('portals', { portals: [others, portal('pseb', 'blocked', 'danger', ago(400))] })).toBe('warn');
  });

  it('is red when no portal at all had a good scan for two days, and muted before the first scan', () => {
    expect(tone('portals', { portals: [portal('a', 'healthy', 'ok', ago(48))] })).toBe('danger');
    expect(tone('portals', { portals: [portal('a', 'not_checked', 'muted', null)] })).toBe('muted');
    expect(tone('portals', { portals: [] })).toBe('muted');
  });

  it('lists the portals that need attention first', () => {
    const report = deriveHealthReport(
      facts({
        portals: [
          portal('b_ok', 'healthy', 'ok', ago(1)),
          portal('quiet', 'quiet', 'warn', ago(1)),
          portal('kppra', 'blocked', 'danger', ago(90))
        ]
      })
    );
    expect(report.portals.map(p => p.id)).toEqual(['kppra', 'quiet', 'b_ok']);
  });

  it('judges each other part at its limit', () => {
    const queue = { waiting: 4, processing: 1, failed: 2 };
    expect(tone('documents', { documents: { ...queue, oldestWaitingAt: ago(47) } })).toBe('ok');
    expect(tone('documents', { documents: { ...queue, oldestWaitingAt: ago(48) } })).toBe('warn');
    expect(tone('backup', { lastBackupAt: ago(35) })).toBe('ok');
    expect(tone('backup', { lastBackupAt: ago(36) })).toBe('warn');
    expect(tone('backup', { lastBackupAt: ago(72) })).toBe('danger');
    expect(tone('backup', { lastBackupAt: null })).toBe('danger');
    expect(tone('sync', { lastSyncAt: null })).toBe('muted');
    expect(tone('sync', { lastSyncAt: ago(8 * 24) })).toBe('warn');
    expect(tone('disk', { disk: { freeBytes: 9 * GB, totalBytes: 400 * GB } })).toBe('warn');
    expect(tone('disk', { disk: { freeBytes: 1 * GB, totalBytes: 400 * GB } })).toBe('danger');
    expect(tone('disk', { disk: null })).toBe('muted');
    expect(tone('database', { quickCheck: null })).toBe('muted');
    expect(tone('database', { quickCheck: { at: ago(80), ok: true, detail: null } })).toBe('warn');
    expect(tone('database', { quickCheck: { at: ago(1), ok: false, detail: 'bad page' } })).toBe('danger');
  });

  it('is amber for AI without a key or with the daily limit used up', () => {
    const ai = facts().ai;
    expect(tone('ai', { ai: { ...ai, capReached: true } })).toBe('warn');
    expect(tone('ai', { ai: { ...ai, connections: [{ id: 'claude', name: 'Claude', hasKey: false }] } })).toBe('warn');
  });

  it('names one red part in full and several by title', () => {
    expect(healthNoticeLine(deriveHealthReport(facts({ lastBackupAt: null })))).toBe(
      'Last backup: There is no backup yet.'
    );
    const two = facts({ lastBackupAt: null, disk: { freeBytes: GB, totalBytes: 400 * GB } });
    expect(healthNoticeLine(deriveHealthReport(two))).toBe('2 things need attention: last backup, free disk space.');
  });

  it('reads SQLite timestamps as UTC', () => {
    expect(hoursSince('2026-12-24 10:00:00', NOW)).toBe(2);
    expect(hoursSince('not a date', NOW)).toBeNull();
  });
});
