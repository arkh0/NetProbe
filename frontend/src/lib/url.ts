/**
 * Normalize user input into a valid absolute URL suitable for fetch().
 * Accepts: example.com, google.com, https://example.com, http://host:port/path
 */
export function normalizeTarget(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Target cannot be empty');
  }

  // Already absolute
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      return url.href;
    } catch {
      throw new Error(`Invalid URL: ${trimmed}`);
    }
  }

  // Protocol-relative
  if (trimmed.startsWith('//')) {
    try {
      const url = new URL(`https:${trimmed}`);
      return url.href;
    } catch {
      throw new Error(`Invalid URL: ${trimmed}`);
    }
  }

  // Bare hostname or host:port/path
  try {
    const url = new URL(`https://${trimmed}`);
    return url.href;
  } catch {
    throw new Error(`Invalid hostname or URL: ${trimmed}`);
  }
}

export function displayTarget(url: string): string {
  try {
    const u = new URL(url);
    if (u.pathname === '/' && !u.search && !u.hash) {
      return u.host;
    }
    return u.host + u.pathname + u.search;
  } catch {
    return url;
  }
}

export function isValidTarget(input: string): boolean {
  try {
    normalizeTarget(input);
    return true;
  } catch {
    return false;
  }
}
