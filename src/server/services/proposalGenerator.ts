import fs from 'fs';
import path from 'path';
import {
  createProposalDraft,
  createProposalSnapshot,
  getNextDraftVersion,
  getProposalDraftById,
  getTenderById,
  getTenderExtractedText,
  listFirmFacts,
  listProposalDrafts,
  listRfpForms,
  updateProposalDraft
} from '../db/index.js';
import { tryStartAiTextCall } from './ingestBudget.js';
import { retrieveTopChunks } from './ragService.js';
import type { ProposalDraft, ProposalOutlineSection, ProposalPackType, ProposalSnapshot } from '../../shared/types.js';
import { asErrorLike } from '../../shared/errors.js';
import { PACK_TITLES, ensureTenderProposalDir, resolveTeamContext, sha256File } from './proposal/proposalShared.js';
import {
  buildProposalPackBaseName,
  buildProposalVersionedFilename,
  buildProposalWorkingFilename,
  detectProcurementType,
  resolveBidderTag,
  type ProcurementType
} from '../domain/proposalNaming.js';
import { fitFileName } from '../domain/bidFolderNaming.js';
import { freeProposalPath, resolveProposalProfileTag } from './proposal/proposalProfileTag.js';
import { exportFrozenSnapshotToOneDrive, tryAutoSaveProposalDraftToOneDrive } from './proposalOneDriveExport.js';
import { writeWordDocument } from './proposal/proposalDocx.js';
import { buildPrescribedFormTables } from './proposal/proposalFormTables.js';
import { rankProjectsForTender } from './projectSuggest.js';
import { buildTeamCvRows } from './personnel/personnelService.js';
import { writeFinancialFrameworkXlsx } from './proposal/proposalXlsx.js';
import { draftMarkdownWithAiOrFallback } from './proposal/proposalDrafting.js';
import { recordBlockReuse, selectApprovedBlocks } from './proposal/approvedBlocks.js';
import type { ContentBlock } from '../../shared/contentBlocks.js';
import { generateAiCustomOutline } from './proposal/proposalPromptContext.js';

