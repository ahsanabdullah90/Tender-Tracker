import { Request, Response, Router } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  asyncHandler,
  decodeBase64Payload,
  getValidatedBody,
  getValidatedQuery,
  sendError,
  v,
  validateBody,
  validateQuery,
  type InferSchema
} from './routeUtils.js';
import {
  FIRM_VAULT_DIR,
  addCustomRegistrationType,
  CardMergeError,
  findDuplicateKnowledgeCardGroups,
  mergeKnowledgeCards,
  deleteCompany,
  deleteKnowledgeCard,
  getCompanyById,
  getCustomRegistrationTypes,
  getExpiringStatutoryCards,
  getKnowledgeCardById,
  getKnowledgeItemById,
  listCompanies,
  listKnowledgeCards,
  listKnowledgeItems,
  setKnowledgeCardVerified,
  companyExists,
  isCompanyVisible,
  shareJvPartnerWithProfile,
  upsertCompany,
  upsertKnowledgeCard
} from '../db/index.js';
import { detectExtensionAndMime } from '../domain/fileUtils.js';
import { ingestKnowledgeDocument, removeKnowledgeDocument, retrieveTopChunks } from '../services/ragService.js';
import { extractCardsFromVaultDocument } from '../services/vaultCardExtractor.js';
import { defaultVaultFolder } from '../services/vaultBulkImport.js';
import { registerVaultImportRoutes } from './firmVaultImportRoutes.js';
import { registerFirmFactRoutes } from './firmFactsRoutes.js';
import { evaluateVaultReadiness } from '../domain/vaultReadiness.js';
import { ENTITY_TYPES, FIRM_ROLES, KNOWLEDGE_CARD_TYPES, VAULT_DOCUMENT_KINDS } from '../../shared/types.js';
import { collectRegistrationExpiryWarnings, DEFAULT_EXPIRY_WARNING_DAYS } from '../../shared/vaultExpiry.js';
import { asErrorLike } from '../../shared/errors.js';

const companyRegistrationSchema = v.object({
  id: v.nonEmptyString('Registration id is required'),
  authorityKey: v.nonEmptyString('authorityKey is required'),
  authorityLabel: v.nonEmptyString('authorityLabel is required'),
  regNo: v.optional(v.string({ trim: true })),
  pecCategory: v.nullish(v.string({ trim: true })),
  pecCodes: v.nullish(v.string({ trim: true })),
  validUntil: v.nullish(v.string({ trim: true }))
});

const customRegistrationTypeSchema = v.object({
  label: v.nonEmptyString('Registration label is required')
});

const shareCompanySchema = v.object({
  profile_id: v.nonEmptyString('profile_id is required')
});

const upsertCompanySchema = v.object({
  id: v.optional(v.string({ trim: true })),
  legal_name: v.nonEmptyString('Legal name is required'),
  short_name: v.nonEmptyString('Short name is required'),
  firm_role: v.optional(v.oneOf(FIRM_ROLES)),
  entity_type: v.nullish(v.oneOf(ENTITY_TYPES)),
  registrations: v.optional(v.array(companyRegistrationSchema)),
  ntn: v.nullish(v.string()),
  sales_tax_regs: v.nullish(v.string()),
  secp_no: v.nullish(v.string()),
  pec_pseb_regs: v.nullish(v.string()),
  annual_turnover_pkr: v.nullish(v.string()),
  authorized_signatory_name: v.nullish(v.string()),
  authorized_signatory_designation: v.nullish(v.string()),
  registered_address: v.nullish(v.string()),
  letterhead_base64: v.optional(v.string()),
  letterhead_filename: v.optional(v.string()),
  logo_base64: v.optional(v.string()),
  logo_filename: v.optional(v.string())
});

const uploadVaultDocSchema = v.object({
  company_id: v.nonEmptyString('company_id is required'),
  title: v.nonEmptyString('Document title is required'),
  doc_kind: v.oneOf(VAULT_DOCUMENT_KINDS, {
    requiredMessage: 'doc_kind is required',
    invalidMessage: raw => `Invalid doc_kind: "${String(raw)}"`
  }),
  filename: v.nonEmptyString('filename is required'),
  mimeType: v.optional(v.string({ trim: true })),
  base64Data: v.nonEmptyString('base64Data is required')
});

