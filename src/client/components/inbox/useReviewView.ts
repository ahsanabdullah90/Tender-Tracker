import { useMemo, useState } from 'react';
import type { Tender } from '../../../shared/types';
import { isReviewTender } from '../../../shared/tenderFit';
import { errorMessageOf, useToast } from '../../ui';
import { apiMutate } from '../../utils/apiClient';

export type InboxView = 'inbox' | 'review';

/**
 * Splits the live Inbox tenders into the Inbox and the Review list (AI fit check, MATCH-10), holds
 * which one is open, and moves a tender out of Review.
 */
export function useReviewView(live: Tender[], onTenderUpdated?: (tender: Tender) => void) {
  const [view, setView] = useState<InboxView>('inbox');
  const toast = useToast();
  const inboxTenders = useMemo(() => live.filter(t => !isReviewTender(t)), [live]);
  const reviewTenders = useMemo(() => live.filter(isReviewTender), [live]);

  /** Opens whichever list the tender is in. */
  const showListOf = (tender: Tender) => setView(isReviewTender(tender) ? 'review' : 'inbox');

  const keepInInbox = async (tender: Tender) => {
    try {
      const res = await apiMutate<{ tender: Tender }>(`/api/tenders/${tender.id}/fit-keep`, 'POST', {});
      onTenderUpdated?.(res.tender);
      toast.success('Moved to the Inbox', tender.title);
    } catch (err) {
      toast.error("Couldn't move the tender to the Inbox", errorMessageOf(err));
    }
  };

  return { view, setView, inboxTenders, reviewTenders, showListOf, keepInInbox };
}