export async function generateProposalPack(params: {
  tenderId: string;
  packType: ProposalPackType;
  customTitle?: string;
  procurementType?: ProcurementType;
  /** Told which approved library blocks (S4) the draft reused. */
  onReused?: (blocks: ContentBlock[]) => void;
}): Promise<ProposalDraft | null> {
  const tender = getTenderById(params.tenderId);
  if (!tender) return null;

  const { lead, jvPartners, allMembers, verifiedCards } = resolveTeamContext(params.tenderId);
  const forms = listRfpForms(params.tenderId);
  const dir = ensureTenderProposalDir(params.tenderId);
  const version = getNextDraftVersion(params.tenderId, params.packType);
  const title = params.customTitle?.trim() || PACK_TITLES[params.packType];
  const procurementType = detectProcurementType(tender, forms, params.procurementType);
  const baseName = buildProposalPackBaseName({
    packType: params.packType,
    procurementType,
    bidderTag: resolveBidderTag(lead),
    profileTag: resolveProposalProfileTag(),
    customTitle: params.customTitle
  });

  if (params.packType === 'financial_framework') {
    const xlsxPath = freeProposalPath(dir, buildProposalVersionedFilename(baseName, version, '.xlsx'));
    const hash = await writeFinancialFrameworkXlsx({
      destPath: xlsxPath,
      tender,
      lead,
      allMembers
    });
    const draft = createProposalDraft({
      tender_id: params.tenderId,
      pack_type: params.packType,
      title,
      version,
      content_markdown: 'A4 Financial Framework generated with blank rate/figure cells for operator entry.',
      xlsx_path: xlsxPath,
      sha256: hash
    });
    await tryAutoSaveProposalDraftToOneDrive(draft.id, { procurementType });
    return draft;
  }

  const companyIds = allMembers.map(m => m.company.id);
  const extractedText = getTenderExtractedText(params.tenderId);
  const ragHits = await retrieveTopChunks(`${tender.title} ${tender.description || ''}`, {
    ...(companyIds.length > 0 ? { companyIds } : {}),
    topK: 6
  });
  const ragExcerpts = ragHits.map(h => `[${h.itemTitle}]: ${h.content.slice(0, 800)}`).join('\n\n');

  const markdown = await draftMarkdownWithAiOrFallback({
    tender,
    packType: params.packType,
    lead,
    jvPartners,
    verifiedCards,
    forms,
    ragExcerpts,
    extractedText,
    approvedBlocks: selectApprovedBlocks(tender, params.packType),
    onReused: blocks => recordBlockReuse(blocks, params.onReused)
  });

  const docxPath = freeProposalPath(dir, buildProposalVersionedFilename(baseName, version, '.docx'));
  const membersMap = new Map(allMembers.map(m => [m.company.id, m]));
  const hash = await writeWordDocument({
    destPath: docxPath,
    tender,
    title,
    lead,
    markdown,
    credentialsTableCards:
      params.packType === 'pack3_technical' || params.packType === 'pack1_gonogo' ? verifiedCards : undefined,
    membersByCompany: membersMap,
    formTables: buildPrescribedFormTables({
      packType: params.packType,
      forms,
      members: allMembers,
      cards: verifiedCards,
      projects: rankProjectsForTender(params.tenderId, new Date().toISOString().slice(0, 10))?.best,
      teamCvRows: buildTeamCvRows(params.tenderId),
      facts: listFirmFacts()
    })
  });

  // Preserve any existing -WORKING.docx path from prior versions without overwriting it
  const workingPathCandidate = path.join(dir, fitFileName(dir, buildProposalWorkingFilename(baseName)));
  // The old untagged name belongs to the default profile only (CI-A-1).
  const legacyWorkingCandidate = resolveProposalProfileTag() ? '' : path.join(dir, `${params.packType}-WORKING.docx`);
  const priorWorking = listProposalDrafts(params.tenderId).find(
    d => d.pack_type === params.packType && d.working_docx_path && fs.existsSync(d.working_docx_path)
  )?.working_docx_path;
  const existingWorkingPath = fs.existsSync(workingPathCandidate)
    ? workingPathCandidate
    : legacyWorkingCandidate && fs.existsSync(legacyWorkingCandidate)
      ? legacyWorkingCandidate
      : priorWorking || null;

  const draft = createProposalDraft({
    tender_id: params.tenderId,
    pack_type: params.packType,
    title,
    version,
    content_markdown: markdown,
    docx_path: docxPath,
    working_docx_path: existingWorkingPath,
    sha256: hash
  });
  await tryAutoSaveProposalDraftToOneDrive(draft.id, { procurementType });
  return draft;
}

/**
 * Hand-off to Word: creates `<NN> <Doc Label> - <BidderTag>-WORKING.docx` ONLY if it does not already exist on disk.
 * Never overwrites an operator's manual Word edits.
 */
export function ensureWorkingCopy(draftId: string): { draft: ProposalDraft; created: boolean } | null {
  const draft = getProposalDraftById(draftId);
  if (!draft || draft.status === 'submitted' || !draft.docx_path || !fs.existsSync(draft.docx_path)) return null;

  if (draft.working_docx_path && fs.existsSync(draft.working_docx_path)) {
    return { draft, created: false };
  }

  const dir = ensureTenderProposalDir(draft.tender_id);
  const tender = getTenderById(draft.tender_id);
  const forms = listRfpForms(draft.tender_id);
  const { lead } = resolveTeamContext(draft.tender_id);
  const baseName = tender
    ? buildProposalPackBaseName({
        packType: draft.pack_type,
        procurementType: detectProcurementType(tender, forms),
        bidderTag: resolveBidderTag(lead),
        profileTag: resolveProposalProfileTag(),
        customTitle: draft.title
      })
    : draft.pack_type;
  const workingFilename = fitFileName(dir, buildProposalWorkingFilename(baseName));
  const workingPath = path.join(dir, workingFilename);
  let created = false;
  try {
    fs.copyFileSync(draft.docx_path, workingPath, fs.constants.COPYFILE_EXCL);
    created = true;
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    if (err?.code !== 'EEXIST') throw err;
  }
  const updated = updateProposalDraft(draftId, { working_docx_path: workingPath }) || draft;
  if (created) {
    void tryAutoSaveProposalDraftToOneDrive(updated.id, { workingOnly: true });
  }
  return { draft: updated, created };
}

