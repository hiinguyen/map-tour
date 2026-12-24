const SESSION_STORAGE_KEY = 'map-tour.contribution-session';
const LEGACY_LOCAL_STORAGE_KEY = 'map-tour.contributions';

// In-memory fallback so navigation keeps working in the current tab even when sessionStorage throws.
const memoryTokens = new Map<string, string>();

function readSessionMap(): Record<string, string> {
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.length > 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeSessionMap(entries: Record<string, string>): void {
  try {
    if (Object.keys(entries).length === 0) {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(entries));
    }
  } catch {
    // Storage may be disabled or full; memoryTokens still preserves the active tab session.
  }
}

/**
 * Deletes the legacy `localStorage['map-tour.contributions']` key that previously held
 * resume secrets across sessions. Server records are unaffected.
 */
export function clearLegacyContributionStorage(): void {
  try {
    window.localStorage.removeItem(LEGACY_LOCAL_STORAGE_KEY);
  } catch {
    // Ignore storage access failures in restricted environments.
  }
}

export function setSessionContributionToken(id: string, token: string): void {
  memoryTokens.set(id, token);
  const current = readSessionMap();
  current[id] = token;
  writeSessionMap(current);
}

export function getSessionContributionToken(id: string): string | null {
  const inMemory = memoryTokens.get(id);
  if (inMemory) return inMemory;
  const stored = readSessionMap()[id];
  if (stored) {
    memoryTokens.set(id, stored);
    return stored;
  }
  return null;
}

export function removeSessionContributionToken(id: string): void {
  memoryTokens.delete(id);
  const current = readSessionMap();
  if (id in current) {
    delete current[id];
    writeSessionMap(current);
  }
}
