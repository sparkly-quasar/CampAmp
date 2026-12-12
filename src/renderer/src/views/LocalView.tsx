import { useMemo } from 'react';
import type { LocalSource } from '../../../shared/local';
import { DOWNLOAD_FORMATS, formatLabel, isDownloadFormat, type DownloadJob } from '../../../shared/downloads';
import { Icon } from '../components/Icon';
import { timeAgo, useApp } from '../components/common';

const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(bytes < 100 * 1024 * 1024 ? 1 : 0);

function jobStatus(job: DownloadJob): string {
  switch (job.status) {
    case 'waiting':
      return 'Waiting';
    case 'opening':
      return 'Opening the download page';
    case 'preparing':
      return `Bandcamp is preparing the ${job.format ? formatLabel(job.format) : ''} file`;
    case 'downloading':
      return job.total ? `${mb(job.received ?? 0)} of ${mb(job.total)} MB` : `${mb(job.received ?? 0)} MB`;
    case 'unpacking':
      return 'Unpacking';
    case 'done':
      return `Done${job.format ? `, ${formatLabel(job.format)}` : ''}`;
    case 'failed':
      return job.error ?? 'Failed';
  }
}

/** Downloading your purchases from Bandcamp into one folder, sorted by artist and album. */
function Downloads() {
  const { library, local, downloads, toast } = useApp();
  const api = window.campamp;
  const linked = useMemo(() => new Set(downloads.linked), [downloads.linked]);
  const missing = useMemo(() => Object.keys(library.collection).filter((url) => !local.downloaded[url]), [library.collection, local.downloaded]);
  const ready = missing.filter((url) => linked.has(url));
  const unlinked = missing.length - ready.length;
  const format = DOWNLOAD_FORMATS.find((f) => f.id === downloads.format);
  const active = downloads.jobs.filter((j) => j.status !== 'done' && j.status !== 'failed');
  const finished = downloads.jobs.length - active.length;
  const failed = downloads.jobs.filter((j) => j.status === 'failed').length;

  return (
    <section className="dl-panel">
      <div className="dl-settings">
        <div className="dl-folder">
          <Icon name="download" size={22} />
          <div className="grow">
            <strong>Download folder</strong>
            <small title={downloads.folder}>{downloads.folder} · a folder per artist, then per album</small>
          </div>
          <button className="button" onClick={() => void api.downloads.openFolder()}>
            Open
          </button>
          <button className="button" disabled={downloads.running} onClick={() => void api.downloads.chooseFolder()}>
            Change…
          </button>
        </div>
        <label className="dl-format">
          <span>Format</span>
          <select
            value={downloads.format}
            disabled={downloads.running}
            onChange={(e) => isDownloadFormat(e.target.value) && void api.downloads.setFormat(e.target.value)}
          >
            {DOWNLOAD_FORMATS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
          {format && <small>{format.note}</small>}
        </label>
      </div>

      <div className="dl-actions">
        {downloads.running ? (
          <button className="button" onClick={() => void api.downloads.stop()}>
            Stop downloading
          </button>
        ) : (
          <button
            className="button primary"
            disabled={!ready.length}
            onClick={async () => {
              const result = await api.downloads.queue(ready);
              if (!result.queued && !result.noLink) toast('Nothing to download');
            }}
          >
            <Icon name="download" size={16} />
            {ready.length ? `Download ${ready.length} owned, not on disk` : 'Everything with a download link is on disk'}
          </button>
        )}
        {failed > 0 && !downloads.running && (
          <button className="button" onClick={() => void api.downloads.retryFailed()}>
            Retry {failed} failed
          </button>
        )}
        {finished > 0 && (
          <button className="link subtle small" onClick={() => void api.downloads.clearFinished()}>
            Clear finished
          </button>
        )}
      </div>
      {unlinked > 0 && library.account && (
        <p className="subtle small dl-hint">
          {unlinked} owned {unlinked === 1 ? 'release has' : 'releases have'} no download link yet. Sign in to Bandcamp in Dig, then
          press Sync in Collection: your collection page has a download link for each purchase, and Sync keeps them.
        </p>
      )}

      {downloads.jobs.length > 0 && (
        <div className="dl-jobs">
          {downloads.jobs.map((job) => (
            <div key={job.url} className={`dl-job ${job.status}`}>
              <div className="grow">
                <strong>{job.title}</strong>
                <small>
                  {job.artist} · <span className={job.status === 'failed' ? 'error' : ''}>{jobStatus(job)}</span>
                </small>
                {job.status === 'downloading' && (
                  <div className="dl-bar">
                    <i style={{ width: job.total ? `${Math.min(100, ((job.received ?? 0) / job.total) * 100)}%` : '30%' }} />
                  </div>
                )}
              </div>
              {job.status === 'done' && job.folder && (
                <button className="icon-button" title="Show the files" onClick={() => void api.downloads.openFolder(job.folder)}>
                  <Icon name="external" size={16} />
                </button>
              )}
              {!['done', 'failed', 'waiting'].includes(job.status) && <i className="spinner" />}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function sourceName(source: LocalSource): string {
  if (source.kind === 'apple-music') return 'Apple Music library';
  return source.path?.split(/[\\/]/).filter(Boolean).pop() ?? 'Folder';
}

/** Folders CampAmp watches and the Apple Music library, and what they hold of your Bandcamp music. */
export function LocalView() {
  const { library, local, go } = useApp();
  const api = window.campamp;
  const isMac = api.platform === 'darwin';
  const hasAppleMusic = local.sources.some((s) => s.kind === 'apple-music');

  const stats = useMemo(() => {
    const owned = Object.keys(library.collection);
    const ownedOnDisk = owned.filter((url) => local.downloaded[url]).length;
    const wishlistOnDisk = Object.keys(library.wishlist).filter((url) => local.downloaded[url]).length;
    return { owned: owned.length, ownedOnDisk, missing: owned.length - ownedOnDisk, wishlistOnDisk };
  }, [library, local]);

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Local files</p>
          <h1>Music on this computer</h1>
          <p className="subtle">
            {local.files} audio files · {Object.keys(local.downloaded).length} Bandcamp releases matched
            {local.scanning ? ' · scanning…' : ''}
          </p>
        </div>
        <div className="header-actions">
          {isMac && !hasAppleMusic && (
            <button className="button" onClick={() => void api.local.addAppleMusic()}>
              <Icon name="library" size={16} /> Connect Apple Music
            </button>
          )}
          <button className="button primary" onClick={() => void api.local.addFolder()}>
            <Icon name="plus" size={16} /> Watch a folder
          </button>
        </div>
      </header>

      {local.sources.length > 0 && (
        <div className="local-stats">
          <div>
            <b>{stats.ownedOnDisk}</b>
            of your {stats.owned} owned releases are on disk
          </div>
          <button
            disabled={!stats.missing}
            onClick={() => go({ name: 'collection', query: '-is:downloaded' })}
            title="Show the releases in your collection with no files on this computer"
          >
            <b>{stats.missing}</b>
            owned, not on disk yet →
          </button>
          {stats.wishlistOnDisk > 0 && (
            <div>
              <b>{stats.wishlistOnDisk}</b>
              on your wishlist, but already on disk
            </div>
          )}
        </div>
      )}

      {Object.keys(library.collection).length > 0 && (
        <>
          <h2 className="section-title">Download from Bandcamp</h2>
          <Downloads />
        </>
      )}

      <h2 className="section-title">Sources</h2>
      {local.sources.length === 0 ? (
        <div className="link-account">
          <Icon name="download" size={36} />
          <h2>Find the Bandcamp music you already have</h2>
          <p>
            Pick the folders your downloads live in{isMac ? ', or connect your Apple Music library' : ''}. CampAmp reads
            the files' tags (never changing them), matches them to your Bandcamp releases, and keeps watching for new
            ones. Matched releases get an <em>On disk</em> badge, <code>is:downloaded</code> works in every search, and
            they play from the file in full quality instead of Bandcamp's preview.
          </p>
          <p className="subtle small">
            Online-only cloud files (Dropbox, iCloud) are matched by their names, so nothing is downloaded just to read
            them. Music you download from Bandcamp through CampAmp is watched on its own.
          </p>
        </div>
      ) : (
        <div className="local-sources">
          {local.sources.map((source) => (
            <div key={source.id} className="local-source">
              <Icon name={source.kind === 'apple-music' ? 'library' : 'download'} size={22} />
              <div className="grow">
                <strong title={source.path}>{sourceName(source)}</strong>
                <small>
                  {local.scanning === source.id
                    ? 'Scanning…'
                    : `${source.files ?? 0} files · ${source.kind === 'folder' ? 'watching, ' : ''}scanned ${timeAgo(source.scannedAt)}`}
                  {source.path && <> · {source.path}</>}
                </small>
                {source.error && <small className="error"> · {source.error}</small>}
              </div>
              <button className="icon-button" title="Scan again" disabled={!!local.scanning} onClick={() => void api.local.rescan(source.id)}>
                <Icon name="reload" size={16} />
              </button>
              <button className="icon-button" title={source.kind === 'apple-music' ? 'Disconnect' : 'Stop watching'} onClick={() => void api.local.remove(source.id)}>
                <Icon name="trash" size={16} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
