import { FIRM_PROJECT_ROLE_LABELS, type FirmProject, type FirmProjectInput } from '../../../../../shared/firmProjects';

/** The project form's text fields; everything is a string until the form is saved. */
export interface ProjectFormState {
  company_id: string;
  title: string;
  client: string;
  funder: string;
  sector: string;
  province: string;
  value: string;
  start_date: string;
  end_date: string;
  role: FirmProjectInput['role'];
  jv_share_pct: string;
  reference_no: string;
  description: string;
  certificate_item_id: string;
  source_card_id: string;
}

export const ROLE_OPTIONS = Object.entries(FIRM_PROJECT_ROLE_LABELS) as Array<
  [NonNullable<FirmProjectInput['role']>, string]
>;

export function emptyProjectForm(companyId: string): ProjectFormState {
  return {
    company_id: companyId,
    title: '',
    client: '',
    funder: '',
    sector: '',
    province: '',
    value: '',
    start_date: '',
    end_date: '',
    role: 'lead',
    jv_share_pct: '',
    reference_no: '',
    description: '',
    certificate_item_id: '',
    source_card_id: ''
  };
}

/** Rupees as the operator writes them: `45,000,000`, `45 million` or `45m`. Null when empty or unreadable. */
export function parsePkr(text: string): number | null {
  const clean = text.toLowerCase().replace(/[,\s]|pkr|rs\.?/g, '');
  const match = /^(\d+(?:\.\d+)?)(billion|bn|b|crore|cr|million|mn|m|lakh|lac|k)?$/.exec(clean);
  if (!match) return null;
  const factor = {
    billion: 1e9,
    bn: 1e9,
    b: 1e9,
    crore: 1e7,
    cr: 1e7,
    million: 1e6,
    mn: 1e6,
    m: 1e6,
    lakh: 1e5,
    lac: 1e5,
    k: 1e3
  }[match[2] ?? ''];
  return Math.round(Number(match[1]) * (factor ?? 1));
}

const text = (value: string | null | undefined) => value ?? '';

export function formFromProject(project: FirmProject): ProjectFormState {
  return {
    company_id: project.company_id,
    title: project.title,
    client: text(project.client),
    funder: text(project.funder),
    sector: text(project.sector),
    province: text(project.province),
    value: project.value_pkr != null ? project.value_pkr.toLocaleString('en-US') : '',
    start_date: text(project.start_date),
    end_date: text(project.end_date),
    role: project.role,
    jv_share_pct: project.jv_share_pct != null ? String(project.jv_share_pct) : '',
    reference_no: text(project.reference_no),
    description: text(project.description),
    certificate_item_id: text(project.certificate_item_id),
    source_card_id: text(project.source_card_id)
  };
}

export function formFromDraft(draft: FirmProjectInput): ProjectFormState {
  return formFromProject({
    ...draft,
    role: draft.role ?? 'lead',
    id: '',
    confirmed_at: '',
    created_at: '',
    updated_at: ''
  });
}

/** The server body for a form, or the plain-words problem with it. */
export function projectBodyFromForm(form: ProjectFormState): { body: FirmProjectInput } | { error: string } {
  if (!form.title.trim()) return { error: 'Give the project a title.' };
  const value = form.value.trim() ? parsePkr(form.value) : null;
  if (form.value.trim() && value === null)
    return { error: 'Write the contract value as a number, for example 45,000,000 or 45 million.' };
  const share = form.jv_share_pct.trim() ? Number(form.jv_share_pct) : null;
  if (share !== null && !(share >= 0 && share <= 100)) return { error: 'The JV share must be between 0 and 100.' };
  if (form.start_date && form.end_date && form.end_date < form.start_date)
    return { error: 'The end date is before the start date.' };
  return {
    body: {
      company_id: form.company_id,
      title: form.title.trim(),
      client: form.client || null,
      funder: form.funder || null,
      sector: form.sector || null,
      province: form.province || null,
      value_pkr: value,
      start_date: form.start_date || null,
      end_date: form.end_date || null,
      role: form.role,
      jv_share_pct: share,
      reference_no: form.reference_no || null,
      description: form.description || null,
      certificate_item_id: form.certificate_item_id || null,
      source_card_id: form.source_card_id || null
    }
  };
}
