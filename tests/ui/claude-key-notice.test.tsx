import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { ClaudeKeyNotice } from '../../src/client/components/ClaudeKeyNotice.js';

const apiJson = vi.hoisted(() => vi.fn());
vi.mock('../../src/client/utils/apiClient.js', () => ({ apiJson }));

describe('ClaudeKeyNotice (F2-12)', () => {
  afterEach(() => {
    cleanup();
    apiJson.mockReset();
  });

  it('says the feature needs a Claude key when none is saved', async () => {
    apiJson.mockResolvedValue({ connections: { claude: { configured: false } } });
    render(<ClaudeKeyNotice feature="Proposal Studio" />);
    const notice = await screen.findByTestId('claude-key-notice');
    expect(notice).toHaveTextContent('Proposal Studio needs a Claude key');
    expect(notice).toHaveTextContent('AI Tools');
  });

  it('shows nothing when a Claude key is saved, or when the status cannot be read', async () => {
    apiJson.mockResolvedValue({ connections: { claude: { configured: true } } });
    render(<ClaudeKeyNotice feature="Gap analysis" />);
    await waitFor(() => expect(apiJson).toHaveBeenCalled());
    expect(screen.queryByTestId('claude-key-notice')).toBeNull();
    cleanup();
    apiJson.mockRejectedValue(new Error('offline'));
    render(<ClaudeKeyNotice feature="Gap analysis" />);
    await waitFor(() => expect(apiJson).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('claude-key-notice')).toBeNull();
  });
});
