// The audio player: one <audio> element playing Bandcamp's preview streams,
// with a queue, shuffle/repeat and OS media-key support.

import { useSyncExternalStore } from 'react';
import type { PlaylistEntry, QueueItem, Release, TrackInfo } from '../../shared/types';
import type { LocalFile } from '../../shared/local';

export type RepeatMode = 'off' | 'all' | 'one';

export interface PlayerState {
  queue: QueueItem[];
  index: number;
  playing: boolean;
  loading: boolean;
  position: number;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  message?: string;
  /** Playing your own file from this computer, rather than Bandcamp's preview. */
  fromFile?: boolean;
}

function shuffled<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

let keyCounter = 0;
const nextKey = () => `q${++keyCounter}`;

export function trackItems(release: Release, tracks: TrackInfo[] = release.tracks ?? []): QueueItem[] {
  return tracks.map((t) => ({
    key: nextKey(),
    releaseUrl: release.url,
    releaseTitle: release.title,
    artist: t.artist ?? release.artist,
    artUrl: release.artUrl,
    title: t.title,
    trackNum: t.trackNum,
    duration: t.duration,
    trackUrl: t.url
  }));
}

export function releaseItems(release: Release): QueueItem[] {
  if (release.tracks?.length) return trackItems(release);
  return [
    {
      key: nextKey(),
      releaseUrl: release.url,
      releaseTitle: release.title,
      artist: release.artist,
      artUrl: release.artUrl,
      title: release.title,
      expand: true
    }
  ];
}

export function entryItems(entry: PlaylistEntry, releases: Record<string, Release>): QueueItem[] {
  const release = releases[entry.releaseUrl];
  if (!release) return [];
  if (entry.track) {
    return [
      {
        key: nextKey(),
        releaseUrl: release.url,
        releaseTitle: release.title,
        artist: release.artist,
        artUrl: release.artUrl,
        title: entry.track.title,
        trackNum: entry.track.trackNum,
        duration: entry.track.duration,
        trackUrl: entry.track.url
      }
    ];
  }
  return releaseItems(release);
}

function findTrack(release: Release, item: QueueItem): TrackInfo | undefined {
  const tracks = release.tracks ?? [];
  if (item.trackNum !== undefined) {
    const byNum = tracks.find((t) => t.trackNum === item.trackNum && t.title === item.title);
    if (byNum) return byNum;
  }
  const lower = item.title.toLowerCase();
  const title = loose(item.title);
  return (
    tracks.find((t) => t.title.toLowerCase() === lower) ??
    (item.trackUrl ? tracks.find((t) => t.url === item.trackUrl) : undefined) ??
    tracks.find((t) => loose(t.title) === title) ??
    // The artist retitled a track since it was saved: its position still holds.
    (item.trackNum !== undefined ? tracks.find((t) => t.trackNum === item.trackNum) : undefined) ??
    (release.kind === 'track' ? tracks[0] : undefined)
  );
}

const loose = (text: string | undefined) => (text ?? '').toLowerCase().replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');

function findLocal(files: LocalFile[], item: QueueItem): LocalFile | undefined {
  const title = loose(item.title);
  return (
    (item.trackNum !== undefined ? files.find((f) => f.trackNum === item.trackNum && loose(f.title) === title) : undefined) ??
    files.find((f) => loose(f.title) === title) ??
    (files.length === 1 && loose(item.title) === loose(item.releaseTitle) ? files[0] : undefined)
  );
}

class Player {
  private audio = new Audio();
  private listeners = new Set<() => void>();
  private loadToken = 0;
  private retried = false;
  private skips = 0;
  private volumeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Local files that wouldn't play (a codec Chromium lacks): Bandcamp's preview plays instead. */
  private badFiles = new Set<string>();
  private currentFile: string | undefined;
  /** Playing Bandcamp's V0 stream (music you own), rather than the 128 kbps one. */
  private currentHq = false;
  private useLowQuality = false;
  state: PlayerState = {
    queue: [],
    index: -1,
    playing: false,
    loading: false,
    position: 0,
    duration: 0,
    volume: 0.8,
    muted: false,
    shuffle: false,
    repeat: 'off'
  };

