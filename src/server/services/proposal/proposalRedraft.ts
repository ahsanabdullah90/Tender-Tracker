import path from 'path';
import { getTenderById, getTenderExtractedText } from '../../db/index.js';
import { callTextAiCompletion } from '../textAiClient.js';
import { tryStartAiTextCall } from '../ingestBudget.js';
import { retrieveTopChunks } from '../ragService.js';
import { ensureTenderProposalDir, resolveTeamContext } from './proposalShared.js';
import { writeWordDocument } from './proposalDocx.js';
import {
  buildDeterministicRedraftMarkdown,
  buildSharedBidContextPrefix,
  FIRM_BID_SYSTEM_PROMPT
} from './proposalPromptContext.js';

export interface SectionRedraftResult {
  sectionHeading: string;
  markdown: string;
  citations: string[];
  mode: 'ai' | 'deterministic';
  snippetFilename: string;
  snippetPath: string;
}

/**
 * Redrafts a single proposal section as a paste-in Markdown + standalone `.docx` snippet
 * grounded in verified Firm Vault cards and RAG chunks. Never modifies `-WORKING.docx`.
 */
export async function redraftProposalSection(params: {
  tenderId: string;
  sectionHeading: string;
  instructions: string;
  currentText?: string;
}): Promise<SectionRedraftResult | null> {
  const tender = getTenderById(params.tenderId);
  if (!tender) return null;

  const heading = params.sectionHeading.trim();
  const instructions = params.instructions.trim();
  const { lead, jvPartners, allMembers, verifiedCards } = resolveTeamContext(params.tenderId);
  const companyIds = allMembers.map(m => m.company.id);

  const ragHits = await retrieveTopChunks(`${heading} ${instructions} ${tender.title}`, {
    ...(companyIds.length > 0 ? { companyIds } : {}),
    topK: 4
  });
  const ragExcerpts = ragHits.map(h => `[${h.itemTitle}]: ${h.content.slice(0, 600)}`).join('\n\n');
  const citations = [
    ...verifiedCards.slice(0, 6).map(c => `Card: ${c.title} (${c.card_type})`),
    ...ragHits.map(h => `Doc: ${h.itemTitle}`)
  ];

  let markdown: string | null = null;
  let mode: 'ai' | 'deterministic' = 'deterministic';

  const extractedText = getTenderExtractedText(params.tenderId);
  const sharedPrefix = buildSharedBidContextPrefix({
    tender,
    extractedText,
    companies: allMembers.map(m => m.company),
    verifiedCards,
    maxRfpChars: 48_000
  });
  // The exact shared system prompt keeps the cached bid-context prefix reusable; the task goes in the user turn (AI-5).
  const systemPrompt = FIRM_BID_SYSTEM_PROMPT;
  const userPrompt = [
    ragExcerpts ? `RAG Excerpts:\n${ragExcerpts}` : '',
    `=== TASK: REDRAFT SECTION ===\nRedraft ONE standalone proposal section in formal English Markdown.`,
    `Section Heading: ${heading}`,
    `Operator Instructions: ${instructions}`,
    params.currentText?.trim() ? `Existing Section Text:\n${params.currentText.trim().slice(0, 2500)}` : ''
  ]
    .filter(Boolean)
    .join('\n\n');

  if (tryStartAiTextCall('proposal_studio')) {
    const out = await callTextAiCompletion({
      systemPrompt,
      cachePrefix: sharedPrefix,
      userPrompt,
      temperature: 0.25,
      // Claude 5 thinking counts against max_tokens; a small budget can end with no text (AI-7).
      maxTokens: 4096,
      privacyClass: 'firm_private',
      toolId: 'proposal_studio'
    });
    if (out && out.trim().length > 40) {
      markdown = out.trim();
      mode = 'ai';
    }
  }

  if (!markdown) {
    markdown = buildDeterministicRedraftMarkdown({
      tender,
      heading,
      instructions,
      lead,
      jvPartners,
      verifiedCards,
      ragItems: ragHits,
      currentText: params.currentText
    });
  }

  const slug =
    heading
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32) || 'section';
  const snippetFilename = `snippet-${slug}-${Date.now()}.docx`;
  const dir = ensureTenderProposalDir(params.tenderId);
  const snippetPath = path.join(dir, snippetFilename);

  await writeWordDocument({
    destPath: snippetPath,
    tender,
    title: `${heading} (Redrafted Snippet)`,
    lead,
    markdown
  });

  return {
    sectionHeading: heading,
    markdown,
    citations,
    mode,
    snippetFilename,
    snippetPath
  };
}