const listVaultQuerySchema = v.object({
  companyId: v.optional(v.string()),
  cardType: v.optional(v.oneOf(KNOWLEDGE_CARD_TYPES)),
  verifiedOnly: v.optional(v.queryBoolean())
});

const upsertCardSchema = v.object({
  id: v.optional(v.string({ trim: true })),
  company_id: v.nonEmptyString('company_id is required'),
  card_type: v.oneOf(KNOWLEDGE_CARD_TYPES, {
    requiredMessage: 'card_type is required',
    invalidMessage: raw => `Invalid card_type: "${String(raw)}"`
  }),
  title: v.nonEmptyString('Card title is required'),
  source_item_id: v.nullish(v.string()),
  verified: v.optional(v.boolean()),
  valid_until: v.nullish(v.string()),
  fields: v.optional(v.anyObject())
});

const duplicateCardsQuerySchema = v.object({
  companyId: v.optional(v.string({ trim: true }))
});

const expiryWarningsQuerySchema = v.object({
  days: v.optional(v.number({ coerce: true, integer: true, min: 1, max: 365 }))
});

const mergeCardsSchema = v.object({
  primaryId: v.nonEmptyString('primaryId is required'),
  duplicateId: v.nonEmptyString('duplicateId is required')
});

const verifyCardSchema = v.object({
  verified: v.boolean()
});

const ragSearchSchema = v.object({
  query: v.nonEmptyString('query is required'),
  companyIds: v.optional(v.array(v.string())),
  topK: v.optional(v.number({ integer: true, min: 1, max: 20 }))
});

const ALLOWED_LOGO_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const ALLOWED_LETTERHEAD_EXTS = new Set(['.docx', '.pdf', '.png', '.jpg', '.jpeg']);

function saveCompanyAsset(
  companyId: string,
  kind: 'letterhead' | 'logo',
  base64Data: string,
  filename?: string
): string {
  const buf = decodeBase64Payload(base64Data);
  if (buf.length === 0) {
    throw new Error(`Uploaded ${kind} file is empty`);
  }
  const detected = detectExtensionAndMime(buf, undefined, filename);
  const rawExt = path.extname(filename || '').toLowerCase();
  const ext =
    rawExt || (detected.ext && detected.ext !== '.bin' ? detected.ext : kind === 'letterhead' ? '.docx' : '.png');
  const allowed = kind === 'logo' ? ALLOWED_LOGO_EXTS : ALLOWED_LETTERHEAD_EXTS;
  if (!allowed.has(ext)) {
    throw new Error(`Unsupported ${kind} file extension: ${ext}`);
  }
  if (
    detected.ext &&
    detected.ext !== '.bin' &&
    detected.ext !== '.zip' &&
    !(detected.ext === '.jpg' && ext === '.jpeg') &&
    detected.ext !== ext
  ) {
    throw new Error(`Uploaded ${kind} file contents (${detected.ext}) do not match extension (${ext})`);
  }

  const safeCompany = companyId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const dir = path.resolve(FIRM_VAULT_DIR, safeCompany, 'assets');
  if (!dir.startsWith(path.resolve(FIRM_VAULT_DIR) + path.sep)) {
    throw new Error('Invalid company asset directory');
  }
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.resolve(dir, `${kind}${ext.replace(/[^a-zA-Z0-9.]/g, '')}`);
  fs.writeFileSync(dest, buf);
  return dest;
}

