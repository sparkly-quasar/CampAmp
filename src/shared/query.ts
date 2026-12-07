// A small search language for filtering releases, used by the library,
// playlists and the dig session.
//
//   dub techno                words must all appear (title, artist, label, tags, location)
//   "night drive"             exact phrase
//   -ambient                  exclude a word
//   tag:techno  -tag:minimal  tag contains these words; | means "or": tag:dub|ambient
//   artist:x  label:x  title:x  loc:berlin
//   year:2021  year:2018-2021  year:>2020  year:<=1999
//   type:album  type:track
//   price:<5  price:0  is:nyp  is:free
//   is:seen  is:saved  is:owned  is:wishlist  -is:owned  is:downloaded

export interface Filterable {
  url: string;
  kind?: string;
  title: string;
  artist?: string;
  tags?: string[];
  releaseDate?: string;
  label?: string;
  location?: string;
  price?: number;
  nameYourPrice?: boolean;
}

export interface MatchContext {
  isSeen(url: string): boolean;
  isSaved(url: string): boolean;
  isOwned?(url: string): boolean;
  isWishlisted?(url: string): boolean;
  /** Has matched music files on this computer. */
  isDownloaded?(url: string): boolean;
}

type Flag = 'seen' | 'saved' | 'nyp' | 'free' | 'owned' | 'wishlist' | 'downloaded';
const FLAGS = new Set<Flag>(['seen', 'saved', 'nyp', 'free', 'owned', 'wishlist', 'downloaded']);

type TextField = 'any' | 'tag' | 'artist' | 'label' | 'title' | 'loc' | 'type';
type NumField = 'year' | 'price';

export type Clause =
  | { kind: 'text'; field: TextField; values: string[]; negate: boolean }
  | { kind: 'num'; field: NumField; min: number; max: number; strictMin: boolean; strictMax: boolean; negate: boolean }
  | { kind: 'is'; flag: Flag; negate: boolean };

const TEXT_FIELDS: Record<string, TextField> = {
  tag: 'tag',
  tags: 'tag',
  artist: 'artist',
  by: 'artist',
  label: 'label',
  title: 'title',
  loc: 'loc',
  location: 'loc',
  type: 'type'
};

/** Split on whitespace, keeping "quoted phrases" (also after a field:) together. */
export function tokenize(query: string): string[] {
  const tokens: string[] = [];
  const re = /(-?[a-z]+:)?"([^"]*)"?|\S+/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(query))) {
    if (match[2] !== undefined) tokens.push(`${match[1] ?? ''}\u0000${match[2]}`);
    else tokens.push(match[0]);
  }
  return tokens;
}

function parseRange(raw: string): { min: number; max: number; strictMin: boolean; strictMax: boolean } | undefined {
  const value = raw.trim();
  let m: RegExpExecArray | null;
  if ((m = /^(>=|<=|>|<)\s*(\d+(?:\.\d+)?)$/.exec(value))) {
    const n = Number(m[2]);
    switch (m[1]) {
      case '>':
        return { min: n, max: Infinity, strictMin: true, strictMax: false };
      case '>=':
        return { min: n, max: Infinity, strictMin: false, strictMax: false };
      case '<':
        return { min: -Infinity, max: n, strictMin: false, strictMax: true };
      default:
        return { min: -Infinity, max: n, strictMin: false, strictMax: false };
    }
  }
  if ((m = /^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/.exec(value))) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return { min: Math.min(a, b), max: Math.max(a, b), strictMin: false, strictMax: false };
  }
  if ((m = /^(\d+(?:\.\d+)?)$/.exec(value))) {
    const n = Number(m[1]);
    return { min: n, max: n, strictMin: false, strictMax: false };
  }
  return undefined;
}

export function parseQuery(query: string): Clause[] {
  const clauses: Clause[] = [];
  for (let token of tokenize(query)) {
    let negate = false;
    if (token.startsWith('-') && token.length > 1) {
      negate = true;
      token = token.slice(1);
    }
    const quoted = token.indexOf('\u0000');
    let field = '';
    let value = token;
    if (quoted >= 0) {
      field = token.slice(0, quoted).replace(/:$/, '').replace(/^-/, '');
      value = token.slice(quoted + 1);
    } else {
      const colon = token.indexOf(':');
      if (colon > 0) {
        field = token.slice(0, colon);
        value = token.slice(colon + 1);
      }
    }
    field = field.toLowerCase();
    value = value.trim();
    if (!value) continue;

    if (field === 'is' || field === 'has') {
      const flag = value.toLowerCase() as Flag;
      if (FLAGS.has(flag)) clauses.push({ kind: 'is', flag, negate });
      continue;
    }
    if (field === 'year' || field === 'price') {
      if (field === 'price' && value.toLowerCase() === 'free') {
        clauses.push({ kind: 'is', flag: 'free', negate });
        continue;
      }
      const range = parseRange(value);
      if (range) clauses.push({ kind: 'num', field, ...range, negate });
      continue;
    }
    const textField = field ? TEXT_FIELDS[field] : 'any';
    if (!textField) {
      // Unknown "field:" prefix: treat the whole token as plain text (e.g. a time like 4:20).
      clauses.push({ kind: 'text', field: 'any', values: [token.replace('\u0000', '').toLowerCase()], negate });
      continue;
    }
    const values = value
      .toLowerCase()
      .split('|')
      .map((v) => v.trim())
      .filter(Boolean);
    if (values.length) clauses.push({ kind: 'text', field: textField, values, negate });
  }
  return clauses;
}

