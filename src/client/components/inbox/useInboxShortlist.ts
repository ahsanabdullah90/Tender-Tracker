import { useCallback, useState } from 'react';
import type { ShortlistRunReport } from '../../../shared/shortlistTypes';
import { apiMutate } from '../../utils/apiClient';
import { errorMessageOf, useToast } from '../../ui';

export function useInboxShortlist(onRefreshTenders?: () => void) {
  const [shortlisting, setShortlisting] = useState(false);
  const toast = useToast();

  const runShortlist = useCallback(async () => {
    if (shortlisting) return;
    setShortlisting(true);
    try {
      const res = await apiMutate<{ report: ShortlistRunReport }>('/api/shortlist/run', 'POST', {
        mode: 'auto',
        limit: 60
      });
      const r = res.report;
      if (r.scored > 0) {
        const via = r.aiProvider ? ` via ${r.aiProvider}` : '';
        toast.success(`Shortlisted ${r.scored} tender(s)${via}`, 'Sort by Shortlist fit to see top priorities first.');
      } else {
        toast.info(
          'No shortlist scores updated',
          'Track or bookmark at least 2 tenders, or configure a free Groq/Gemini key in Settings.'
        );
      }
      onRefreshTenders?.();
    } catch (err) {
      toast.error('Shortlisting failed', errorMessageOf(err));
    } finally {
      setShortlisting(false);
    }
  }, [shortlisting, onRefreshTenders, toast]);

  return { shortlisting, runShortlist };
}
