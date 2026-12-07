// Updates from the project's GitHub releases. On launch (and from the menu)
// CampAmp asks GitHub for the newest release; on a Mac it can download the
// release's .zip, check it against the SHA-256 GitHub published for it, check
// the app inside is a validly signed CampAmp of that version, swap it in for
// the running app and relaunch. Elsewhere, or when the app can't be replaced
// (running from the disk image, or a read-only location), it opens the
// release page instead.
//
// Electron's built-in updater isn't used: on macOS it only installs apps signed
// with an Apple Developer ID, and CampAmp's builds aren't yet.

import { app, dialog, net, shell, type BrowserWindow } from 'electron';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RELEASES_API, RELEASES_PAGE, pickUpdate, type UpdateInfo } from '../shared/update.ts';

export interface UpdaterOptions {
  window: () => BrowserWindow | undefined;
  notice: (message: string) => void;
  skipped: () => string | undefined;
  skip: (version: string) => void;
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 5 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message));
      else resolve(stdout.trim());
    });
  });
}

const plistValue = (appPath: string, key: string) =>
  run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', path.join(appPath, 'Contents', 'Info.plist')]);

/** Release notes as plain text for a dialog. */
function plainNotes(markdown: string): string {
  const text = markdown
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > 700 ? `${text.slice(0, 700).replace(/\s+\S*$/, '')}…` : text;
}

export class Updater {
  private busy = false;

  constructor(private readonly options: UpdaterOptions) {}

  /** Ask GitHub for a newer release. Quiet unless there is one, or the user asked. */
  async check(manual: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const response = await net.fetch(RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': `CampAmp/${app.getVersion()}` },
        signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
      const update = pickUpdate(await response.json(), app.getVersion(), {
        platform: process.platform,
        arch: process.arch,
        skipped: manual ? undefined : this.options.skipped()
      });
      if (!update) {
        if (manual) await this.message('info', `You're up to date`, `CampAmp ${app.getVersion()} is the newest version.`);
        return;
      }
      await this.offer(update);
    } catch (error) {
      if (manual) await this.message('warning', `Couldn't check for updates`, error instanceof Error ? error.message : String(error));
      else console.warn('Update check failed', error);
    } finally {
      this.busy = false;
    }
  }

  private async offer(update: UpdateInfo): Promise<void> {
    const window = this.options.window();
    if (!window) return;
    const canInstall = process.platform === 'darwin' && app.isPackaged && !!update.asset?.sha256;
    const buttons = canInstall ? ['Install and Restart', 'Later', 'Skip This Version', 'Release Notes'] : ['Open Release Page', 'Later', 'Skip This Version'];
    const { response } = await dialog.showMessageBox(window, {
      type: 'info',
      buttons,
      defaultId: 0,
      cancelId: 1,
      message: `CampAmp ${update.version} is available`,
      detail: `You have ${app.getVersion()}.${update.notes ? `\n\n${plainNotes(update.notes)}` : ''}`
    });
    const choice = buttons[response];
    if (choice === 'Skip This Version') this.options.skip(update.version);
    else if (choice === 'Release Notes' || choice === 'Open Release Page') void shell.openExternal(update.pageUrl || RELEASES_PAGE);
    else if (choice === 'Install and Restart') await this.install(update);
  }

  /** Download, verify and swap in the new app, then relaunch. Falls back to the release page. */
  private async install(update: UpdateInfo): Promise<void> {
    const asset = update.asset!;
    const appPath = path.resolve(path.dirname(process.execPath), '..', '..');
    const fallback = async (why: string) => {
      const { response } = await dialog.showMessageBox(this.options.window()!, {
        type: 'warning',
        buttons: ['Open Release Page', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        message: `CampAmp couldn't update itself`,
        detail: `${why}\n\nYou can download ${update.version} from the release page and install it by hand.`
      });
      if (response === 0) void shell.openExternal(update.pageUrl || RELEASES_PAGE);
    };

    if (!appPath.endsWith('.app')) return fallback('CampAmp is not running from an app bundle.');
    if (appPath.startsWith('/Volumes/') || appPath.includes('/AppTranslocation/')) {
      return fallback('CampAmp is running from the disk image or from where it was downloaded. Drag it into Applications, open it from there, and try again.');
    }
    try {
      await fs.access(appPath, fs.constants.W_OK);
      await fs.access(path.dirname(appPath), fs.constants.W_OK);
    } catch {
      return fallback(`CampAmp doesn't have permission to replace itself in ${path.dirname(appPath)}.`);
    }

    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'campamp-update-'));
    try {
      this.options.notice(`Downloading CampAmp ${update.version}…`);
      const zip = path.join(work, asset.name);
      const response = await net.fetch(asset.url, { headers: { 'User-Agent': `CampAmp/${app.getVersion()}` } });
      if (!response.ok || !response.body) throw new Error(`The download failed (${response.status}).`);
      const hash = createHash('sha256');
      const out = createWriteStream(zip);
      let bytes = 0;
      const limit = Math.max(asset.size * 1.05, 50 * 1024 * 1024);
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) throw new Error('The download is larger than the release says it is.');
        hash.update(value);
        if (!out.write(value)) await new Promise((r) => out.once('drain', r));
      }
      await new Promise<void>((resolve, reject) => out.end((error?: Error | null) => (error ? reject(error) : resolve())));
      if (hash.digest('hex') !== asset.sha256) throw new Error("The download doesn't match the checksum GitHub published for it.");

      this.options.notice(`Installing CampAmp ${update.version}…`);
      const unpacked = path.join(work, 'unpacked');
      await run('/usr/bin/ditto', ['-x', '-k', zip, unpacked]);
      const bundle = (await fs.readdir(unpacked)).find((name) => name.endsWith('.app'));
      if (!bundle) throw new Error("The download doesn't contain an app.");
      const newApp = path.join(unpacked, bundle);
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', newApp]);
      const [newId, currentId, newVersion] = await Promise.all([
        plistValue(newApp, 'CFBundleIdentifier'),
        plistValue(appPath, 'CFBundleIdentifier'),
        plistValue(newApp, 'CFBundleShortVersionString')
      ]);
      if (newId !== currentId) throw new Error("The download isn't CampAmp.");
      if (newVersion !== update.version) throw new Error(`The download is version ${newVersion}, not ${update.version}.`);

      // Swap: the old app goes aside (and back, if the new one can't be moved in).
      const previous = path.join(work, 'previous.app');
      await run('/bin/mv', [appPath, previous]);
      try {
        await run('/bin/mv', [newApp, appPath]);
      } catch (error) {
        await run('/bin/mv', [previous, appPath]);
        throw error;
      }
      app.relaunch();
      app.quit();
    } catch (error) {
      await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
      await fallback(error instanceof Error ? error.message : String(error));
    }
  }

  private async message(type: 'info' | 'warning', message: string, detail: string): Promise<void> {
    const window = this.options.window();
    if (window) await dialog.showMessageBox(window, { type, message, detail, buttons: ['OK'] });
  }
}
