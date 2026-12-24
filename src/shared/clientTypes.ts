/** Client list (EX-4a): the shapes GET /api/clients returns and the found-via answers. */

export interface ClientSource {
  id: number;
  kind: 'portal' | 'own_site';
  portal_id: string | null;
  url: string | null;
  /** false = pre-filled from where the client's tenders were found; the operator has not confirmed it yet. */
  confirmed: boolean;
}

export interface Client {
  id: number;
  name: string;
  newspaperOnly: boolean;
  coverage: 'covered' | 'suggested' | 'missing';
  sources: ClientSource[];
  tenderCount: number;
  /** Newest first-seen listing of this client (kept or filtered out), null when none. */
  lastSeenAt: string | null;
  /** A covered client with a source and no new listing for the quiet-days setting. */
  quiet: boolean;
}

/** A tracked tender whose client has no source yet and that has no "where did you find it?" answer. */
export interface FoundViaPrompt {
  tender_id: string;
  title: string;
  client_id: number;
  client: string;
}

export interface ClientsResponse {
  clients: Client[];
  quietDays: number;
  summary: { total: number; covered: number; quiet: number };
  prompts: FoundViaPrompt[];
}

export type FoundViaAnswer = 'portal' | 'own_site' | 'newspaper' | 'other';
