import { getTenderById, listCompanies, listKnowledgeCards, setTenderEligibility } from '../db/index.js';
import { evaluateEligibility } from '../domain/eligibilityGate.js';
import { normalizeRfpRules, selectEligibilityText } from '../domain/eligibilityParsing.js';
import {
  ELIGIBILITY_MIN_TEXT_CHARS,
  type EligibilityReport,
  type RfpEligibilityClause,
  type RfpEligibilityRules
} from '../../shared/eligibility.js';
import type { Tender } from '../../shared/types.js';
import { tryStartAiTextCall } from './ingestBudget.js';
import { parseAiJsonValue } from './ocrResponseParser.js';
import { callTextAiCompletionDetailed } from './textAiClient.js';
import { ensureTenderChatCorpus } from './tenderChatCorpus.js';

export type EligibilityErrorCode = 'NOT_FOUND' | 'NO_TEXT';

export class EligibilityError extends Error {
  constructor(
    readonly code: EligibilityErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'EligibilityError';
  }
}

const SYSTEM_PROMPT = `You read the eligibility and qualification section of a Pakistani public tender (RFP) and list its knockout requirements. Use only the text given. Never invent a requirement. Each page of the text starts with a tag such as [File.pdf p.18]; copy the tag of the page a requirement comes from into "citation". Return strict JSON only.`;

const USER_INSTRUCTIONS = `Return JSON: {"clauses":[{"kind":"registration|pec_category|turnover|similar_projects|bid_security|jv_rules|local_office|other","requirement":"short sentence in the RFP's words","value":"registration name such as NTN, GST, PRA, SRB, KPRA, SECP, or PEC category such as C-2; else null","amount_pkr":"minimum average annual turnover or bid security amount in rupees as a number, else null","count":"number of similar projects required, else null","min_project_value_pkr":"minimum value of each similar project in rupees, else null","citation":"the page tag"}],"jv":{"allowed":"true, false, or null if the RFP does not say","max_partners":"number or null","lead_share_pct":"minimum lead partner share in percent or null","citation":"the page tag or null"}}
Use kind "registration" for each required registration or tax number (one clause each), "pec_category" for the minimum PEC contractor category, "turnover" for minimum average annual turnover or financial standing, "similar_projects" for the number and size of similar past projects, "bid_security" for the bid security, "local_office" for a local or provincial office, "jv_rules" only for joint venture conditions, and "other" for anything else that could disqualify a bidder. Return {"clauses":[],"jv":{"allowed":null,"max_partners":null,"lead_share_pct":null,"citation":null}} when the text has no eligibility requirements.`;

/** What the tender's own brief already says, used when no AI is connected: registrations, experience, bid security. */
function rulesFromBidBrief(tender: Tender): RfpEligibilityRules {
  const brief = tender.bid_brief;
  const clauses: RfpEligibilityClause[] = [];
  for (const reg of brief?.requiredRegistrations ?? []) {
    clauses.push({ kind: 'registration', requirement: `Registration required: ${reg}`, value: reg, citation: null });
  }
  if (brief?.requiredExperience) {
    clauses.push({ kind: 'other', requirement: brief.requiredExperience, citation: null });
  }
  if (brief?.bidSecurityAmount) {
    clauses.push({ kind: 'bid_security', requirement: `Bid security ${brief.bidSecurityAmount}`, citation: null });
  }
  return { clauses, jv: { allowed: null, maxPartners: null, leadSharePct: null, citation: null } };
}

async function readRulesWithAi(
  tender: Tender,
  corpusText: string
): Promise<{ rules: RfpEligibilityRules; model: string } | null> {
  if (!tryStartAiTextCall('eligibility_check')) return null;
  const res = await callTextAiCompletionDetailed({
    systemPrompt: SYSTEM_PROMPT,
    userPrompt: `Tender: ${tender.title}\nProcuring agency: ${tender.organization ?? 'unknown'}\n\n${USER_INSTRUCTIONS}\n\nTEXT:\n${selectEligibilityText(corpusText)}`,
    jsonMode: true,
    temperature: 0,
    privacyClass: 'public_tender',
    toolId: 'eligibility_check'
  });
  if (!res) return null;
  const rules = normalizeRfpRules(parseAiJsonValue<unknown>(res.text));
  return rules ? { rules, model: res.model } : null;
}

export interface CheckEligibilityOptions {
  /** Read the RFP again with the AI even when the tender already holds its rules. */
  refreshRules?: boolean;
  /** Do not fall back to the tender's brief when the AI cannot read the RFP (the background worker). */
  aiOnly?: boolean;
}

/**
 * Checks one tender against the Firm Vault and saves the verdict. The RFP is read by the AI once and its clauses
 * are kept on the tender, so a later check after a Vault change is free; matching itself is plain code.
 */
export async function checkTenderEligibility(
  tenderId: string,
  options: CheckEligibilityOptions = {}
): Promise<EligibilityReport | null> {
  const tender = getTenderById(tenderId);
  if (!tender) throw new EligibilityError('NOT_FOUND', 'Tender not found');

  let rules: RfpEligibilityRules | null = null;
  let model = 'none';
  const previous = tender.eligibility_report;
  if (previous && !options.refreshRules && previous.model !== 'bid-brief' && previous.model !== 'none') {
    rules = previous.rules;
    model = previous.model;
  }

  if (!rules) {
    const corpus = await ensureTenderChatCorpus(tender.id, tender.cached_dossiers ?? [], tender);
    const text = corpus?.text ?? '';
    const read = text.length >= ELIGIBILITY_MIN_TEXT_CHARS ? await readRulesWithAi(tender, text) : null;
    if (read) {
      rules = read.rules;
      model = read.model;
    } else if (options.aiOnly) {
      return null;
    } else {
      rules = rulesFromBidBrief(tender);
      model = rules.clauses.length > 0 ? 'bid-brief' : 'none';
      if (text.length < ELIGIBILITY_MIN_TEXT_CHARS && rules.clauses.length === 0) {
        throw new EligibilityError('NO_TEXT', 'This tender has no readable document text yet.');
      }
    }
  }

  const report = evaluateEligibility({
    rules,
    companies: listCompanies(),
    cards: listKnowledgeCards({ verifiedOnly: true }),
    model
  });
  setTenderEligibility(tender.id, report);
  return report;
}
