import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { publishAudioPosition } from './audio-scope-media';
import type { Reply } from './project-api';

export async function requestPlaybackSource<T>(request: () => Promise<Reply<T>>, signal: AbortSignal) {
  let backoff = 150;
  while (!signal.aborted) {
    const reply = await request();
    if (signal.aborted || reply.ok || (reply.error.code !== 'CORE_BUSY' && reply.error.code !== 'PROJECT_BUSY')) return reply;
    await new Promise<void>(resolve => {
      const finish = () => {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = window.setTimeout(finish, backoff);
      signal.addEventListener('abort', finish, { once: true });
    });
    backoff = Math.min(2_000, backoff * 2);
  }
}

type Player = { carrier: HTMLDivElement; mounted: boolean; playing: boolean; content: ReactElement };
type Attach = (id: string, slot: HTMLDivElement, content: ReactElement) => {
  update: (content: ReactElement) => void;
  detach: () => void;
};
const PlaybackContext = createContext<Attach | null>(null);
const PlayingContext = createContext<(playing: boolean) => void>(() => {});

function move(carrier: HTMLDivElement, target: HTMLDivElement) {
  if (carrier.parentElement === target) return;
  if (carrier.isConnected && target.isConnected && typeof target.moveBefore === 'function') target.moveBefore(carrier, null);
  else target.append(carrier);
}

export function MediaPlayback({ children }: { children: ReactNode }) {
  const background = useRef<HTMLDivElement>(null);
  const players = useRef(new Map<string, Player>());
  const [, refresh] = useState(0);
  const attach = useCallback<Attach>((id, slot, content) => {
    let player = players.current.get(id);
    if (!player) {
      const carrier = document.createElement('div');
      carrier.className = 'media-playback-slot';
      player = { carrier, content, mounted: true, playing: false };
      players.current.set(id, player);
    }
    const current = player;
    current.content = content;
    current.mounted = true;
    move(current.carrier, slot);
    refresh(value => value + 1);
    const detach = () => {
      if (current.carrier.parentElement !== slot) return;
      current.mounted = false;
      if (background.current) move(current.carrier, background.current);
      // A slot can be replaced by another slot for the same player in one React commit.
      queueMicrotask(() => {
        if (!current.mounted && !current.playing && players.current.get(id) === current) {
          players.current.delete(id);
          current.carrier.remove();
          refresh(value => value + 1);
        }
      });
    };
    return { detach, update: content => {
      if (current.content !== content) {
        current.content = content;
        refresh(value => value + 1);
      }
    } };
  }, []);
  return <PlaybackContext.Provider value={attach}>
    {children}
    <div ref={background} className="media-playback-background" aria-hidden="true" inert />
    {[...players.current].map(([id, player]) => createPortal(
      <PlayingContext.Provider value={playing => {
        player.playing = playing;
        if (playing) {
          const source = id.slice(0, id.lastIndexOf(':'));
          for (const [otherId, other] of players.current) {
            if (other !== player && other.playing && otherId.startsWith(source + ':')) {
              other.carrier.querySelector<HTMLMediaElement>('audio, video')?.pause();
            }
          }
        }
        if (!playing && !player.mounted) {
          players.current.delete(id);
          player.carrier.remove();
          refresh(value => value + 1);
        }
      }}>{player.content}</PlayingContext.Provider>, player.carrier, id,
    ))}
  </PlaybackContext.Provider>;
}

export function MediaPlayerSlot({ id, children }: { id: string; children: ReactElement }) {
  const attach = useContext(PlaybackContext);
  const slot = useRef<HTMLDivElement>(null);
  const content = useRef(children);
  content.current = children;
  const registration = useRef<ReturnType<Attach> | undefined>(undefined);
  useLayoutEffect(() => {
    registration.current = slot.current ? attach?.(id, slot.current, content.current) : undefined;
    return () => registration.current?.detach();
  }, [attach, id]);
  useLayoutEffect(() => registration.current?.update(children), [children]);
  return attach ? <div ref={slot} className="media-playback-slot" /> : children;
}

export function useMediaPlaying() {
  return useContext(PlayingContext);
}

export function useMediaClock(player: RefObject<HTMLMediaElement | null>, playing: boolean, projectId: string, versionId: string,
  onTime: (time: number) => void) {
  useLayoutEffect(() => {
    if (!playing) return;
    const tick = () => {
      const media = player.current;
      if (!media || media.paused) return;
      const time = media.currentTime;
      publishAudioPosition(projectId, versionId, time);
      onTime(time);
    };
    tick();
    const cadence = window.setInterval(tick, 32);
    return () => window.clearInterval(cadence);
  }, [player, playing, projectId, versionId, onTime]);
}
