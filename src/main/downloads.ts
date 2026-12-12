// Downloads the music you bought on Bandcamp into one folder, sorted as
// Artist/Album, the way you would by hand: open the purchase's download page,
// pick a format, wait while Bandcamp prepares the file, save it, unzip it.
// One release at a time, with a pause between them. It uses your own signed-in
// Bandcamp session, and only writes new files into the download folder.

import { randomUUID } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { DownloadItem as ElectronDownloadItem, Session } from 'electron';
import yauzl from 'yauzl';
import {
  cleanDownloadLink,
  downloadFileName,
  isDownloadFormat,
  pickDownloadItem,
  pickFormat,
  releaseFolderParts,
  zipEntryName,
  type DownloadFormat,
  type DownloadJob,
  type DownloadPage,
  type DownloadState,
  type DownloadedRelease,
  type FanDownloadLink
} from '../shared/downloads.ts';
import { AUDIO_EXTENSIONS, extensionOf } from '../shared/local.ts';
import { canonicalReleaseUrl, type SanitizeOptions } from '../shared/sanitize.ts';
import type { Release } from '../shared/types.ts';

interface StoreFile {
  version: 1;
  folder?: string;
  format?: DownloadFormat;
  /** Release URL -> its purchase's download link. Kept here, not in library.json, so backups don't carry them. */
  links: Record<string, string>;
  done: Record<string, DownloadedRelease>;
}

export interface DownloaderOptions {
  file: string;
  defaultFolder: string;
  session: () => Session;
  /** Open a download page out of sight and read it. */
  readPage: (link: string) => Promise<DownloadPage | undefined>;
  release: (url: string) => Release | undefined;
  onChange: (state: DownloadState) => void;
  /** New files are in the download folder: index them. */
  onDownloaded: (root: string) => Promise<void>;
  /** Release URL -> files CampAmp downloaded for it. */
  onPinned: (pinned: Map<string, string[]>) => void;
  sanitizeOptions: SanitizeOptions;
}

/** Between releases: about the pace of someone clicking through their downloads. Longer after Bandcamp says "slow down". */
const PAUSE_MS = 2500;
const MAX_PAUSE_MS = 2 * 60 * 1000;
/** A saved file smaller than this is an error page or a cut-off download, not music (Batchcamp uses the same floor). */
const MIN_FILE_BYTES = 64 * 1024;
/** How long Bandcamp may take to encode a format before CampAmp gives up on that release for now. */
const ENCODING_DEADLINE_MS = 3 * 60 * 1000;
const MAX_UNZIPPED_BYTES = 64 * 1024 ** 3;
const STOPPED = 'Stopped';
const ACTIVE = new Set(['waiting', 'opening', 'preparing', 'downloading', 'unpacking']);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const EXTENSIONS: Record<DownloadFormat, string> = {
  flac: '.flac',
  wav: '.wav',
  'aiff-lossless': '.aiff',
  alac: '.m4a',
  'mp3-320': '.mp3',
  'mp3-v0': '.mp3',
  'aac-hi': '.m4a',
  vorbis: '.ogg'
};

export class Downloader {
  private data: StoreFile = { version: 1, links: {}, done: {} };
  private jobs: DownloadJob[] = [];
  private running = false;
  private stopping = false;
  private cancelCurrent: (() => void) | undefined;
  private expecting: { href: string; start: (item: ElectronDownloadItem) => void } | undefined;
  /** Downloads asked for and then given up on (stopped, timed out): dropped if they still turn up. */
  private abandoned = new Set<string>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private lastProgress = 0;
  private pause = PAUSE_MS;

