// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ContentBlocksPanel } from '../../src/client/components/sources/vault/blocks/ContentBlocksPanel';
import type { ContentBlock } from '../../src/shared/contentBlocks';

const stamp = '2026-01-01 00:00:00'; // explicit-now: fixed record timestamp, not a clock

const waiting: ContentBlock = {
  id: 'b1',
  company_id: null,
  title: 'Our methodology',
  body: 'We deliver every assignment through five phases.',
  section_type: 'methodology',
  sector: 'Education',
  buyer: null,
  approved_by: null,
  approved_at: null,
  last_used_at: null,
  use_count: 0,
  source_draft_id: null,
  created_at: stamp,
  updated_at: stamp
};
const approved: ContentBlock = {
  ...waiting,
  id: 'b2',
  title: 'Quality plan',
  section_type: 'quality',
  sector: null,
  approved_by: 'Ahsan',
  approved_at: stamp,
  use_count: 3
};

describe('Approved text library panel (S4)', () => {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];

  beforeEach(() => {
    calls.length = 0;
    let blocks = [waiting, approved];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method, body });
        const ok = (data: unknown, status = 200) => ({ ok: true, status, json: async () => data });
        if (method === 'POST' && url === '/api/vault/blocks') {
          blocks = [...blocks, { ...waiting, id: 'b3', title: body.title }];
          return ok({ success: true, block: blocks[2] }, 201);
        }
        if (method === 'POST' && url.endsWith('/approve')) {
          blocks = blocks.map(b => (b.id === 'b1' ? { ...b, approved_by: body.approved_by, approved_at: stamp } : b));
          return ok({ success: true });
        }
        if (method === 'DELETE') return ok({ success: true });
        return ok({ blocks });
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows what is approved, what needs approval and how often text was reused', async () => {
    render(<ContentBlocksPanel />);
    expect(await screen.findByText('Our methodology')).toBeTruthy();
    expect(screen.getByText('Needs approval')).toBeTruthy();
    expect(screen.getByText('Approved by Ahsan')).toBeTruthy();
    expect(screen.getByText('Reused 3×')).toBeTruthy();
    expect(screen.getByText('1 approved')).toBeTruthy();
  });

  it('approves a block under the name typed, then shows it approved', async () => {
    const user = userEvent.setup();
    render(<ContentBlocksPanel />);
    await screen.findByText('Our methodology');
    const name = screen.getByLabelText('Approving as');
    await user.clear(name);
    await user.type(name, 'Sana');
    await user.click(screen.getByRole('button', { name: 'Approve Our methodology' }));
    await waitFor(() =>
      expect(calls.find(c => c.url === '/api/vault/blocks/b1/approve')?.body).toEqual({ approved_by: 'Sana' })
    );
    expect(await screen.findByText('Approved by Sana')).toBeTruthy();
  });

  it('adds new text through the form', async () => {
    const user = userEvent.setup();
    render(<ContentBlocksPanel />);
    await screen.findByText('Our methodology');
    await user.click(screen.getByRole('button', { name: /Add text/ }));
    await user.type(screen.getByLabelText('Title'), 'Risk approach');
    await user.type(screen.getByLabelText('Text to reuse'), 'We log risks weekly.');
    await user.click(screen.getByRole('button', { name: 'Save text' }));
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url === '/api/vault/blocks')).toBe(true));
    const post = calls.find(c => c.method === 'POST' && c.url === '/api/vault/blocks');
    expect(post?.body).toMatchObject({ title: 'Risk approach', body: 'We log risks weekly.', sector: null });
    expect(await screen.findByText('Risk approach')).toBeTruthy();
  });

  it('survives a failed load', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      })
    );
    render(<ContentBlocksPanel />);
    expect(await screen.findByText('Could not load the approved text library.')).toBeTruthy();
  });
});
