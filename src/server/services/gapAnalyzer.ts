import {
  getAppSetting,
  getCompanyById,
  getDeepSeekApiKey,
  getGeminiApiKey,
  getTenderBidTeam,
  getTenderById,
  getTenderExtractedText,
  isAiToolEnabled,
  listKnowledgeCards,
  setTenderGapReport
} from '../db/index.js';
import { callTextAiCompletionDetailed } from './textAiClient.js';
import { getAiClient, generateWithFallback, hasTextAiEngine } from './ocrService.js';
import { tryConsumeDailyAiText } from './ingestBudget.js';
import { retrieveTopChunks } from './ragService.js';
import type { CompanyProfile, ComplianceGapItem, GapReport, KnowledgeCard, Tender } from '../../shared/types.js';
import { asErrorLike } from '../../shared/errors.js';

function normalizeGapItem(input: unknown): ComplianceGapItem | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const area = typeof raw.area === 'string' && raw.area.trim() ? raw.area.trim() : 'General Compliance';
  const description = typeof raw.description === 'string' ? raw.description.trim() : '';
  const requirement = typeof raw.requirement === 'string' && raw.requirement.trim() ? raw.requirement.trim() : area;
  if (!description) return null;

  const riskRaw = String(raw.risk_level || 'medium').toLowerCase();
  const risk_level: 'high' | 'medium' | 'low' =
    riskRaw === 'high' || riskRaw === 'critical' ? 'high' : riskRaw === 'low' ? 'low' : 'medium';

  const recommendation =
    typeof raw.recommendation === 'string' && raw.recommendation.trim()
      ? raw.recommendation.trim()
      : 'Verify against Firm Vault records and confirm with Bid Lead.';

  const matched_evidence = Array.isArray(raw.matched_evidence)
    ? raw.matched_evidence.map((x: unknown) => String(x || '').trim()).filter(Boolean)
    : undefined;

  return {
    area,
    requirement,
    description,
    risk_level,
    recommendation,
    ...(matched_evidence ? { matched_evidence } : {})
  };
}

