import { getAppSetting, getDeepSeekApiKey, getGeminiApiKey, isAiToolEnabled } from '../../db/index.js';
import { callTextAiCompletion } from '../textAiClient.js';
import { getAiClient, generateWithFallback, hasTextAiEngine } from '../ocrService.js';
import { tryConsumeDailyAiText } from '../ingestBudget.js';
import type {
  CompanyProfile,
  GapReport,
  KnowledgeCard,
  ProposalOutlineSection,
  ProposalPackType,
  RfpPrescribedForm,
  Tender
} from '../../../shared/types.js';
import { PACK_TITLES } from './proposalShared.js';

/** AI-assisted (RAG-grounded) proposal Markdown drafting with a deterministic fallback. */

export async function draftMarkdownWithAiOrFallback(params: {
  tender: Tender;
  packType: ProposalPackType;
  lead: CompanyProfile | null;
  jvPartners: CompanyProfile[];
  verifiedCards: KnowledgeCard[];
  forms: RfpPrescribedForm[];
  ragExcerpts: string;
  outline?: ProposalOutlineSection[];
}): Promise<string> {
  const { tender, packType, lead, jvPartners, verifiedCards, forms, ragExcerpts, outline } = params;
  const gapReport = tender.gap_report as GapReport | null;
  const relevantForms = forms.filter(f => f.status !== 'skip' && f.target_pack === packType);

  const deterministicBuild = (): string => {
    const sections: string[] = [];
    const leadLabel = lead ? `${lead.legal_name} (${lead.short_name})` : '[ACTION REQUIRED: Assign Lead Bidder]';
    const jvLabel = jvPartners.length > 0 ? jvPartners.map(j => j.legal_name).join(', ') : 'None (Single Entity)';

    sections.push(`# ${PACK_TITLES[packType]}`);
    sections.push(`- Lead Bidder: ${leadLabel}`);
    sections.push(`- JV Partner(s): ${jvLabel}`);

    if (relevantForms.length > 0) {
      sections.push('\n## Prescribed RFP Forms Referenced');
      for (const f of relevantForms) {
        sections.push(`- ${f.form_code}: ${f.title} (${f.source_doc}, ${f.page_range}, fidelity: ${f.fidelity})`);
      }
    }

    if (packType === 'pack1_gonogo') {
      sections.push('\n## Opportunity Bid Brief');
      if (tender.bid_brief) {
        sections.push(
          `- Bid Security: ${tender.bid_brief.bidSecurityAmount || '[ACTION REQUIRED: Verify Bid Security]'}`
        );
        sections.push(`- Tender Fee: ${tender.bid_brief.tenderFee || 'Not specified'}`);
        sections.push(`- Bid Method: ${tender.bid_brief.bidMethod || 'Standard'}`);
        sections.push(
          `- Required Registrations: ${(tender.bid_brief.requiredRegistrations || []).join(', ') || 'None extracted'}`
        );
      } else {
        sections.push('[ACTION REQUIRED: Run Extract with AI to populate structured BidBrief]');
      }
      sections.push('\n## Compliance Matrix & Verified Evidence');
      const reqs = tender.bid_brief?.requiredRegistrations || [];
      if (reqs.length === 0) {
        sections.push('- No mandatory registration tokens extracted; review RFP eligibility section manually.');
      } else {
        const allMembers = [lead, ...jvPartners].filter((c): c is CompanyProfile => Boolean(c));
        for (const req of reqs) {
          const matchedCard = verifiedCards.find(c =>
            `${c.title} ${JSON.stringify(c.fields)}`.toLowerCase().includes(req.toLowerCase())
          );
          if (matchedCard) {
            sections.push(`- ${req}: Verified Card — ${matchedCard.title} (${matchedCard.card_type})`);
          } else if (/\bntn\b/i.test(req) && allMembers.length > 0 && allMembers.every(m => Boolean(m.ntn?.trim()))) {
            sections.push(
              `- ${req}: Verified Company Profiles — NTN on file for all ${allMembers.length} bid team member(s)`
            );
          } else if (/\bsecp\b/i.test(req) && allMembers.some(m => Boolean(m.secp_no?.trim()))) {
            sections.push(`- ${req}: Verified Company Profile — SECP registration on file`);
          } else {
            sections.push(`- ${req}: [ACTION REQUIRED: Add and verify statutory_proof card for ${req}]`);
          }
        }
      }
      if (gapReport?.gaps?.length) {
        sections.push('\n## Compliance Gap Summary');
        for (const g of gapReport.gaps) {
          sections.push(`- [${g.risk_level.toUpperCase()}] ${g.area}: ${g.description} -> ${g.recommendation}`);
        }
      }
    } else if (packType === 'pack2_queries') {
      sections.push('\n## Pre-Bid Clarification Requests');
      if (gapReport?.gaps?.length) {
        gapReport.gaps.forEach((g, idx) => {
          sections.push(`${idx + 1}. Regarding ${g.area} (${g.requirement}): Please clarify whether ${g.description}`);
        });
      } else {
        sections.push(
          '1. [ACTION REQUIRED: Review RFP evaluation criteria and insert specific technical/commercial queries prior to pre-bid deadline]'
        );
      }
    } else if (packType === 'pack3_technical') {
      sections.push('\n## 1. Executive Summary & Firm Background');
      const boiler = verifiedCards.find(c => c.card_type === 'boilerplate_block');
      sections.push(
        String(boiler?.fields?.summary || '') ||
          `${leadLabel} submits this technical proposal in response to ${tender.title}.`
      );

      sections.push('\n## 2. Technical Approach & Methodology');
      const meth = verifiedCards.find(c => c.card_type === 'methodology_block');
      sections.push(
        String(meth?.fields?.summary || '') ||
          ragExcerpts ||
          '[ACTION REQUIRED: Elaborate project-specific technical methodology]'
      );

      sections.push('\n## 3. Relevant Past Experience');
      const creds = verifiedCards.filter(c => c.card_type === 'project_credential');
      if (creds.length === 0) {
        sections.push(
          '[ACTION REQUIRED: Verify project_credential cards in Firm Vault to populate experience section]'
        );
      } else {
        for (const c of creds) {
          sections.push(`- ${c.title}: ${c.fields?.summary || 'Verified project credential'}`);
        }
      }

      sections.push('\n## 4. Proposed Team Composition');
      const cvs = verifiedCards.filter(c => c.card_type === 'personnel_cv');
      if (cvs.length === 0) {
        sections.push('[ACTION REQUIRED: Verify personnel_cv cards in Firm Vault to populate key experts]');
      } else {
        for (const c of cvs) {
          sections.push(`- ${c.title}: ${c.fields?.summary || 'Verified CV'}`);
        }
      }
    } else if (packType === 'pack4_declarations') {
      sections.push('\n## Bid Submission Letter & Prescribed Undertakings');
      sections.push(`To: ${tender.organization}`);
      sections.push(
        `Subject: Submission of Bid for ${tender.title} (Ref: ${tender.reference_no || '[ACTION REQUIRED: Verify Ref]'})`
      );
      sections.push(
        `\nWe, ${leadLabel}, hereby submit our proposal in accordance with the bidding documents. All statements and credentials herein are true and verified.`
      );
      if (lead?.authorized_signatory_name?.trim()) {
        sections.push(
          `\nAuthorized Signatory: ${lead.authorized_signatory_name.trim()}${
            lead.authorized_signatory_designation?.trim() ? ` (${lead.authorized_signatory_designation.trim()})` : ''
          }`
        );
      } else {
        sections.push(
          '\n[ACTION REQUIRED: Authorized Signatory Name, Designation, Signature & Company Stamp before submission]'
        );
      }
    } else if (packType === 'custom_document' && outline) {
      for (const sec of outline) {
        sections.push(`\n## ${sec.heading}`);
        sections.push(sec.notes || '[ACTION REQUIRED: Complete section details]');
      }
    }

    return sections.join('\n');
  };

  const allowGeminiPrivate = getAppSetting('allow_gemini_firm_private') === 'true';
  const hasDeepSeek = Boolean(getDeepSeekApiKey());
  const hasGemini = Boolean(getGeminiApiKey()) && allowGeminiPrivate;
  if (
    isAiToolEnabled('proposal_studio') &&
    (hasDeepSeek || hasGemini) &&
    hasTextAiEngine() &&
    tryConsumeDailyAiText()
  ) {
    const sanitizeCompanyForAi = (company: CompanyProfile | null | undefined) => {
      if (!company) return null;
      const {
        logo_path: _logo,
        letterhead_path: _letterhead,
        ...rest
      } = company as CompanyProfile & {
        logo_path?: string | null;
        letterhead_path?: string | null;
      };
      return rest;
    };
    const prompt = `You are drafting ${PACK_TITLES[packType]} in English for a Pakistani procurement bid.
STRICT FACT-LOCK RULE: Use ONLY verified facts from the Firm Vault data below. Never invent contract values, dates, personnel names, or registrations. If a required fact is missing, insert "[ACTION REQUIRED: <what is needed>]".

Opportunity: ${tender.title} (${tender.reference_no || 'N/A'})
Agency: ${tender.organization}
Lead Bidder: ${JSON.stringify(sanitizeCompanyForAi(lead))}
JV Partners: ${JSON.stringify(jvPartners.map(sanitizeCompanyForAi))}
Verified Knowledge Cards: ${JSON.stringify(verifiedCards.slice(0, 20))}
Included RFP Prescribed Forms: ${JSON.stringify(relevantForms)}
${outline ? `Approved Outline: ${JSON.stringify(outline)}` : ''}
Reference Excerpts:
${ragExcerpts.slice(0, 4000)}

Write clean Markdown with #, ##, ### headings and bullet points.`;

    if (getDeepSeekApiKey()) {
      const out = await callTextAiCompletion({
        systemPrompt: 'Write concise, formal procurement proposal prose in English following strict Fact-Lock rules.',
        userPrompt: prompt,
        temperature: 0.2,
        privacyClass: 'firm_private',
        toolId: 'proposal_studio'
      });
      if (out) return out;
    }

    const geminiKey = getGeminiApiKey();
    if (geminiKey && getAppSetting('allow_gemini_firm_private') === 'true') {
      try {
        const ai = getAiClient(geminiKey);
        const out = await generateWithFallback(ai, {
          contents: [{ role: 'user', parts: [{ text: prompt }] }]
        });
        if (out) return out;
      } catch {
        // Fallback to deterministic build
      }
    }
  }

  return deterministicBuild();
}
