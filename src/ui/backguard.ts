// A stray "back" shouldn't throw you out of your drawing. On phones the screen edge is a back
// swipe, right where the tools and their sliders sit; on a touchpad a sideways swipe does the same.
// So the first back closes whatever's open, or just asks; a second one within a few seconds leaves.
import { panel, say } from '../state.ts';

let armed = false, warned = 0;
// the address as the app last set it (a room joined or left), so going back a step doesn't lose it
let href = location.href;
const replace = history.replaceState.bind(history);
history.replaceState = (data: unknown, unused: string, url?: string | URL | null) => { replace(data, unused, url); href = location.href; };
const arm = () => { if (!armed) { armed = true; history.pushState({ inkspire: 'guard' }, '', href); } };

export function guardBack(): void {
  // browsers skip history entries made without a touch or click, so wait for the first one
  addEventListener('pointerdown', arm, { capture: true, once: true });
  addEventListener('keydown', arm, { capture: true, once: true });
  addEventListener('popstate', () => {
    if (!armed) return;
    armed = false;
    if (panel.peek()) {
      panel.value = null;
      arm();
      return;
    }
    if (Date.now() - warned < 4000) { history.back(); return; }
    warned = Date.now();
    say('Go back again to leave inkspire', 3000);
    arm();
  });
}
