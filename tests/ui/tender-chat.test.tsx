import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TenderChatSection } from '../../src/client/components/inbox/TenderChatSection.js';
import type { Tender } from '../../src/shared/types.js';
import type { TenderChatMessage } from '../../src/shared/tenderChat.js';

const tender = {
  id: 't1',
  title: 'School repairs',
  cached_dossiers: [{ label: 'RFP', localPath: '/api/dossiers/t1/RFP.pdf', originalUrl: '', mimeType: '', sha256: 'a' }]
} as unknown as Tender;

function message(id: string, question: string, answer: string): TenderChatMessage {
  return {
    id,
    tender_id: 't1',
    question,
    answer,
    citations: [{ file: 'RFP.pdf', page: 12 }],
    model: 'claude-haiku-5-5',
    prompt_tokens: 1,
    cache_hit_tokens: 0,
    completion_tokens: 1,
    mode: 'full',
    created_at: '2026-12-10T10:00:00Z'
  };
}

function mockFetch(handler: (url: string, init?: RequestInit) => unknown) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const body = handler(String(input), init);
    return { ok: true, status: 200, json: async () => body } as Response;
  });
}

afterEach(() => vi.restoreAllMocks());

describe('Tender chat tab', () => {
  it('shows saved answers with source chips, sends a question on Enter, and clears after confirming', async () => {
    const user = userEvent.setup();
    const saved = message('m1', 'Bid security?', 'Two percent (RFP.pdf p.12).');
    const fetchSpy = mockFetch((_url, init) => {
      if (init?.method === 'POST') return { message: message('m2', 'Who is the client?', 'Works Department.') };
      if (init?.method === 'DELETE') return { success: true, deleted: 2 };
      return { messages: [saved], hasDocuments: true };
    });
    render(<TenderChatSection tender={tender} />);

    expect(await screen.findByText('Two percent (RFP.pdf p.12).')).toBeInTheDocument();
    expect(screen.getByText('RFP.pdf p.12')).toBeInTheDocument();

    const box = screen.getByLabelText("Question about this tender's documents");
    await user.type(box, 'Who is the client?{Shift>}{Enter}{/Shift}');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await user.type(box, '{Enter}');
    expect(await screen.findByText('Works Department.')).toBeInTheDocument();
    const post = fetchSpy.mock.calls.find(c => c[1]?.method === 'POST');
    expect(post?.[0]).toBe('/api/tenders/t1/chat');
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ question: 'Who is the client?' });

    await user.click(screen.getByRole('button', { name: /Clear chat/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Clear chat' }));
    await waitFor(() => expect(screen.queryByText('Works Department.')).not.toBeInTheDocument());
    expect(fetchSpy.mock.calls.some(c => c[1]?.method === 'DELETE')).toBe(true);
  });

  it('shows an empty state when the tender has no documents', async () => {
    mockFetch(() => ({ messages: [], hasDocuments: false }));
    render(<TenderChatSection tender={{ ...tender, cached_dossiers: [] }} />);
    expect(await screen.findByText('No documents to chat about yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ask/ })).not.toBeInTheDocument();
  });
});