function containsWords(haystack: string, needle: string): boolean {
  if (!haystack.includes(needle)) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'u').test(haystack);
}

function textMatches(item: Filterable, field: TextField, value: string): boolean {
  const lower = (s?: string) => (s ?? '').toLowerCase();
  switch (field) {
    case 'tag':
      return (item.tags ?? []).some((t) => containsWords(t.toLowerCase(), value));
    case 'artist':
      return lower(item.artist).includes(value);
    case 'label':
      return lower(item.label).includes(value);
    case 'title':
      return lower(item.title).includes(value);
    case 'loc':
      return lower(item.location).includes(value);
    case 'type':
      return lower(item.kind) === value || (value === 'single' && lower(item.kind) === 'track');
    default:
      return [item.title, item.artist, item.label, item.location, ...(item.tags ?? [])].some((s) =>
        lower(s).includes(value)
      );
  }
}

function yearOf(item: Filterable): number | undefined {
  const year = item.releaseDate ? Number(item.releaseDate.slice(0, 4)) : NaN;
  return Number.isFinite(year) ? year : undefined;
}

function clauseMatches(item: Filterable, clause: Clause, ctx?: MatchContext): boolean {
  switch (clause.kind) {
    case 'text':
      return clause.values.some((v) => textMatches(item, clause.field, v));
    case 'num': {
      const n = clause.field === 'year' ? yearOf(item) : item.price;
      if (n === undefined) return false;
      const aboveMin = clause.strictMin ? n > clause.min : n >= clause.min;
      const belowMax = clause.strictMax ? n < clause.max : n <= clause.max;
      return aboveMin && belowMax;
    }
    case 'is':
      switch (clause.flag) {
        case 'seen':
          return !!ctx?.isSeen(item.url);
        case 'saved':
          return !!ctx?.isSaved(item.url);
        case 'nyp':
          return !!item.nameYourPrice;
        case 'free':
          return item.price === 0 && !item.nameYourPrice;
        case 'owned':
          return !!ctx?.isOwned?.(item.url);
        case 'wishlist':
          return !!ctx?.isWishlisted?.(item.url);
        case 'downloaded':
          return !!ctx?.isDownloaded?.(item.url);
      }
  }
}

export function matchesQuery(item: Filterable, clauses: Clause[], ctx?: MatchContext): boolean {
  return clauses.every((clause) => clauseMatches(item, clause, ctx) !== clause.negate);
}

export function filterItems<T extends Filterable>(items: T[], query: string, ctx?: MatchContext): T[] {
  const clauses = parseQuery(query);
  if (!clauses.length) return items;
  return items.filter((item) => matchesQuery(item, clauses, ctx));
}

export type SortKey = 'added' | 'newest' | 'oldest' | 'artist' | 'title' | 'price';

export function sortItems<T extends Filterable>(items: T[], key: SortKey, addedAt?: (item: T) => number): T[] {
  const list = [...items];
  const byText = (a?: string, b?: string) => (a ?? '').localeCompare(b ?? '', undefined, { sensitivity: 'base' });
  switch (key) {
    case 'added':
      return addedAt ? list.sort((a, b) => addedAt(b) - addedAt(a)) : list;
    case 'newest':
      return list.sort((a, b) => byText(b.releaseDate ?? '0', a.releaseDate ?? '0'));
    case 'oldest':
      return list.sort((a, b) => byText(a.releaseDate ?? '9', b.releaseDate ?? '9'));
    case 'artist':
      return list.sort((a, b) => byText(a.artist, b.artist) || byText(a.title, b.title));
    case 'title':
      return list.sort((a, b) => byText(a.title, b.title));
    case 'price':
      return list.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
  }
}

/** Most common tags across items, for the clickable tag cloud. */
export function tagCounts(items: Filterable[], limit = 40): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of items) for (const tag of item.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, limit);
}

/** Add or toggle a clause in the query text, e.g. when a tag chip is clicked. */
export function toggleQueryTerm(query: string, term: string): string {
  const tokens = tokenize(query).map((t) => t.replace('\u0000', '"') + (t.includes('\u0000') ? '"' : ''));
  const opposite = term.startsWith('-') ? term.slice(1) : `-${term}`;
  if (tokens.includes(term)) return tokens.filter((t) => t !== term).join(' ');
  return [...tokens.filter((t) => t !== opposite), term].join(' ').trim();
}

export function tagTerm(tag: string, exclude = false): string {
  const value = /\s/.test(tag) ? `"${tag}"` : tag;
  return `${exclude ? '-' : ''}tag:${value}`;
}
