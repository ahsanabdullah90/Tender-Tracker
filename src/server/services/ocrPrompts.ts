/** Tender extraction JSON schema and the vision prompt shared by the Gemini and Claude Vision OCR paths. */

export const TENDER_JSON_SCHEMA = {
  type: 'object',
  properties: {
    referenceNo: { type: 'string', nullable: true },
    organization: { type: 'string' },
    title: { type: 'string' },
    closingDateISO: { type: 'string', nullable: true },
    closingDateFormatted: { type: 'string' },
    estimatedValue: { type: 'string', nullable: true },
    summaryScope: { type: 'string' },
    isCorrigendum: { type: 'boolean' },
    bidBrief: {
      type: 'object',
      nullable: true,
      properties: {
        bidSecurityAmount: { type: 'string', nullable: true },
        tenderFee: { type: 'string', nullable: true },
        requiredRegistrations: { type: 'array', items: { type: 'string' } },
        requiredExperience: { type: 'string', nullable: true },
        deliverablesSummary: { type: 'array', items: { type: 'string' } },
        bidMethod: { type: 'string', nullable: true }
      }
    }
  },
  required: ['organization', 'title', 'closingDateFormatted', 'summaryScope', 'isCorrigendum']
};

export const TENDER_VISION_PROMPT = `You are a procurement data extraction specialist for Pakistan government and multilateral tender notices.
Analyze this tender notice image or PDF document and extract the official tender details into strict JSON matching the schema.

Important guidelines:
- Organizations are often federal/provincial departments (e.g., FDE, PPRA, NDMA, PSDF, PEEF, Ignite, PSEB, UNGM, GIZ).
- Look carefully for submission/closing deadlines (e.g., "bids must reach by 15-11-2026 at 11:00 AM") and convert to ISO 8601 with +05:00 PKT offset when possible.
- If the deadline date is not explicitly mentioned, return "Not Available" for closingDateFormatted and null for closingDateISO.
- For summaryScope, write a clean, scannable "First Look" brief (2 to 4 bullet points using "• ") covering:
  • Scope of work / items or services being procured
  • Eligibility criteria (PEC category, experience, tax/NTN, turnover) if stated
  • Bid security / earnest money / tender fee and submission method if stated
  If any of these details are not present in the document, explicitly mention that they are not stated in the notice.
- Also populate the structured "bidBrief" object whenever mentioned: bidSecurityAmount (CDR/earnest money % or PKR), tenderFee, requiredRegistrations (e.g. ["PEC C5", "AEDB C2", "NTN", "GST", "PRA"]), requiredExperience, deliverablesSummary (3-5 short items), and bidMethod (e.g. "Single Stage - Two Envelope").
- Check if this is an "Extension Notice", "Corrigendum", "Addendum", or "Amendment". Set isCorrigendum: true if so.`;
