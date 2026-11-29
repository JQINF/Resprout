interface VersionParts {
  numbers: [number, number, number];
  prerelease: string[];
}

export interface UpdateCheckDependencies {
  fetchLatestVersion?: () => Promise<string>;
}

function parseVersion(value: string): VersionParts | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim());
  if (!match) return null;
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4]?.split('.') ?? [],
  };
}

function comparePrerelease(left: string[], right: string[]): number {
  if (!left.length && !right.length) return 0;
  if (!left.length) return 1;
  if (!right.length) return -1;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    if (a === b) continue;
    const numericA = /^\d+$/.test(a);
    const numericB = /^\d+$/.test(b);
    if (numericA && numericB) return Number(a) < Number(b) ? -1 : 1;
    if (numericA !== numericB) return numericA ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(latest: string, current: string): boolean {
  const next = parseVersion(latest);
  const now = parseVersion(current);
  if (!next || !now) return false;
  for (let index = 0; index < 3; index += 1) {
    if (next.numbers[index] !== now.numbers[index]) return next.numbers[index]! > now.numbers[index]!;
  }
  return comparePrerelease(next.prerelease, now.prerelease) > 0;
}

async function fetchLatestVersion(): Promise<string> {
  const response = await fetch('https://registry.npmjs.org/resprout/latest', {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) throw new Error(`npm registry returned ${response.status}`);
  const value: unknown = await response.json();
  if (typeof value !== 'object' || value === null || !('version' in value) || typeof value.version !== 'string') {
    throw new Error('npm registry returned an invalid version');
  }
  return value.version;
}

export async function findAvailableUpdate(
  currentVersion: string,
  dependencies: UpdateCheckDependencies = {},
): Promise<string | null> {
  try {
    const latest = await (dependencies.fetchLatestVersion ?? fetchLatestVersion)();
    return isNewerVersion(latest, currentVersion) ? latest : null;
  } catch {
    return null;
  }
}
