import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { Art, formatTime, useApp } from './common';
import { player, usePlayer } from '../player';

export function PlayerBar() {
  const state = usePlayer();
  const { openInDig, go, view, toast } = useApp();
  const item = state.queue[state.index];
  const [scrub, setScrub] = useState<number>();
  const duration = state.duration || item?.duration || 0;
  const position = scrub ?? state.position;

  // Player notices go to the sidebar: nothing can be drawn over the Bandcamp panel.
  useEffect(() => {
    if (!state.message) return;
    toast(state.message);
    player.clearMessage();
  }, [state.message, toast]);

  return (
    <footer className="player">
      <div className="player-now">
        {item ? (
          <>
            <button className="player-art" onClick={() => openInDig(item.releaseUrl)} title="Open release">
              <Art src={item.artUrl} title={item.releaseTitle} size={56} />
            </button>
            <div className="player-text">
              <strong title={item.title}>
                {item.title}
                {state.fromFile && (
                  <em className="from-file" title="Playing your own file from this computer, not Bandcamp's preview">
                    file
                  </em>
                )}
              </strong>
              <span title={`${item.artist} · ${item.releaseTitle}`}>
                {item.artist} · <button className="link" onClick={() => openInDig(item.releaseUrl)}>{item.releaseTitle}</button>
              </span>
            </div>
          </>
        ) : (
          <div className="player-text idle">
            <strong>Nothing playing</strong>
            <span>Find something in Dig and press play.</span>
          </div>
        )}
      </div>

      <div className="player-center">
        <div className="player-controls">
          <button className={`icon-button ${state.shuffle ? 'on' : ''}`} onClick={() => player.toggleShuffle()} title="Shuffle">
            <Icon name="shuffle" size={17} />
          </button>
          <button className="icon-button" onClick={() => void player.previous()} disabled={!item} title="Previous">
            <Icon name="previous" size={20} />
          </button>
          <button className={`play-button ${state.loading ? 'loading' : ''}`} onClick={() => player.toggle()} disabled={!item} title={state.playing ? 'Pause' : 'Play'}>
            <Icon name={state.playing ? 'pause' : 'play'} size={22} />
          </button>
          <button className="icon-button" onClick={() => void player.next()} disabled={!item} title="Next">
            <Icon name="next" size={20} />
          </button>
          <button
            className={`icon-button repeat ${state.repeat !== 'off' ? 'on' : ''}`}
            onClick={() => player.cycleRepeat()}
            title={`Repeat: ${state.repeat}`}
          >
            <Icon name="repeat" size={17} />
            {state.repeat === 'one' && <span className="repeat-one">1</span>}
          </button>
        </div>
        <div className="scrubber">
          <span className="time">{formatTime(item ? position : undefined)}</span>
          <input
            type="range"
            min={0}
            max={duration || 1}
            step={0.1}
            value={Math.min(position, duration || 1)}
            disabled={!item || !duration}
            style={{ '--fill': `${duration ? (position / duration) * 100 : 0}%` } as React.CSSProperties}
            onChange={(e) => setScrub(Number(e.target.value))}
            onPointerUp={() => {
              if (scrub !== undefined) player.seek(scrub);
              setScrub(undefined);
            }}
            onKeyUp={() => {
              if (scrub !== undefined) player.seek(scrub);
              setScrub(undefined);
            }}
          />
          <span className="time">{formatTime(item ? duration : undefined)}</span>
        </div>
      </div>

      <div className="player-side">
        {item && (
          <button className="icon-button" onClick={() => void window.campamp.browser.openExternal(item.trackUrl ?? item.releaseUrl)} title="Open on bandcamp.com">
            <Icon name="external" size={17} />
          </button>
        )}
        <button
          className={`icon-button ${view.name === 'queue' ? 'on' : ''}`}
          onClick={() => go(view.name === 'queue' ? { name: 'dig' } : { name: 'queue' })}
          title="Queue"
        >
          <Icon name="queue" size={18} />
        </button>
        <button className="icon-button" onClick={() => player.toggleMute()} title={state.muted ? 'Unmute' : 'Mute'}>
          <Icon name={state.muted || state.volume === 0 ? 'mute' : 'volume'} size={18} />
        </button>
        <input
          className="volume"
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={state.muted ? 0 : state.volume}
          style={{ '--fill': `${(state.muted ? 0 : state.volume) * 100}%` } as React.CSSProperties}
          onChange={(e) => player.setVolume(Number(e.target.value))}
          title="Volume"
        />
      </div>
    </footer>
  );
}
