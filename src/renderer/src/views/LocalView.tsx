import { useMemo } from 'react';
import type { LocalSource } from '../../../shared/local';
import { Icon } from '../components/Icon';
import { timeAgo, useApp } from '../components/common';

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
            them.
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