  constructor() {
    const a = this.audio;
    a.preload = 'auto';
    a.addEventListener('timeupdate', () => this.set({ position: a.currentTime }));
    a.addEventListener('durationchange', () => this.set({ duration: Number.isFinite(a.duration) ? a.duration : 0 }));
    a.addEventListener('playing', () => {
      this.skips = 0;
      this.set({ playing: true, loading: false, message: undefined });
    });
    a.addEventListener('pause', () => this.set({ playing: false }));
    a.addEventListener('waiting', () => this.set({ loading: true }));
    a.addEventListener('ended', () => void this.next(true));
    a.addEventListener('error', () => void this.onError());

    const ms = navigator.mediaSession;
    if (ms) {
      ms.setActionHandler('play', () => this.toggle(true));
      ms.setActionHandler('pause', () => this.toggle(false));
      ms.setActionHandler('nexttrack', () => void this.next());
      ms.setActionHandler('previoustrack', () => void this.previous());
      ms.setActionHandler('seekto', (d) => d.seekTime !== undefined && this.seek(d.seekTime));
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(patch: Partial<PlayerState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  get current(): QueueItem | undefined {
    return this.state.queue[this.state.index];
  }

  initVolume(volume: number): void {
    this.audio.volume = volume;
    this.set({ volume });
  }

  async playQueue(items: QueueItem[], start = 0): Promise<void> {
    if (!items.length) return;
    let queue = items;
    let index = Math.max(0, Math.min(start, items.length - 1));
    if (this.state.shuffle) {
      const first = items[index];
      const rest = shuffled(items.filter((_, i) => i !== index));
      queue = [first, ...rest];
      index = 0;
    }
    this.set({ queue, index });
    await this.load(index);
  }

  enqueue(items: QueueItem[], playNext = false): void {
    if (!this.state.queue.length) {
      void this.playQueue(items);
      return;
    }
    const queue = [...this.state.queue];
    queue.splice(playNext ? this.state.index + 1 : queue.length, 0, ...items);
    this.set({ queue, message: `${items.length === 1 ? items[0].title : `${items.length} tracks`} added to queue` });
  }

  removeFromQueue(key: string): void {
    const at = this.state.queue.findIndex((q) => q.key === key);
    if (at < 0 || at === this.state.index) return;
    const queue = this.state.queue.filter((q) => q.key !== key);
    this.set({ queue, index: at < this.state.index ? this.state.index - 1 : this.state.index });
  }

  jump(key: string): void {
    const at = this.state.queue.findIndex((q) => q.key === key);
    if (at >= 0) void this.load(at);
  }

  private async load(index: number, force = false): Promise<void> {
    const token = ++this.loadToken;
    if (!force) this.retried = false;
    let item = this.state.queue[index];
    if (!item) return;
    this.audio.pause();
    this.currentHq = false;
    this.set({ index, loading: true, position: 0, duration: item.duration ?? 0, message: undefined });

    // Your own file first, when one is matched and playable.
    const files = (await window.campamp.local.files(item.releaseUrl)).filter((f) => f.playable && !this.badFiles.has(f.src));
    if (token !== this.loadToken) return;
    if (files.length) {
      if (item.expand) {
        const base = item;
        const expanded: QueueItem[] = files.map((f) => ({
          key: nextKey(),
          releaseUrl: base.releaseUrl,
          releaseTitle: base.releaseTitle,
          artist: base.artist,
          artUrl: base.artUrl,
          title: f.title,
          trackNum: f.trackNum,
          duration: f.duration
        }));
        const queue = [...this.state.queue];
        queue.splice(index, 1, ...expanded);
        item = expanded[0];
        this.set({ queue });
      }
      const file = findLocal(files, item);
      if (file) {
        this.audio.src = file.src;
        this.currentFile = file.src;
        this.set({ fromFile: true, duration: file.duration ?? item.duration ?? 0 });
        this.setMediaMetadata(item);
        try {
          await this.audio.play();
        } catch (error) {
          if ((error as DOMException)?.name !== 'AbortError') void this.onError();
        }
        return;
      }
    }
    this.set({ fromFile: false });

    const release = await window.campamp.player.resolve(item.releaseUrl, force);
    if (token !== this.loadToken) return;
    if (!release) {
      this.set({ loading: false, message: `Couldn't open "${item.releaseTitle}" on Bandcamp. Try opening it in Dig.` });
      return;
    }

    if (item.expand) {
      const expanded = trackItems(release);
      if (!expanded.length) {
        this.set({ loading: false, message: `"${release.title}" has no tracks to stream.` });
        return void this.skip();
      }
      const queue = [...this.state.queue];
      queue.splice(index, 1, ...expanded);
      item = expanded[0];
      this.set({ queue });
    }

    const track = findTrack(release, item);
    if (!track) {
      this.set({ loading: false, message: `Couldn't find "${item.title}" on the Bandcamp page for "${release.title}" any more. Skipping.` });
      return void this.skip();
    }
    const src = this.useLowQuality ? track.streamUrl : (track.streamUrlHq ?? track.streamUrl);
    if (!src) {
      const anyStream = release.tracks?.some((t) => t.streamUrl || t.streamUrlHq);
      this.set({
        loading: false,
        message: anyStream
          ? `"${item.title}" isn't streamable on Bandcamp (the artist turned streaming off for it). Skipping.`
          : `Bandcamp's page for "${release.title}" gave CampAmp no streams. Open it in Dig and press play there to check. Skipping.`
      });
      return void this.skip();
    }
    this.currentHq = src === track.streamUrlHq && src !== track.streamUrl;
    this.audio.src = src;
    this.setMediaMetadata(item);
    try {
      await this.audio.play();
    } catch (error) {
      if ((error as DOMException)?.name !== 'AbortError') void this.onError();
    }
  }

  private async onError(): Promise<void> {
    if (!this.current || !this.audio.src) return;
    if (this.state.fromFile) {
      // The file wouldn't decode: play Bandcamp's preview of it instead.
      if (this.currentFile) this.badFiles.add(this.currentFile);
      await this.load(this.state.index);
      return;
    }
    if (this.currentHq && !this.useLowQuality) {
      // Bandcamp's higher-quality stream for owners wouldn't play here: use the standard one.
      this.useLowQuality = true;
      await this.load(this.state.index);
      this.useLowQuality = false;
      return;
    }
    if (!this.retried) {
      // The preview link has probably expired: read the page again.
      this.retried = true;
      await this.load(this.state.index, true);
      return;
    }
    this.set({ loading: false, playing: false, message: `"${this.current.title}" would not play. Skipping.` });
    this.skip();
  }

  private skip(): void {
    this.skips++;
    if (this.skips >= Math.min(this.state.queue.length, 8)) {
      this.skips = 0;
      return;
    }
    void this.next(true);
  }

  private setMediaMetadata(item: QueueItem): void {
    if (!navigator.mediaSession) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: item.title,
      artist: item.artist,
      album: item.releaseTitle,
      artwork: item.artUrl ? [{ src: item.artUrl, sizes: '700x700' }] : []
    });
  }

  toggle(play?: boolean): void {
    if (!this.current) return;
    const shouldPlay = play ?? this.audio.paused;
    if (shouldPlay) {
      if (!this.audio.src) void this.load(this.state.index);
      else void this.audio.play().catch(() => undefined);
    } else this.audio.pause();
  }

  async next(auto = false): Promise<void> {
    const { queue, index, repeat } = this.state;
    if (!queue.length) return;
    if (auto && repeat === 'one') {
      this.audio.currentTime = 0;
      void this.audio.play();
      return;
    }
    let target = index + 1;
    if (target >= queue.length) {
      if (repeat === 'all') target = 0;
      else {
        this.audio.pause();
        this.set({ playing: false });
        return;
      }
    }
    await this.load(target);
  }

  async previous(): Promise<void> {
    if (this.audio.currentTime > 3 || this.state.index <= 0) {
      this.seek(0);
      return;
    }
    await this.load(this.state.index - 1);
  }

  seek(seconds: number): void {
    if (Number.isFinite(seconds)) this.audio.currentTime = Math.max(0, seconds);
  }

  setVolume(volume: number): void {
    const v = Math.max(0, Math.min(1, volume));
    this.audio.volume = v;
    this.audio.muted = false;
    this.set({ volume: v, muted: false });
    clearTimeout(this.volumeTimer);
    this.volumeTimer = setTimeout(() => void window.campamp.library.setSettings({ volume: v }), 500);
  }

  toggleMute(): void {
    this.audio.muted = !this.audio.muted;
    this.set({ muted: this.audio.muted });
  }

  toggleShuffle(): void {
    const shuffle = !this.state.shuffle;
    const { queue, index } = this.state;
    if (shuffle && queue.length > 2) {
      const done = queue.slice(0, index + 1);
      const rest = shuffled(queue.slice(index + 1));
      this.set({ shuffle, queue: [...done, ...rest] });
    } else this.set({ shuffle });
  }

  cycleRepeat(): void {
    const order: RepeatMode[] = ['off', 'all', 'one'];
    this.set({ repeat: order[(order.indexOf(this.state.repeat) + 1) % order.length] });
  }

  clearMessage(): void {
    this.set({ message: undefined });
  }
}

export const player = new Player();

export function usePlayer(): PlayerState {
  return useSyncExternalStore(player.subscribe, () => player.state);
}