function parseGapReportJson(rawText: string, modelLabel: string): GapReport | null {
  try {
    const cleaned = rawText
      .replace(/^```json\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim();
    const objStart = cleaned.indexOf('{');
    const arrStart = cleaned.indexOf('[');
    const start = arrStart !== -1 && (objStart === -1 || arrStart < objStart) ? arrStart : objStart;
    if (start === -1) return null;
    const isArrayRoot = start === arrStart;
    const end = isArrayRoot ? cleaned.lastIndexOf(']') : cleaned.lastIndexOf('}');
    if (end <= start) return null;
    const repairedJson = cleaned.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
    const parsed = JSON.parse(repairedJson);

    const rawGaps = Array.isArray(parsed?.gaps) ? parsed.gaps : Array.isArray(parsed) ? parsed : [];
    const gaps = rawGaps
      .map(normalizeGapItem)
      .filter((g: ComplianceGapItem | null): g is ComplianceGapItem => Boolean(g));
    const hasHigh = gaps.some((g: ComplianceGapItem) => g.risk_level === 'high');
    const readinessRaw = String(parsed?.overall_readiness || '').toLowerCase();
    let overall_readiness: GapReport['overall_readiness'] =
      readinessRaw === 'ready' || readinessRaw === 'gaps_found' || readinessRaw === 'critical_gaps'
        ? (readinessRaw as GapReport['overall_readiness'])
        : gaps.length === 0
          ? 'ready'
          : hasHigh
            ? 'critical_gaps'
            : 'gaps_found';
    if (hasHigh) overall_readiness = 'critical_gaps';

    const summary =
      typeof parsed?.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : gaps.length === 0
          ? 'No compliance gaps detected against verified Firm Vault records.'
          : `Identified ${gaps.length} compliance gap(s) requiring attention before submission.`;

    return {
      generated_at: new Date().toISOString(),
      model: modelLabel,
      summary,
      overall_readiness,
      gaps
    };
  } catch {
    return null;
  }
}

/**
 * Deterministic fallback gap checker when no LLM key is configured or budget is spent:
 * checks tender.bid_brief.requiredRegistrations & requiredExperience against Bid Team profiles
 * and verified knowledge_cards.
 */
function isExpiredStatutoryCard(card: KnowledgeCard): boolean {
  if (card.card_type !== 'statutory_proof' || !card.valid_until) return false;
  const ts = Date.parse(card.valid_until);
  return !Number.isNaN(ts) && ts < Date.now();
}

export function buildDeterministicGapReport(
  tender: Tender,
  companies: CompanyProfile[],
  verifiedCards: KnowledgeCard[]
): GapReport {
  const gaps: ComplianceGapItem[] = [];
  const brief = tender.bid_brief;

  if (companies.length === 0) {
    gaps.push({
      area: 'Bid Team Assignment',
      requirement: 'Assign Lead Bidder / JV Partner(s)',
      description: 'No company profile is assigned to this tender bid team yet.',
      risk_level: 'high',
      recommendation: 'Add your company in Sources > Firm Vault and assign a Lead Bidder in the tender Detail pane.'
    });
  }

  const expiredStatutory = verifiedCards.filter(isExpiredStatutoryCard);
  for (const exp of expiredStatutory) {
    gaps.push({
      area: 'Expired Statutory Registration',
      requirement: exp.title,
      description: `Statutory registration "${exp.title}" expired on ${exp.valid_until}.`,
      risk_level: 'high',
      recommendation: `Renew "${exp.title}" and update its validity date in Sources > Firm Vault.`
    });
  }

  for (const comp of companies) {
    if (!comp.ntn || !comp.ntn.trim()) {
      gaps.push({
        area: 'Statutory Registration',
        requirement: `NTN (${comp.short_name || comp.legal_name})`,
        description: `Assigned bid team member "${comp.legal_name}" does not have an NTN recorded in Firm Vault.`,
        risk_level: 'high',
        recommendation: `Add the NTN for ${comp.short_name || comp.legal_name} in Sources > Firm Vault.`
      });
    }
  }

  const activeVerifiedCards = verifiedCards.filter(c => !isExpiredStatutoryCard(c));
  const combinedRegText = [
    ...companies.map(c =>
      [
        c.ntn ? `ntn ${c.ntn}` : '',
        c.sales_tax_regs ? `gst strn sales tax ${c.sales_tax_regs}` : '',
        c.secp_no ? `secp ${c.secp_no}` : '',
        c.pec_pseb_regs || ''
      ]
        .filter(Boolean)
        .join(' ')
    ),
    ...activeVerifiedCards
      .filter(c => c.card_type === 'statutory_proof')
      .map(c => `${c.title} ${JSON.stringify(c.fields)}`)
  ]
    .join(' ')
    .toLowerCase();

  const reqRegs = brief?.requiredRegistrations || [];
  for (const reg of reqRegs) {
    const token = reg.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (token && !combinedRegText.replace(/[^a-z0-9]/g, '').includes(token)) {
      gaps.push({
        area: 'Statutory Registration',
        requirement: reg,
        description: `RFP requires "${reg}", but no valid verified statutory proof or company registration matching it was found.`,
        risk_level: 'high',
        recommendation: `Upload and verify a valid statutory_proof card for ${reg} under Firm Vault.`
      });
    }
  }

  if (brief?.requiredExperience && !activeVerifiedCards.some(c => c.card_type === 'project_credential')) {
    gaps.push({
      area: 'Past Experience',
      requirement: brief.requiredExperience,
      description:
        'RFP specifies prior project experience, but no verified project_credential cards exist for the Bid Team.',
      risk_level: 'medium',
      recommendation: 'Add and verify relevant project_credential cards in Firm Vault.'
    });
  }

  if (brief?.bidSecurityAmount) {
    gaps.push({
      area: 'Bid Security / CDR',
      requirement: brief.bidSecurityAmount,
      description: `Bid security (${brief.bidSecurityAmount}) must be arranged prior to submission.`,
      risk_level: 'low',
      recommendation: 'Confirm earnest money instrument preparation with finance.'
    });
  }

  const hasHigh = gaps.some(g => g.risk_level === 'high');
  return {
    generated_at: new Date().toISOString(),
    model: 'deterministic-rules',
    summary:
      gaps.length === 0
        ? 'Deterministic check passed: required registrations and credentials match assigned Firm Vault records.'
        : `Deterministic check found ${gaps.length} item(s) to verify before bid submission.`,
    overall_readiness: gaps.length === 0 ? 'ready' : hasHigh ? 'critical_gaps' : 'gaps_found',
    gaps
  };
}

/**
 * Sentinel Feature B: Compliance Gap Analyzer.
 * Audits RFP text & BidBrief against Bid Team company profiles, verified Knowledge Cards,
 * and top-k RAG chunks from Firm Vault, persisting `tenders.gap_report`.
 */
export async function analyzeTenderComplianceGaps(tenderId: string): Promise<GapReport | null> {
  const tender = getTenderById(tenderId);
  if (!tender) return null;

  const team = getTenderBidTeam(tenderId);
  const targetCompanyIds = team.map(m => m.company_id);
  const companies =
    targetCompanyIds.length > 0
      ? targetCompanyIds.map(id => getCompanyById(id)).filter((c): c is CompanyProfile => Boolean(c))
      : [];

  const verifiedCards =
    targetCompanyIds.length > 0 ? listKnowledgeCards({ companyIds: targetCompanyIds, verifiedOnly: true }) : [];

  const extractedText = getTenderExtractedText(tenderId);
  const rfpText = [
    `Title: ${tender.title}`,
    `Organization: ${tender.organization}`,
    tender.bid_brief ? `BidBrief: ${JSON.stringify(tender.bid_brief)}` : '',
    tender.description ? `Summary:\n${tender.description}` : '',
    extractedText ? `Extracted RFP Text:\n${extractedText.slice(0, 12_000)}` : ''
  ]
    .filter(Boolean)
    .join('\n\n');

  const ragHits = await retrieveTopChunks(`${tender.title} ${tender.description || ''}`, {
    ...(targetCompanyIds.length > 0 ? { companyIds: targetCompanyIds } : {}),
    topK: 5
  });

  const allowGeminiPrivate = getAppSetting('allow_gemini_firm_private') === 'true';
  const hasDeepSeek = Boolean(getDeepSeekApiKey());
  const hasGemini = Boolean(getGeminiApiKey()) && allowGeminiPrivate;
  if (isAiToolEnabled('gap_analysis') && (hasDeepSeek || hasGemini) && hasTextAiEngine() && tryConsumeDailyAiText()) {
    const teamContext = companies.map(c => ({
      legal_name: c.legal_name,
      ntn: c.ntn,
      sales_tax_regs: c.sales_tax_regs,
      secp_no: c.secp_no,
      pec_pseb_regs: c.pec_pseb_regs,
      annual_turnover_pkr: c.annual_turnover_pkr
    }));

    const cardsContext = verifiedCards.slice(0, 25).map(c => ({
      type: c.card_type,
      title: c.title,
      valid_until: c.valid_until,
      fields: c.fields
    }));

    const ragContext = ragHits
      .map(h => `[${h.itemTitle} | score=${h.score.toFixed(2)}]: ${h.content.slice(0, 800)}`)
      .join('\n\n');

    const prompt = `You are a strict procurement Compliance Auditor for a Pakistani bidding firm.
Compare the RFP requirements below against the Firm Vault evidence (Bid Team profiles, verified Knowledge Cards, and reference excerpts).
Identify concrete eligibility gaps, missing statutory documents, experience shortfalls, or risks. Do NOT invent credentials not present in the Firm Vault.

RFP Opportunity:
${rfpText.slice(0, 14_000)}

Assigned Bid Team Profiles:
${JSON.stringify(teamContext)}

Verified Knowledge Cards:
${JSON.stringify(cardsContext)}

Relevant Reference Document Excerpts:
${ragContext || 'None uploaded'}

Return strictly valid JSON with keys:
- "summary": 1-2 sentence readiness overview
- "overall_readiness": "ready" | "gaps_found" | "critical_gaps"
- "gaps": array of objects with:
  - "area": string (e.g. "Statutory Registration", "PEC Category", "Past Experience", "Key Personnel", "Financial Turnover", "Bid Security")
  - "requirement": exact RFP requirement
  - "description": clear explanation of the gap or risk
  - "risk_level": "high" | "medium" | "low"
  - "recommendation": actionable next step
  - "matched_evidence": string[] of matching Vault items if partially satisfied`;

    if (getDeepSeekApiKey()) {
      const res = await callTextAiCompletionDetailed({
        systemPrompt: 'Return strictly valid JSON matching the requested schema.',
        userPrompt: prompt,
        jsonMode: true,
        temperature: 0.1,
        privacyClass: 'firm_private',
        toolId: 'gap_analysis'
      });
      if (res) {
        const parsed = parseGapReportJson(res.text, res.model);
        if (parsed) {
          setTenderGapReport(tenderId, parsed);
          return parsed;
        }
      }
    }

    const geminiKey = getGeminiApiKey();
    if (geminiKey && getAppSetting('allow_gemini_firm_private') === 'true') {
      try {
        const ai = getAiClient(geminiKey);
        const raw = await generateWithFallback(ai, {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          config: { responseMimeType: 'application/json' }
        });
        if (raw) {
          const parsed = parseGapReportJson(raw, 'gemini-flash');
          if (parsed) {
            setTenderGapReport(tenderId, parsed);
            return parsed;
          }
        }
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        console.warn('[GapAnalyzer] Gemini fallback failed:', err instanceof Error ? err.message : String(err));
      }
    }
  }

  const deterministic = buildDeterministicGapReport(tender, companies, verifiedCards);
  setTenderGapReport(tenderId, deterministic);
  return deterministic;
}