  constructor(private readonly options: DownloaderOptions) {}

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await fs.readFile(this.options.file, 'utf8')) as Partial<StoreFile>;
      if (typeof raw.folder === 'string' && path.isAbsolute(raw.folder)) this.data.folder = raw.folder;
      if (isDownloadFormat(raw.format)) this.data.format = raw.format;
      for (const [url, link] of Object.entries(raw.links ?? {})) {
        const clean = cleanDownloadLink(link, this.options.sanitizeOptions);
        if (clean && canonicalReleaseUrl(url, undefined, this.options.sanitizeOptions) === url) this.data.links[url] = clean;
      }
      for (const [url, done] of Object.entries(raw.done ?? {})) {
        if (!done || typeof done.folder !== 'string' || !Array.isArray(done.files)) continue;
        this.data.done[url] = {
          folder: done.folder,
          files: done.files.filter((f): f is string => typeof f === 'string').slice(0, 1000),
          format: isDownloadFormat(done.format) ? done.format : 'flac',
          at: typeof done.at === 'number' ? done.at : 0
        };
      }
    } catch {
      /* nothing saved yet */
    }
    this.pinnedChanged();
  }

  /** Catch the downloads this asks the Bandcamp session for; leave every other download alone. */
  attach(): void {
    this.options.session().on('will-download', (event, item) => {
      const chain = item.getURLChain().map((u) => {
        try {
          return new URL(u).href;
        } catch {
          return u;
        }
      });
      const late = chain.find((u) => this.abandoned.has(u));
      if (late) {
        this.abandoned.delete(late);
        event.preventDefault();
        return;
      }
      const expected = this.expecting;
      if (!expected || !chain.includes(expected.href)) return;
      this.expecting = undefined;
      expected.start(item);
    });
  }

  get folder(): string {
    return this.data.folder ?? this.options.defaultFolder;
  }

  get format(): DownloadFormat {
    return this.data.format ?? 'flac';
  }

  state(): DownloadState {
    const done: DownloadState['done'] = {};
    for (const [url, d] of Object.entries(this.data.done)) done[url] = { format: d.format, at: d.at, folder: d.folder };
    return {
      folder: this.folder,
      format: this.format,
      jobs: this.jobs.map((j) => ({ ...j })),
      running: this.running,
      linked: Object.keys(this.data.links),
      done
    };
  }

  hasLink(url: string): boolean {
    return !!this.data.links[url];
  }

  /** Download links read from your collection page. */
  setLinks(links: FanDownloadLink[]): void {
    let changed = false;
    for (const { url: rawUrl, link: rawLink } of links.slice(0, 20000)) {
      const url = canonicalReleaseUrl(rawUrl, undefined, this.options.sanitizeOptions);
      const link = cleanDownloadLink(rawLink, this.options.sanitizeOptions);
      if (!url || !link || this.data.links[url] === link) continue;
      this.data.links[url] = link;
      changed = true;
    }
    if (changed) this.changed();
  }

  /** When you unlink your fan page: its download links go too. */
  forgetLinks(): void {
    this.data.links = {};
    this.changed();
  }

  setFolder(folder: string): void {
    this.data.folder = path.resolve(folder);
    this.changed();
  }

  setFormat(format: DownloadFormat): void {
    this.data.format = format;
    this.changed();
  }

  /** Queue releases (from your collection, with a download link); returns how many were queued. Downloading runs on its own. */
  enqueue(urls: string[]): number {
    let queued = 0;
    for (const url of urls) {
      const release = this.options.release(url);
      if (!release || !this.data.links[url]) continue;
      if (this.jobs.some((j) => j.url === url && ACTIVE.has(j.status))) continue;
      this.jobs = this.jobs.filter((j) => j.url !== url);
      this.jobs.push({ url, title: release.title, artist: release.artist, status: 'waiting' });
      queued++;
    }
    this.changed(false);
    if (queued) void this.run();
    return queued;
  }

  /** Stop after the current step; what's still waiting is dropped. */
  stop(): void {
    if (!this.running) return;
    this.stopping = true;
    this.jobs = this.jobs.filter((j) => j.status !== 'waiting');
    this.cancelCurrent?.();
    this.changed(false);
  }

  /** Clear finished and failed rows from the list. */
  clearFinished(): void {
    this.jobs = this.jobs.filter((j) => ACTIVE.has(j.status));
    this.changed(false);
  }

  /** Retry the ones that failed. */
  retryFailed(): number {
    const failed = this.jobs.filter((j) => j.status === 'failed').map((j) => j.url);
    return this.enqueue(failed);
  }

  async flush(): Promise<void> {
    this.stop();
    await this.save();
  }

  // ---------- one release at a time ----------

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.changed(false);
    try {
      for (;;) {
        const job = this.jobs.find((j) => j.status === 'waiting');
        if (!job || this.stopping) break;
        try {
          await this.download(job);
        } catch (error) {
          job.status = 'failed';
          job.error = message(error);
          job.received = job.total = undefined;
        }
        this.changed(false);
        if (!this.stopping && this.jobs.some((j) => j.status === 'waiting')) await sleep(this.pause);
      }
    } finally {
      this.running = false;
      this.stopping = false;
      this.cancelCurrent = undefined;
      this.changed(false);
    }
  }

  private step(job: DownloadJob, next: Partial<DownloadJob>): void {
    if (this.stopping) throw new Error(STOPPED);
    Object.assign(job, next);
    this.changed(false);
  }

  private async download(job: DownloadJob): Promise<void> {
    const release = this.options.release(job.url);
    const link = this.data.links[job.url];
    if (!release) throw new Error('CampAmp no longer has this release.');
    if (!link) throw new Error('No download link yet. Sync your collection while signed in to Bandcamp, then try again.');

    this.step(job, { status: 'opening', error: undefined });
    let page = await this.options.readPage(link);
    if (!page) {
      // Often Bandcamp asking for a slower pace: wait, then try the page once more.
      this.slowDown();
      await sleep(20_000);
      this.step(job, {});
      page = await this.options.readPage(link);
    }
    if (!page) {
      throw new Error("Bandcamp's download page didn't open. Sign in to Bandcamp in Dig (and pass any check it shows), then retry.");
    }
    const item = pickDownloadItem(page, release);
    const format = item && pickFormat(item, this.format);
    if (!item || !format) {
      throw new Error(
        page.unverified
          ? 'Bandcamp holds downloads back until your email address is verified. Verify it (Bandcamp sent you an email), then retry.'
          : 'Bandcamp offers no download for this yet (a pre-order, say).'
      );
    }

    const fileUrl = item.formats[format]!;
    const size = item.sizes[format];
    const root = this.folder;
    const incoming = path.join(root, '.campamp-incoming');
    await fs.mkdir(incoming, { recursive: true });
    const tmp = path.join(incoming, `${randomUUID()}.part`);
    try {
      let got: { mime: string; filename: string } | undefined;
      for (let attempt = 1; !got; attempt++) {
        this.step(job, { status: 'preparing', format, received: undefined, total: undefined });
        await this.whenEncoded(fileUrl);
        this.step(job, { status: 'downloading', received: 0, total: size ? Math.round(size * 1024 * 1024) : undefined });
        const saved = await this.fetchFile(fileUrl, tmp, job);
        const bytes = (await fs.stat(tmp).catch(() => undefined))?.size ?? 0;
        if (!/^text\/html/i.test(saved.mime) && bytes >= MIN_FILE_BYTES) got = saved;
        else if (attempt >= 2) throw new Error('Bandcamp sent a web page or an empty file instead of the music. Retry it in a few minutes.');
        else {
          this.slowDown();
          await sleep(10_000);
        }
      }
      this.pause = Math.max(PAUSE_MS, this.pause / 2);

      this.step(job, { status: 'unpacking', received: undefined, total: undefined });
      const parts = releaseFolderParts(release);
      const folder = path.join(root, ...parts);
      await fs.mkdir(folder, { recursive: true });
      let written: string[];
      try {
        written = (await isZip(tmp))
          ? await unzipInto(tmp, folder)
          : [await moveInto(tmp, folder, downloadFileName(got.filename, release, EXTENSIONS[format]))];
      } catch (error) {
        // Don't leave empty Artist/Album folders behind (rmdir only removes empty ones).
        await fs.rmdir(folder).catch(() => undefined);
        await fs.rmdir(path.join(root, parts[0])).catch(() => undefined);
        throw error;
      }
      const audio = written.filter((f) => AUDIO_EXTENSIONS.has(extensionOf(f)));
      if (!audio.length) throw new Error('The download had no music files in it.');

      this.data.done[job.url] = { folder, files: audio, format, at: Date.now() };
      this.pinnedChanged();
      this.changed();
      Object.assign(job, { status: 'done', folder });
      this.changed(false);
      await this.options.onDownloaded(root).catch(() => undefined);
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      // Only goes if empty.
      await fs.rmdir(incoming).catch(() => undefined);
    }
  }

  /** Bandcamp asked for a slower pace: wait longer between releases from now on. */
  private slowDown(): void {
    this.pause = Math.min(MAX_PAUSE_MS, this.pause * 4);
  }

  /**
   * Bandcamp encodes a format the first time someone asks for it, and its file
   * link answers 503 until it's done. Ask for the first byte, the way Batchcamp
   * does, until it's ready; 429 means slow down.
   */
  private async whenEncoded(fileUrl: string): Promise<void> {
    const started = Date.now();
    let wait = 1000;
    for (;;) {
      let status: number;
      try {
        const response = await this.options.session().fetch(fileUrl, { headers: { Range: 'bytes=0-0' }, credentials: 'include' });
        status = response.status;
        await response.body?.cancel().catch(() => undefined);
      } catch {
        // No answer to the question: let the download itself try.
        return;
      }
      if (status === 429) {
        this.slowDown();
        wait = Math.max(wait, 30_000);
      } else if (status !== 503) return;
      if (Date.now() - started > ENCODING_DEADLINE_MS) {
        throw new Error(
          status === 429
            ? 'Bandcamp asked CampAmp to slow down. Retry in a while.'
            : 'Bandcamp is still preparing this format. Retry it in a few minutes.'
        );
      }
      await sleep(wait);
      if (this.stopping) throw new Error(STOPPED);
      wait = Math.min(wait * 2, 8000);
    }
  }

  /** Save one file through the Bandcamp session, as a browser download would. */
  private fetchFile(url: string, savePath: string, job: DownloadJob): Promise<{ mime: string; filename: string }> {
    return new Promise((resolve, reject) => {
      const href = new URL(url).href;
      const giveUp = (why: string) => {
        clearTimeout(timer);
        this.expecting = undefined;
        this.cancelCurrent = undefined;
        this.abandoned.add(href);
        reject(new Error(why));
      };
      const timer = setTimeout(() => giveUp("The download didn't start. Try again in a minute."), 90_000);
      this.cancelCurrent = () => giveUp(STOPPED);
      this.expecting = {
        href,
        start: (item) => {
          clearTimeout(timer);
          item.setSavePath(savePath);
          this.cancelCurrent = () => item.cancel();
          item.on('updated', () => {
            job.received = item.getReceivedBytes();
            const total = item.getTotalBytes();
            if (total > 0) job.total = total;
            if (Date.now() - this.lastProgress > 400) {
              this.lastProgress = Date.now();
              this.changed(false);
            }
          });
          item.once('done', (_event, state) => {
            this.cancelCurrent = undefined;
            if (state === 'completed') resolve({ mime: item.getMimeType(), filename: item.getFilename() });
            else reject(new Error(state === 'cancelled' ? STOPPED : 'The download was interrupted. Retry it.'));
          });
        }
      };
      try {
        this.options.session().downloadURL(href);
      } catch (error) {
        clearTimeout(timer);
        this.expecting = undefined;
        reject(error);
      }
    });
  }

  // ---------- saving ----------

  private pinnedChanged(): void {
    this.options.onPinned(new Map(Object.entries(this.data.done).map(([url, d]) => [url, d.files])));
  }

  private changed(persist = true): void {
    this.options.onChange(this.state());
    if (!persist) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save(), 1000);
  }

  private async save(): Promise<void> {
    clearTimeout(this.saveTimer);
    const tmp = `${this.options.file}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(this.data), { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, this.options.file);
    } catch (error) {
      console.error('Could not save downloads.json', error);
    }
  }
}

// ---------- files ----------

async function isZip(file: string): Promise<boolean> {
  const handle = await fs.open(file, 'r');
  try {
    const head = Buffer.alloc(4);
    await handle.read(head, 0, 4, 0);
    return head.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  } finally {
    await handle.close();
  }
}

/**
 * Where to write a file: its own name, or "name (2)" if a different file is
 * there already. Resolves to undefined when the same file (same size) is there:
 * nothing to write.
 */
async function targetFor(folder: string, name: string, size: number): Promise<string | undefined> {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 1; n < 100; n++) {
    const candidate = path.join(folder, n === 1 ? name : `${stem} (${n})${ext}`);
    const stat = await fs.stat(candidate).catch(() => undefined);
    if (!stat) return candidate;
    if (stat.isFile() && stat.size === size) return undefined;
  }
  throw new Error(`Too many files named "${name}" in ${folder}.`);
}

async function moveInto(file: string, folder: string, name: string): Promise<string> {
  const { size } = await fs.stat(file);
  const target = await targetFor(folder, name, size);
  if (!target) return path.join(folder, name);
  await fs.rename(file, target);
  return target;
}

/** Unzip flat into the folder: every file by its own name only, so nothing lands outside it. */
function unzipInto(zipPath: string, folder: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true, validateEntrySizes: true }, (error, zip) => {
      if (error || !zip) return reject(new Error(`The download isn't a readable zip (${message(error)}).`));
      const written: string[] = [];
      let total = 0;
      let failed = false;
      const fail = (e: unknown) => {
        if (failed) return;
        failed = true;
        zip.close();
        const why = message(e);
        // yauzl refuses entries named to escape the folder (../, absolute paths): so does CampAmp, for the whole zip.
        reject(
          /invalid relative path|absolute path|invalid characters/i.test(why)
            ? new Error(`The download holds a file named to land outside its folder (${why.replace(/^.*?:\s*/, '')}), so CampAmp didn't unpack it.`)
            : e instanceof Error
              ? e
              : new Error(why)
        );
      };
      zip.on('error', fail);
      zip.on('end', () => {
        if (!failed) resolve(written);
      });
      zip.on('entry', (entry: yauzl.Entry) => {
        const name = zipEntryName(entry.fileName);
        total += entry.uncompressedSize;
        if (total > MAX_UNZIPPED_BYTES) return fail(new Error('The download unpacks to more than 64 GB; CampAmp stopped.'));
        if (!name) return zip.readEntry();
        void (async () => {
          const target = await targetFor(folder, name, entry.uncompressedSize);
          if (!target) {
            written.push(path.join(folder, name));
            return;
          }
          const part = path.join(folder, `.${path.basename(target)}.campamp-part`);
          const stream = await new Promise<NodeJS.ReadableStream>((res, rej) =>
            zip.openReadStream(entry, (e, s) => (e || !s ? rej(e ?? new Error('Unreadable entry')) : res(s)))
          );
          try {
            await pipeline(stream, createWriteStream(part));
            await fs.rename(part, target);
          } catch (e) {
            await fs.rm(part, { force: true }).catch(() => undefined);
            throw e;
          }
          written.push(target);
        })().then(() => zip.readEntry(), fail);
      });
      zip.readEntry();
    });
  });
}
