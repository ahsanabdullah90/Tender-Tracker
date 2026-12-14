/** Portal launch URL rewriting and EPADS reference-copy helpers for Open on portal. */

interface ToastNotifier {
  info: (title: string, description?: string) => void;
}

const EPADS_PORTAL_URL_RE = /^https:\/\/(portal(?:kp|sindh)\.eprocure\.gov\.pk)\/#\/(?:\?.*)?$/i;

/** True when `url` is an EPADS portal URL (`portalkp` / `portalsindh`) that ignores deep-link params. */
export function isEpadsPortalUrl(url: string | null | undefined): boolean {
  return typeof url === 'string' && EPADS_PORTAL_URL_RE.test(url.trim());
}

/** Rewrites EPADS `#/?tender=...` URLs to `#/tenders/Epadtenders` so the browser lands on the search page. */
export function resolvePortalLaunchUrl(directUrl: string | null | undefined): string {
  const raw = (directUrl || '').trim();
  if (!raw) return '';
  const match = raw.match(EPADS_PORTAL_URL_RE);
  if (!match) return raw;
  return `https://${match[1]}/#/tenders/Epadtenders`;
}

/** Copies `text` to clipboard best-effort (never throws in headless/restricted browsers). */
export function copyTextBestEffort(text: string | null | undefined): boolean {
  const clean = (text || '').trim();
  if (!clean) return false;
  try {
    void navigator.clipboard?.writeText?.(clean)?.catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

/** When opening an EPADS portal, copies `referenceNo` and shows a toast guiding the operator to paste it. */
export function notifyEpadsOpen(
  directUrl: string | null | undefined,
  referenceNo: string | null | undefined,
  toast?: ToastNotifier | null
): void {
  if (!isEpadsPortalUrl(directUrl)) return;
  const ref = (referenceNo || '').trim();
  if (!ref) return;
  copyTextBestEffort(ref);
  toast?.info(`Copied ${ref}`, 'Paste into "Tender No" on EPADS to jump straight to this tender.');
}
