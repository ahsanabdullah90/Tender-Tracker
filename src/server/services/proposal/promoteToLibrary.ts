import { createContentBlock, getProposalDraftById, getTenderById } from '../../db/index.js';
import { guessSectionType } from '../../domain/contentBlocks.js';
import type { ContentBlock } from '../../../shared/contentBlocks.js';
import { cleanSnippet } from '../vaultCardParsers.js';
import { readDraftBody, type PromoteDraftResult } from '../vaultCardExtractor.js';

/**
 * "Promote to Vault" into the approved text library (S4): copies a section of a finished draft into a new block.
 * The block starts unapproved, so nothing is reused until the operator reads it and approves it in the Vault.
 */
export async function promoteDraftToLibrary(params: {
  draftId: string;
  title?: string;
  sectionHeading?: string;
  bodyOverride?: string;
}): Promise<{ block: ContentBlock; source: PromoteDraftResult['source'] } | null> {
  const draft = getProposalDraftById(params.draftId);
  if (!draft) return null;
  const tender = getTenderById(draft.tender_id);
  if (!tender) return null;

  const { bodyText, source } = await readDraftBody(draft, tender, params);
  const heading = params.sectionHeading?.trim() || draft.title;
  const title = (params.title?.trim() || heading).replace(/\s+/g, ' ').slice(0, 160);
  const block = createContentBlock({
    title,
    body: bodyText || cleanSnippet(tender.title, 300),
    section_type: guessSectionType(heading),
    sector: (tender.domain_tracks || [])[0] || null,
    source_draft_id: draft.id
  });
  return { block, source };
}
