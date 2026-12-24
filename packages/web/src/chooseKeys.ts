import { useEffect } from 'react';
import { pickNext, type Box } from './padNav.js';

/**
 * The arrow keys while the dealer chooses a game: left and right go through
 * the games in the order they are listed, up and down move between the rows.
 * Enter or Space then deals the one you are on, as on any button.
 */

/**
 * The game an arrow key goes to from game `from`, stopping at either end, or
 * -1 for a key that is not an arrow. With no game focused yet (`from` is -1)
 * down and right start at the first game, up and left at the last.
 */
export function stepGame(from: number, key: string, games: readonly Box[]): number {
  const forward = key === 'ArrowRight' || key === 'ArrowDown';
  if (games.length === 0 || (!forward && key !== 'ArrowLeft' && key !== 'ArrowUp')) return -1;
  if (from < 0) return forward ? 0 : games.length - 1;
  if (key === 'ArrowRight' || key === 'ArrowLeft') {
    return Math.max(0, Math.min(games.length - 1, from + (forward ? 1 : -1)));
  }
  const next = pickNext(games[from]!, games, forward ? 'down' : 'up');
  return next < 0 ? from : next;
}

/** Listen for the arrows while it is this player's turn to choose the game. */
export function useChooseKeys(choosing: boolean): void {
  useEffect(() => {
    if (!choosing) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      // An open dialog or menu has the keyboard, and a list or a field keeps its own arrows.
      if (document.querySelector('dialog[open], .menu[role=menu]')) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input, textarea, select')) return;
      const games = [...document.querySelectorAll<HTMLButtonElement>('.choose-game:enabled')];
      const next = stepGame(games.indexOf(t as HTMLButtonElement), e.key, games.map((g) => g.getBoundingClientRect()));
      if (next < 0) return;
      e.preventDefault(); // the panel follows the focus, rather than scrolling by itself
      games[next]!.focus({ preventScroll: true });
      games[next]!.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [choosing]);
}
