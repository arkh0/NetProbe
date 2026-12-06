import type { ProbeResult, ProbeStatus } from '@/types';
import { generateId } from '@/lib/utils';

export interface ProbeOptions {
  url: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ProbeOutcome {
  result: ProbeResult;
  response?: Response;
}

function isSameOrigin(url: string): boolean {
  try {
    return new URL(url).origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * Perform a single HTTP latency probe using WebView fetch + performance.now().
 *
 * Cross-origin targets use mode: 'no-cors' so WebView still performs the
 * request and we can measure RTT. Opaque responses are treated as success
 * when the promise resolves (status/body are unreadable by design).
 * Same-origin uses cors so status codes remain available.
 *
 * Timeout is enforced with AbortController; classification checks a local flag
 * because abort() always surfaces as AbortError on the fetch promise.
 */
export async function runProbe(options: ProbeOptions): Promise<ProbeOutcome> {
  const { url, timeoutMs, signal: externalSignal } = options;
  const controller = new AbortController();
  const id = generateId();
  const start = performance.now();
  const wallStart = Date.now();

  let timedOut = false;
  const timeoutId = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort();
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let status: ProbeStatus = 'success';
  let latency: number | null = null;
  let error: string | undefined;
  let httpStatus: number | undefined;
  let redirected = false;
  let size: number | undefined;
  let response: Response | undefined;

  const sameOrigin = isSameOrigin(url);
  // no-cors for cross-origin: measures RTT without requiring CORS headers on the target
  const mode: RequestMode = sameOrigin ? 'cors' : 'no-cors';

  try {
    if (!navigator.onLine) {
      status = 'offline';
      error = 'App is offline';
      latency = null;
    } else {
      response = await fetch(url, {
        method: 'GET',
        cache: 'no-store',
        mode,
        credentials: 'omit',
        redirect: 'follow',
        signal: controller.signal,
        // Only attach non-simple headers on same-origin to avoid preflight issues
        ...(sameOrigin
          ? {
              headers: {
                'Cache-Control': 'no-cache, no-store, must-revalidate',
                Pragma: 'no-cache',
              },
            }
          : {}),
      });

      latency = performance.now() - start;

      // Opaque (no-cors) responses: type === 'opaque', status is 0 — still a successful RTT sample
      if (response.type === 'opaque' || response.type === 'opaqueredirect') {
        status = 'success';
        httpStatus = undefined;
      } else {
        httpStatus = response.status;
        redirected = response.redirected;
        const contentLength = response.headers.get('content-length');
        if (contentLength) {
          size = parseInt(contentLength, 10);
        }
        // HTTP 4xx/5xx still means the host answered — count as success for latency
        status = 'success';
      }

      // Drain body so transfer completes (ignore errors on opaque/cancel)
      try {
        await response.body?.cancel();
      } catch {
        /* ignore */
      }
    }
  } catch (err) {
    latency = performance.now() - start;

    if (timedOut) {
      status = 'timeout';
      error = `Timed out after ${timeoutMs} ms`;
      latency = timeoutMs;
    } else if (
      (err instanceof DOMException && err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      status = 'aborted';
      error = 'Request aborted';
    } else if (!navigator.onLine) {
      status = 'offline';
      error = 'Network went offline';
    } else {
      status = 'error';
      error = err instanceof Error ? err.message : String(err);
      if (/failed to fetch|networkerror|load failed/i.test(error)) {
        error = 'Network error (DNS, TLS, or connectivity)';
      }
    }
  } finally {
    window.clearTimeout(timeoutId);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  const result: ProbeResult = {
    id,
    timestamp: wallStart,
    latency,
    status,
    error,
    httpStatus,
    redirected,
    size,
  };

  return { result, response };
}

/**
 * Estimate DNS / TLS timings when Resource Timing is available for the URL.
 * Cross-origin resources often lack detailed timing without Timing-Allow-Origin.
 */
export function getResourceTiming(url: string): PerformanceResourceTiming | null {
  try {
    const entries = performance.getEntriesByName(url, 'resource') as PerformanceResourceTiming[];
    if (entries.length === 0) return null;
    return entries[entries.length - 1];
  } catch {
    return null;
  }
}

export function extractTimingBreakdown(entry: PerformanceResourceTiming | null): {
  dns?: number;
  tcp?: number;
  tls?: number;
  ttfb?: number;
  download?: number;
  total?: number;
} {
  if (!entry) return {};
  const dns = entry.domainLookupEnd - entry.domainLookupStart;
  const tcp = entry.connectEnd - entry.connectStart;
  const tls =
    entry.secureConnectionStart > 0
      ? entry.connectEnd - entry.secureConnectionStart
      : undefined;
  const ttfb = entry.responseStart - entry.requestStart;
  const download = entry.responseEnd - entry.responseStart;
  const total = entry.responseEnd - entry.startTime;
  return {
    dns: dns > 0 ? dns : undefined,
    tcp: tcp > 0 ? tcp : undefined,
    tls: tls && tls > 0 ? tls : undefined,
    ttfb: ttfb > 0 ? ttfb : undefined,
    download: download > 0 ? download : undefined,
    total: total > 0 ? total : undefined,
  };
}
