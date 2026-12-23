/**
 * The profile this browser is working in (P-3, R-0 section 5). It is kept in the browser's own storage, so each PC or
 * browser can sit on a different profile, and every API call names it in the `X-Profile-Id` header. Until a profile has
 * been chosen nothing is sent, which is how a one-profile app keeps working exactly as before.
 */
const STORAGE_KEY = 'tt_profile';

export const PROFILE_HEADER = 'X-Profile-Id';

export function getActiveProfileId(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY) || null;
  } catch {
    return null; // storage can be unavailable in private mode
  }
}

export function setActiveProfileId(id: string | null): void {
  try {
    if (id) localStorage.setItem(STORAGE_KEY, id);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage can be unavailable in private mode */
  }
}

/** Headers to add to a request: the active profile, or nothing. */
export function profileHeaders(): Record<string, string> {
  const id = getActiveProfileId();
  return id ? { [PROFILE_HEADER]: id } : {};
}

/**
 * For links and downloads the browser opens by itself (they cannot set a header): the URL with `?profile=<id>`, or
 * unchanged when no profile has been chosen.
 */
export function withProfileQuery(url: string): string {
  const id = getActiveProfileId();
  if (!id) return url;
  return `${url}${url.includes('?') ? '&' : '?'}profile=${encodeURIComponent(id)}`;
}
