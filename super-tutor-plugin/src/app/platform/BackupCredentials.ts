const REDACTED = '[REDACTED]';

const SECRET_PATTERNS: readonly RegExp[] = [
  /(sk-[a-zA-Z0-9_-]{12,})/g,
  /(Bearer\s+[a-zA-Z0-9._~-]+)/gi,
  /((?:api[_-]?keys?|(?:access|refresh|auth|bot)[_-]?token|token|secret|password)\s*[:=]\s*["']?)([^\s"',;}{]+)/gi,
  /([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi,
];

export function redactCredentials(text: string): string {
  return text
    .replace(SECRET_PATTERNS[0], 'sk-[REDACTED]')
    .replace(SECRET_PATTERNS[1], 'Bearer [REDACTED]')
    .replace(SECRET_PATTERNS[2], '$1[REDACTED]')
    .replace(SECRET_PATTERNS[3], '$1[REDACTED]@');
}

function isCredentialKey(key: string): boolean {
  const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase();
  return /(?:apikeys?|accesstoken|authtoken|refreshtoken|bottoken|clientsecret|password|privatekey|credentials?)$/.test(normalized)
    || /^(?:token|secret|authorization|cookie|cookies|env|envvars|environment|headers|authheaders|webhookurl)$/.test(normalized)
    || normalized.endsWith('environmentvariables');
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function mask(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(mask);
  const fields = record(value);
  if (fields) {
    return Object.fromEntries(Object.entries(fields).map(([key, item]) => [
      key, isCredentialKey(key) && hasValue(item) ? REDACTED : mask(item),
    ]));
  }
  return typeof value === 'string' ? redactCredentials(value) : value;
}

function hasValue(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  const fields = record(value);
  return !fields || Object.keys(fields).length > 0;
}

function hasRedaction(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasRedaction);
  const fields = record(value);
  if (fields) return Object.values(fields).some(hasRedaction);
  return typeof value === 'string' && value.includes(REDACTED);
}

function containsLiveCredential(value: unknown): boolean {
  return JSON.stringify(mask(value)) !== JSON.stringify(value) && !hasRedaction(value);
}

function decode(value: string | undefined): [valid: boolean, result?: unknown] {
  if (value === undefined) return [false];
  try { return [true, JSON.parse(value) as unknown]; } catch { return [false]; }
}

function rowIdentity(value: unknown): string | undefined {
  const row = record(value);
  const id = row?.id ?? row?.channelId ?? row?.providerId ?? row?.name;
  return typeof id === 'string' && id ? id : undefined;
}

/** Creates a parseable snapshot, retaining a marker for the restore preview. */
export function sanitizeBackupFile(path: string, content: string): string {
  if (path.endsWith('.jsonl')) {
    return content.split('\n').map(line => line ? sanitizeBackupFile('line.json', line) : line).join('\n');
  }
  const [valid, parsed] = decode(content);
  if (!valid) return redactCredentials(content);
  const sanitized = mask(parsed);
  return JSON.stringify(parsed) === JSON.stringify(sanitized) ? content : JSON.stringify(sanitized);
}

/** Resolves redaction markers against current data without persisting placeholder credentials. */
export function resolveBackupFile(
  path: string, content: string, current: string | undefined,
): { readonly content?: string; readonly missing: readonly string[] } {
  const sanitized = sanitizeBackupFile(path, content);
  const missing: string[] = [];
  const [valid, incoming] = decode(sanitized);
  const [currentValid, existing] = decode(current);
  if (!valid) {
    // Older snapshots can contain partially redacted free text or invalid JSON.
    // Keep the current file intact when its secrets cannot be identified precisely.
    if (sanitized.includes(REDACTED) || (current?.includes(REDACTED) === false && sanitizeBackupFile(path, current) !== current)) {
      return { missing: ['(file)'] };
    }
    return { content: sanitized, missing };
  }

  const keepCredential = (latest: unknown, field: string): unknown => {
    if (hasValue(latest) && !hasRedaction(latest)) return latest;
    missing.push(field || '(file)');
    return undefined;
  };
  const restore = (value: unknown, latest: unknown, field: string): unknown => {
    if (typeof value === 'string' && value.includes(REDACTED)) return keepCredential(latest, field);
    if (Array.isArray(value)) {
      const rows: readonly unknown[] = Array.isArray(latest) ? latest : [];
      const incomingIds = new Set(value.map(rowIdentity));
      const unmatchedCredentials = rows.filter(row => !incomingIds.has(rowIdentity(row)) && containsLiveCredential(row));
      const restoredRows = value.map((row, index) => {
        const id = rowIdentity(row);
        const matches = id === undefined ? [] : rows.filter(item => rowIdentity(item) === id);
        return restore(row, matches.length === 1 ? matches[0] : undefined, `${field}[${id ?? index}]`);
      }).filter(row => row !== undefined);
      return [...restoredRows, ...unmatchedCredentials];
    }
    const fields = record(value);
    if (!fields) return containsLiveCredential(latest) ? latest : value;
    const live = record(latest) ?? {};
    const fieldName = (key: string) => field ? `${field}.${key}` : key;
    const entries = Object.entries(fields).map(([key, item]) => [
      key, isCredentialKey(key)
        ? hasValue(item) || hasValue(live[key]) ? keepCredential(live[key], fieldName(key)) : item
        : restore(item, Object.hasOwnProperty.call(live, key) ? live[key] : undefined, fieldName(key)),
    ]);
    for (const [key, item] of Object.entries(live)) {
      if (Object.hasOwnProperty.call(fields, key)) continue;
      const keep = isCredentialKey(key) ? hasValue(item) && !hasRedaction(item) : containsLiveCredential(item);
      if (keep) entries.push([key, item]);
    }
    return Object.fromEntries(entries.filter(entry => entry[1] !== undefined));
  };
  if (!hasRedaction(incoming) && !currentValid) return { content: sanitized, missing };
  if (current !== undefined && !currentValid && hasRedaction(incoming)) return { missing: ['(file)'] };
  const merged = restore(incoming, existing, '');
  return { content: merged === undefined ? undefined : JSON.stringify(merged), missing };
}
