// Choosing an update from the project's GitHub releases. Pure functions,
// shared by the main process and the tests.

export const RELEASES_API = 'https://api.github.com/repos/sparkly-quasar/CampAmp/releases';
export const RELEASES_PAGE = 'https://github.com/sparkly-quasar/CampAmp/releases';

export interface ReleaseAsset {
  name: string;
  size: number;
  url: string;
  /** Hex SHA-256 that GitHub computed for the uploaded file, when it gives one. */
  sha256?: string;
}

export interface UpdateInfo {
  version: string;
  pageUrl: string;
  notes: string;
  /** The .zip for this platform and architecture; absent when there's no build for it (update by hand). */
  asset?: ReleaseAsset;
}

type Version = { nums: [number, number, number]; pre: (string | number)[] };

export function parseVersion(text: unknown): Version | undefined {
  if (typeof text !== 'string') return undefined;
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text.trim());
  if (!m) return undefined;
  const pre = m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [];
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre };
}

/** Semantic-version order: negative when a < b. Unparseable versions sort lowest. */
export function compareVersions(a: string, b: string): number {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return va ? 1 : vb ? -1 : 0;
  for (let i = 0; i < 3; i++) if (va.nums[i] !== vb.nums[i]) return va.nums[i] - vb.nums[i];
  // A pre-release comes before its release: 1.0.0-beta < 1.0.0.
  if (!va.pre.length || !vb.pre.length) return vb.pre.length - va.pre.length;
  for (let i = 0; i < Math.max(va.pre.length, vb.pre.length); i++) {
    const x = va.pre[i];
    const y = vb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    if (typeof x === 'number') return -1;
    if (typeof y === 'number') return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** electron-builder's names: CampAmp-0.1.1-arm64-mac.zip (and -mac.zip for x64). */
function assetFor(assets: ReleaseAsset[], platform: string, arch: string): ReleaseAsset | undefined {
  if (platform !== 'darwin') return undefined;
  return assets.find((a) => (arch === 'arm64' ? /-arm64-mac\.zip$/ : /^(?!.*-arm64-).*-mac\.zip$/).test(a.name));
}

/**
 * The newest published release above the running version, from GitHub's
 * release list (pre-releases included; drafts never). Undefined if none, or if
 * the newest is the version the user chose to skip.
 */
export function pickUpdate(
  releases: unknown,
  current: string,
  options: { platform: string; arch: string; skipped?: string }
): UpdateInfo | undefined {
  if (!Array.isArray(releases)) return undefined;
  let best: UpdateInfo | undefined;
  for (const raw of releases) {
    const r = raw as Record<string, unknown>;
    if (!r || r.draft === true || typeof r.tag_name !== 'string') continue;
    const version = r.tag_name.replace(/^v/, '');
    if (!parseVersion(version) || compareVersions(version, current) <= 0) continue;
    if (best && compareVersions(version, best.version) <= 0) continue;
    const assets: ReleaseAsset[] = (Array.isArray(r.assets) ? r.assets : []).flatMap((a: Record<string, unknown>) => {
      const url = typeof a?.browser_download_url === 'string' ? a.browser_download_url : '';
      if (typeof a?.name !== 'string' || !url.startsWith('https://github.com/sparkly-quasar/CampAmp/releases/download/')) return [];
      const digest = typeof a.digest === 'string' ? /^sha256:([0-9a-f]{64})$/i.exec(a.digest)?.[1]?.toLowerCase() : undefined;
      return [{ name: a.name, size: typeof a.size === 'number' ? a.size : 0, url, sha256: digest }];
    });
    const pageUrl = typeof r.html_url === 'string' && r.html_url.startsWith('https://github.com/') ? r.html_url : RELEASES_PAGE;
    best = {
      version,
      pageUrl,
      notes: typeof r.body === 'string' ? r.body.slice(0, 4000) : '',
      asset: assetFor(assets, options.platform, options.arch)
    };
  }
  if (best && options.skipped && compareVersions(best.version, options.skipped) === 0) return undefined;
  return best;
}