/**
 * Outline-First Custom Document Builder: step 1 creates an unapproved outline (no .docx yet).
 */
export function createCustomOutlineDraft(params: {
  tenderId: string;
  title: string;
  topic: string;
}): ProposalDraft | null {
  const tender = getTenderById(params.tenderId);
  if (!tender) return null;

  const version = getNextDraftVersion(params.tenderId, 'custom_document');
  const outline: ProposalOutlineSection[] = [
    { heading: '1. Purpose & Context', notes: `Response to ${tender.title} (${params.topic})` },
    {
      heading: '2. Technical / Operational Details',
      notes: `Address ${params.topic} using verified Firm Vault records`
    },
    { heading: '3. Compliance & Sign-Off', notes: 'Authorized signatory confirmation' }
  ];

  return createProposalDraft({
    tender_id: params.tenderId,
    pack_type: 'custom_document',
    title: params.title.trim() || `Custom: ${params.topic}`,
    version,
    content_markdown: '',
    outline_json: outline,
    outline_approved: 0
  });
}

/**
 * Outline-First Custom Document Builder: step 1 creates an unapproved outline with `proposal_studio`
 * AI when available (falling back deterministically to the 3-section outline).
 */
export async function createCustomOutlineDraftWithAi(params: {
  tenderId: string;
  title: string;
  topic: string;
}): Promise<{ draft: ProposalDraft; mode: 'ai' | 'deterministic' } | null> {
  const tender = getTenderById(params.tenderId);
  if (!tender) return null;

  let outline: ProposalOutlineSection[] | null = null;
  let mode: 'ai' | 'deterministic' = 'deterministic';

  if (tryStartAiTextCall('proposal_studio')) {
    const { allMembers, verifiedCards } = resolveTeamContext(params.tenderId);
    const extractedText = getTenderExtractedText(params.tenderId);
    const aiOutline = await generateAiCustomOutline({
      tender,
      extractedText,
      companies: allMembers.map(m => m.company),
      verifiedCards,
      title: params.title.trim(),
      topic: params.topic.trim()
    });
    if (aiOutline && aiOutline.length >= 2) {
      outline = aiOutline;
      mode = 'ai';
    }
  }

  if (!outline) {
    outline = [
      { heading: '1. Purpose & Context', notes: `Response to ${tender.title} (${params.topic})` },
      {
        heading: '2. Technical / Operational Details',
        notes: `Address ${params.topic} using verified Firm Vault records`
      },
      { heading: '3. Compliance & Sign-Off', notes: 'Authorized signatory confirmation' }
    ];
  }

  const version = getNextDraftVersion(params.tenderId, 'custom_document');
  const draft = createProposalDraft({
    tender_id: params.tenderId,
    pack_type: 'custom_document',
    title: params.title.trim() || `Custom: ${params.topic}`,
    version,
    content_markdown: '',
    outline_json: outline,
    outline_approved: 0
  });
  return { draft, mode };
}

/**
 * Outline-First Custom Document Builder: step 2 approves outline and builds the .docx on letterhead.
 */
