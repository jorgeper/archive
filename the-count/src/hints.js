// What there is to do now. The player is told a little at a time, and only when stuck or asking; developer mode says it outright, in English.
import {t} from './text.js';

export function goal(g) {
  const s = g.seeker.state;
  if (g.mode === 'won') return ['', 'You won the round.'];
  if (s === 'still' || s === 'chase') return ['hintRun', g.hidden ? 'Stay in the wardrobe. It does not come in.' : 'It is after you. Touch the pillar in the courtyard, or get into the wardrobe.'];
  if (g.hidden) return s === 'busy' && g.key ? ['hintGo', 'Now: E to get out, left out of the classroom, courtyard door on the right (E), touch the pillar.']
    : s === 'busy' ? ['hintGo', 'You are safe to get out for about 20 seconds, but you have no key yet: use the time, then hide again.'] : ['hintWait', 'Stay in the wardrobe until it has gone past and into the other room.'];
  if (g.zone === 'yard') return ['hintRun', 'Touch the pillar: walk into it, or press E.'];
  if (g.key && s === 'busy') return ['hintGo', 'Go out by the double door to the courtyard (E) and touch the pillar.'];
  if (s !== 'count') return ['hintHide', 'Hide in the classroom wardrobe (E): it is looking for you.'];
  if (!g.seen.room) return ['hintDoor', 'Walk down the corridor. The classroom door is on the right, about halfway, a little open (E).'];
  if (g.key) return ['hintHide', 'You have the key. Hide in the wardrobe (E) before the count ends.'];
  if (!g.seen.board) return ['hintBoard', 'Look at the blackboard: only one name, Vidal, is not struck out.'];
  if (!g.seen.sheet) return ['hintSheet', 'Look at the sheet on the teacher’s desk (E): it says where Vidal sat.'];
  return ['hintDesk', 'Open Vidal’s desk (E): second row from the board, third from the left. Then take the key (E).'];
}

export class Hints {
  constructor(game) { this.g = game; this.reset(); }
  reset() { this.id = ''; this.n = 0; this.idle = 0; this.at = 55; }
  ask() {
    const [id] = goal(this.g);
    if (!id) return;
    if (id !== this.id) { this.id = id; this.n = 0; }
    const lines = t(id);
    this.g.think(lines[Math.min(this.n++, lines.length - 1)], 5);
    this.idle = 0; this.at = 60;
  }
  /** nothing new for a while: say that there is such a thing as a hint */
  update(dt) {
    const g = this.g, [id] = goal(g);
    if (id !== this.id) { this.id = id; this.n = 0; this.idle = 0; }
    if (g.mode !== 'play' || g.hidden || g.seeker.state !== 'count') return;
    if ((this.idle += dt) > this.at) { this.idle = 0; this.at = 70; g.think(t('hintKey'), 5); }
  }
}
