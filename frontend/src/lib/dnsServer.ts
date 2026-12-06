export type DnsProtocol = 'UDP' | 'TCP' | 'DoT' | 'DoH' | 'DoH2' | 'DoH3' | 'DoQ' | 'DNSCrypt';

export interface ParsedDnsServer {
  source: string;
  protocol: DnsProtocol;
  host: string | null;
  canonical: string;
  error?: string;
}

export interface ParsedDnsServerList {
  entries: Array<ParsedDnsServer & { duplicate: boolean }>;
  targets: string[];
  duplicateCount: number;
  invalidCount: number;
  error?: string;
}

const SCHEME_PROTOCOL: Record<string, DnsProtocol> = {
  udp: 'UDP',
  tcp: 'TCP',
  tls: 'DoT',
  dot: 'DoT',
  https: 'DoH',
  doh3: 'DoH3',
  quic: 'DoQ',
  doq: 'DoQ',
};

const DEFAULT_PORT: Record<DnsProtocol, number> = {
  UDP: 53,
  TCP: 53,
  DoT: 853,
  DoH: 443,
  DoH2: 443,
  DoH3: 443,
  DoQ: 853,
  DNSCrypt: 443,
};

const RETIRED_DEFAULT_LISTS = [
  '1.1.1.1\n8.8.8.8\n9.9.9.9',
  [
    '1.1.1.1',
    'tcp://8.8.8.8:53',
    'https://dns.adguard-dns.com/dns-query',
    'tls://dns.adguard-dns.com',
    'quic://dns.adguard-dns.com',
    'sdns://AQMAAAAAAAAAETk0LjE0MC4xNDo1NDQzINErR_JS3PLCu_iZEIbq95zkSV2LFsigxDIuUso_OQhzIjIuZG5zY3J5cHQuZGVmYXVsdC5uczEuYWRndWFyZC5jb20',
  ].join('\n'),
].map((list) => list.split(/\r?\n/).map((line) => line.trim().toLowerCase()).filter(Boolean).join('\n'));

export function isRetiredDefaultDnsList(input: string): boolean {
  const normalized = input.split(/\r?\n/).map((line) => line.trim().toLowerCase()).filter(Boolean).join('\n');
  return RETIRED_DEFAULT_LISTS.includes(normalized);
}

function hostFromAuthority(authority: string): string | null {
  const value = authority.trim();
  if (!value) return null;
  if (value.startsWith('[')) {
    const close = value.indexOf(']');
    return close > 1 ? value.slice(1, close).toLowerCase() : null;
  }
  const colonCount = (value.match(/:/g) ?? []).length;
  if (colonCount > 1) return value.toLowerCase();
  if (colonCount === 1) {
    const [host, port] = value.split(':');
    if (/^\d+$/.test(port)) return host.toLowerCase() || null;
  }
  return value.replace(/\.$/, '').toLowerCase();
}

function stampHost(value: string): string | null {
  try {
    const encoded = value.slice('sdns://'.length).replace(/-/g, '+').replace(/_/g, '/');
    const padded = encoded + '='.repeat((4 - encoded.length % 4) % 4);
    const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
    // DNSCrypt stamps contain the protocol byte, 8-byte properties, then a
    // one-byte address length followed by the UTF-8 address.
    if (bytes.length < 11 || bytes[0] !== 1) return null;
    const start = 10;
    const end = start + bytes[9];
    if (bytes[9] === 0 || end > bytes.length) return null;
    const address = new TextDecoder('utf-8', { fatal: true }).decode(bytes.slice(start, end));
    return address ? hostFromAuthority(address) : null;
  } catch {
    return null;
  }
}

export function parseDnsServerLine(source: string): ParsedDnsServer {
  const value = source.trim();
  const fallback: ParsedDnsServer = {
    source: value,
    protocol: 'UDP',
    host: null,
    canonical: `udp:${value.toLowerCase()}`,
  };
  if (!value) return { ...fallback, error: 'Enter a DNS server address.' };
  if (/[\s,]/.test(value)) return { ...fallback, error: 'Use one DNS server per line.' };

  if (/^sdns:\/\//i.test(value)) {
    const host = stampHost(value);
    if (!host) {
      return {
        ...fallback,
        protocol: 'DNSCrypt',
        canonical: `dnscrypt:${value.slice('sdns://'.length)}`,
        error: 'Paste a valid DNSCrypt resolver stamp (sdns://).',
      };
    }
    return {
      source: value,
      protocol: 'DNSCrypt',
      host,
      canonical: `dnscrypt:${value.slice('sdns://'.length)}`,
    };
  }

  const separator = value.indexOf('://');
  const explicitScheme = separator > 0;
  const scheme = explicitScheme ? value.slice(0, separator).toLowerCase() : 'udp';
  const protocol = SCHEME_PROTOCOL[scheme];
  if (!protocol) return { ...fallback, error: `Unsupported DNS protocol “${scheme}”.` };

  const urlText = explicitScheme
    ? value
    : `udp://${(value.match(/:/g)?.length ?? 0) > 1 && !value.startsWith('[') ? `[${value}]` : value}`;
  try {
    const url = new URL(urlText);
    const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    if (!host || url.username || url.password || url.hash) {
      return { ...fallback, protocol, error: 'Check the server address and remove credentials or fragments.' };
    }
    const isHttp = protocol === 'DoH' || protocol === 'DoH3';
    if (!isHttp && ((url.pathname !== '/' && url.pathname !== '') || url.search)) {
      return { ...fallback, protocol, error: 'This protocol accepts a host and port only.' };
    }
    const port = Number(url.port || DEFAULT_PORT[protocol]);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      return { ...fallback, protocol, error: 'The port must be between 1 and 65535.' };
    }
    const normalizedHost = host.includes(':') ? `[${host}]` : host;
    const path = isHttp && (url.pathname === '/' || !url.pathname) ? '/dns-query' : url.pathname;
    const query = isHttp ? url.search : '';
    return {
      source: value,
      protocol,
      host,
      canonical: `${protocol.toLowerCase()}:${normalizedHost}:${port}${isHttp ? path + query : ''}`,
    };
  } catch {
    return { ...fallback, protocol, error: 'Check the server address, protocol, and port.' };
  }
}

export function parseDnsServerList(input: string): ParsedDnsServerList {
  const lines = input.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) {
    return { entries: [], targets: [], duplicateCount: 0, invalidCount: 0, error: 'Paste at least one DNS server address.' };
  }

  const seen = new Set<string>();
  const entries = lines.map((line) => {
    const parsed = parseDnsServerLine(line);
    const duplicate = !parsed.error && seen.has(parsed.canonical);
    if (!parsed.error) seen.add(parsed.canonical);
    return { ...parsed, duplicate };
  });
  const invalidCount = entries.filter((entry) => Boolean(entry.error)).length;
  const duplicateCount = entries.filter((entry) => entry.duplicate).length;
  const targets = entries.filter((entry) => !entry.error && !entry.duplicate).map((entry) => entry.source);
  const invalid = entries.find((entry) => entry.error);
  return {
    entries,
    targets,
    duplicateCount,
    invalidCount,
    error: invalid ? `Check “${invalid.source}”: ${invalid.error}` : undefined,
  };
}

export function dnsServerIcmpHost(server: string): string | null {
  return parseDnsServerLine(server).host;
}

export function formatDnsProtocol(protocol: DnsProtocol): string {
  if (protocol === 'DoH') return 'DoH · H2/H3';
  if (protocol === 'DoH2') return 'DoH · H2';
  if (protocol === 'DoH3') return 'DoH · HTTP3';
  return protocol;
}