export async function approveAndBuildCustomDocument(
  draftId: string,
  outline?: ProposalOutlineSection[]
): Promise<ProposalDraft | null> {
  const draft = getProposalDraftById(draftId);
  if (!draft || draft.pack_type !== 'custom_document' || draft.status === 'submitted') return null;
  const tender = getTenderById(draft.tender_id);
  if (!tender) return null;

  const finalOutline = outline && outline.length > 0 ? outline : draft.outline_json || [];
  if (finalOutline.length === 0) return null;

  const { lead, jvPartners, allMembers, verifiedCards } = resolveTeamContext(draft.tender_id);
  const forms = listRfpForms(draft.tender_id);
  const extractedText = getTenderExtractedText(draft.tender_id);
  const companyIds = allMembers.map(m => m.company.id);
  const ragHits = await retrieveTopChunks(`${tender.title} ${draft.title}`, {
    ...(companyIds.length > 0 ? { companyIds } : {}),
    topK: 4
  });
  const ragExcerpts = ragHits.map(h => `[${h.itemTitle}]: ${h.content.slice(0, 700)}`).join('\n\n');

  const markdown = await draftMarkdownWithAiOrFallback({
    tender,
    packType: 'custom_document',
    lead,
    jvPartners,
    verifiedCards,
    forms,
    ragExcerpts,
    extractedText,
    outline: finalOutline,
    approvedBlocks: selectApprovedBlocks(tender, 'custom_document'),
    onReused: blocks => recordBlockReuse(blocks)
  });

  const dir = ensureTenderProposalDir(draft.tender_id);
  const baseName = buildProposalPackBaseName({
    packType: 'custom_document',
    procurementType: detectProcurementType(tender, forms),
    bidderTag: resolveBidderTag(lead),
    profileTag: resolveProposalProfileTag(),
    customTitle: draft.title
  });
  const docxPath = freeProposalPath(
    dir,
    buildProposalVersionedFilename(baseName, draft.version, '.docx'),
    draft.docx_path
  );
  const hash = await writeWordDocument({
    destPath: docxPath,
    tender,
    title: draft.title,
    lead,
    markdown
  });

  const updated = updateProposalDraft(draft.id, {
    outline_json: finalOutline,
    outline_approved: 1,
    status: 'approved',
    is_stale: 0,
    stale_reason: null,
    content_markdown: markdown,
    docx_path: docxPath,
    sha256: hash
  });
  if (updated) {
    await tryAutoSaveProposalDraftToOneDrive(updated.id);
  }
  return updated;
}

/**
 * Freezes a SHA-256 snapshot of all latest generated/working proposal files when submitted.
 */
export function freezeSubmittedSnapshot(tenderId: string): ProposalSnapshot | null {
  const tender = getTenderById(tenderId);
  if (!tender) return null;

  // listProposalDrafts returns ordered by (pack_type ASC, version DESC, created_at DESC)
  const drafts = listProposalDrafts(tenderId);
  const activeDrafts: ProposalDraft[] = [];
  const seenKeys = new Set<string>();

  for (const d of drafts) {
    if (d.status === 'submitted') continue;
    if (d.pack_type === 'custom_document' && (!d.outline_approved || d.status !== 'approved')) continue;
    const key = d.pack_type === 'custom_document' ? `custom:${d.id}` : d.pack_type;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    activeDrafts.push(d);
  }

  const files: ProposalSnapshot['files'] = [];
  const seenPaths = new Set<string>();

  for (const d of activeDrafts) {
    // Prefer the human-edited -WORKING.docx copy over the generated .docx; also include .xlsx when present
    const wordCandidate =
      d.working_docx_path && fs.existsSync(d.working_docx_path)
        ? d.working_docx_path
        : d.docx_path && fs.existsSync(d.docx_path)
          ? d.docx_path
          : null;
    const candidates = [wordCandidate, d.xlsx_path && fs.existsSync(d.xlsx_path) ? d.xlsx_path : null].filter(
      (p): p is string => Boolean(p)
    );
    for (const p of candidates) {
      if (seenPaths.has(p)) continue;
      seenPaths.add(p);
      files.push({
        pack_type: d.pack_type,
        title: d.title,
        filename: path.basename(p),
        path: p,
        sha256: sha256File(p)
      });
    }
  }

  if (files.length === 0) return null;
  const snapshot = createProposalSnapshot(tenderId, files);
  if (snapshot) {
    void exportFrozenSnapshotToOneDrive(tenderId, snapshot);
  }
  return snapshot;
}

export { redraftProposalSection, type SectionRedraftResult } from './proposal/proposalRedraft.js';
