import { Game } from './game';
import './drone/touch.css';

const game = new Game(document.getElementById('app')!);
(window as unknown as { game: Game }).game = game;
game.start().catch((e) => {
  console.error(e);
  const loading = document.getElementById('loading');
  loading?.classList.remove('done');
  loading?.classList.add('failed');
  loading?.removeAttribute('aria-hidden');
  const t = document.getElementById('load-text');
  if (t) t.textContent = 'Failed to start: ' + (e?.message ?? e);
});