export function createFirmVaultRouter(): Router {
  const router = Router();

  // Companies Registry
  router.get('/companies', (_req: Request, res: Response) => {
    res.json(listCompanies());
  });

  router.get('/registration-types', (_req: Request, res: Response) => {
    res.json(getCustomRegistrationTypes());
  });

  router.post('/registration-types', validateBody(customRegistrationTypeSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof customRegistrationTypeSchema>>(res, req);
    const type = addCustomRegistrationType(body.label);
    res.status(201).json({ success: true, type, types: getCustomRegistrationTypes() });
  });

  router.get('/readiness', (_req: Request, res: Response) => {
    res.json(evaluateVaultReadiness(listCompanies(), listKnowledgeCards(), listKnowledgeItems(), defaultVaultFolder()));
  });

  registerVaultImportRoutes(router);
  registerFirmFactRoutes(router);

  router.post('/companies', validateBody(upsertCompanySchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof upsertCompanySchema>>(res, req);
    // Another profile's firm is refused before any logo or letterhead is written for it (P-4b).
    if (body.id && companyExists(body.id) && !isCompanyVisible(body.id)) {
      return sendError(res, 404, 'Company not found', 'NOT_FOUND');
    }
    const provisionalId = body.id?.trim() || `comp-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    let letterheadPath: string | null = null;
    let logoPath: string | null = null;
    try {
      if (body.letterhead_base64) {
        letterheadPath = saveCompanyAsset(
          provisionalId,
          'letterhead',
          body.letterhead_base64,
          body.letterhead_filename
        );
      }
      if (body.logo_base64) {
        logoPath = saveCompanyAsset(provisionalId, 'logo', body.logo_base64, body.logo_filename);
      }
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      return sendError(res, 400, err?.message || 'Invalid company asset payload', 'VALIDATION_ERROR');
    }

    const company = upsertCompany({
      id: body.id || provisionalId,
      legal_name: body.legal_name,
      short_name: body.short_name,
      firm_role: body.firm_role,
      entity_type: body.entity_type,
      registrations: body.registrations?.map(r => ({
        id: r.id,
        authorityKey: r.authorityKey,
        authorityLabel: r.authorityLabel,
        regNo: r.regNo ?? '',
        pecCategory: r.pecCategory ?? null,
        pecCodes: r.pecCodes ?? null,
        validUntil: r.validUntil ?? null
      })),
      ntn: body.ntn,
      sales_tax_regs: body.sales_tax_regs,
      secp_no: body.secp_no,
      pec_pseb_regs: body.pec_pseb_regs,
      annual_turnover_pkr: body.annual_turnover_pkr,
      authorized_signatory_name: body.authorized_signatory_name,
      authorized_signatory_designation: body.authorized_signatory_designation,
      registered_address: body.registered_address,
      letterhead_path: letterheadPath,
      logo_path: logoPath
    });
    res.status(body.id ? 200 : 201).json({ success: true, company });
  });

  router.post('/companies/:id/share', validateBody(shareCompanySchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof shareCompanySchema>>(res, req);
    if (!shareJvPartnerWithProfile(req.params.id, body.profile_id)) {
      return sendError(
        res,
        404,
        'Only a JV partner of this profile can be shared with an existing profile',
        'NOT_FOUND'
      );
    }
    res.json({ success: true });
  });

  router.delete('/companies/:id', (req: Request, res: Response) => {
    const deleted = deleteCompany(req.params.id);
    if (!deleted) return sendError(res, 404, 'Company not found', 'NOT_FOUND');
    res.json({ success: true });
  });

  // Layer 1 & 2B: Reference Documents & RAG Chunk Indexing
  router.get('/documents', validateQuery(listVaultQuerySchema), (_req: Request, res: Response) => {
    const q = getValidatedQuery<InferSchema<typeof listVaultQuerySchema>>(res);
    res.json(listKnowledgeItems(q.companyId));
  });

  router.post(
    '/documents',
    validateBody(uploadVaultDocSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const body = getValidatedBody<InferSchema<typeof uploadVaultDocSchema>>(res, req);
      if (!getCompanyById(body.company_id)) {
        return sendError(res, 404, 'Company not found', 'NOT_FOUND');
      }
      const buffer = decodeBase64Payload(body.base64Data);
      if (buffer.length === 0) {
        return sendError(res, 400, 'Uploaded document payload is empty', 'VALIDATION_ERROR');
      }
      const item = await ingestKnowledgeDocument({
        companyId: body.company_id,
        title: body.title,
        docKind: body.doc_kind,
        filename: body.filename,
        buffer,
        mimeType: body.mimeType
      });
      res.status(201).json({ success: true, document: item });
    })
  );

  router.post(
    '/documents/:id/extract-cards',
    asyncHandler(async (req: Request, res: Response) => {
      if (!getKnowledgeItemById(req.params.id)) {
        return sendError(res, 404, 'Vault document not found', 'NOT_FOUND');
      }
      const result = await extractCardsFromVaultDocument(req.params.id);
      if (!result) {
        return sendError(res, 404, 'Vault document not found', 'NOT_FOUND');
      }
      res.json({ success: true, ...result });
    })
  );

  router.delete('/documents/:id', (req: Request, res: Response) => {
    const ok = removeKnowledgeDocument(req.params.id);
    if (!ok) return sendError(res, 404, 'Vault document not found', 'NOT_FOUND');
    res.json({ success: true });
  });

  // Layer 2A: Typed Knowledge Cards
  router.get('/cards', validateQuery(listVaultQuerySchema), (_req: Request, res: Response) => {
    const q = getValidatedQuery<InferSchema<typeof listVaultQuerySchema>>(res);
    res.json(
      listKnowledgeCards({
        companyId: q.companyId,
        cardType: q.cardType,
        verifiedOnly: q.verifiedOnly
      })
    );
  });

  // Upgrade 4.4: duplicate card review & merge
  router.get('/cards/duplicates', validateQuery(duplicateCardsQuerySchema), (_req: Request, res: Response) => {
    const q = getValidatedQuery<InferSchema<typeof duplicateCardsQuerySchema>>(res);
    res.json({ pairs: findDuplicateKnowledgeCardGroups(q.companyId) });
  });

  router.post('/cards/merge', validateBody(mergeCardsSchema), (req: Request, res: Response) => {
    const { primaryId, duplicateId } = getValidatedBody<InferSchema<typeof mergeCardsSchema>>(res, req);
    try {
      res.json({ success: true, card: mergeKnowledgeCards(primaryId, duplicateId) });
    } catch (errCaught) {
      if (errCaught instanceof CardMergeError) return sendError(res, 400, errCaught.message, 'BAD_REQUEST');
      throw errCaught;
    }
  });

  router.post('/cards', validateBody(upsertCardSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof upsertCardSchema>>(res, req);
    if (!getCompanyById(body.company_id)) {
      return sendError(res, 404, 'Company not found', 'NOT_FOUND');
    }
    if (body.source_item_id && !getKnowledgeItemById(body.source_item_id)) {
      return sendError(res, 400, 'Referenced source_item_id not found', 'VALIDATION_ERROR');
    }
    let normalizedValidUntil: string | null | undefined = body.valid_until;
    if (typeof body.valid_until === 'string') {
      const trimmed = body.valid_until.trim();
      if (!trimmed) {
        normalizedValidUntil = null;
      } else {
        const parsedMs = Date.parse(trimmed);
        if (!Number.isFinite(parsedMs)) {
          return sendError(res, 400, `Invalid valid_until date: "${trimmed}"`, 'VALIDATION_ERROR');
        }
        normalizedValidUntil = trimmed;
      }
    }
    const card = upsertKnowledgeCard({
      id: body.id,
      company_id: body.company_id,
      card_type: body.card_type,
      title: body.title,
      source_item_id: body.source_item_id,
      verified: body.verified ? 1 : 0,
      valid_until: normalizedValidUntil,
      fields: body.fields
    });
    res.status(body.id ? 200 : 201).json({ success: true, card });
  });

  router.patch('/cards/:id/verify', validateBody(verifyCardSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof verifyCardSchema>>(res, req);
    if (!getKnowledgeCardById(req.params.id)) {
      return sendError(res, 404, 'Knowledge card not found', 'NOT_FOUND');
    }
    const card = setKnowledgeCardVerified(req.params.id, body.verified);
    res.json({ success: true, card });
  });

  router.delete('/cards/:id', (req: Request, res: Response) => {
    const deleted = deleteKnowledgeCard(req.params.id);
    if (!deleted) return sendError(res, 404, 'Knowledge card not found', 'NOT_FOUND');
    res.json({ success: true });
  });

  // Expiry Warnings (30-day statutory_proof window)
  router.get('/warnings', (_req: Request, res: Response) => {
    res.json({ expiringStatutoryCards: getExpiringStatutoryCards(30) });
  });

  // Company Registration Expiry Warnings (60-day default window)
  router.get('/expiry-warnings', validateQuery(expiryWarningsQuerySchema), (_req: Request, res: Response) => {
    const q = getValidatedQuery<InferSchema<typeof expiryWarningsQuerySchema>>(res);
    res.json(collectRegistrationExpiryWarnings(listCompanies(), { withinDays: q.days ?? DEFAULT_EXPIRY_WARNING_DAYS }));
  });

  // Hybrid SQLite RAG Semantic Search
  router.post(
    '/search',
    validateBody(ragSearchSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const body = getValidatedBody<InferSchema<typeof ragSearchSchema>>(res, req);
      const hits = await retrieveTopChunks(body.query, {
        companyIds: body.companyIds,
        topK: body.topK ?? 5
      });
      res.json({ success: true, hits });
    })
  );

  return router;
}
