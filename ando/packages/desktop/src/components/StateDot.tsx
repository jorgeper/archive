import type { StateClass } from '../model/snapshot.js';
import { cls } from './cls.js';

/** Running pulses and waiting glows, both only while `live`; idle, done and failed never move. */
const MOTION: Partial<Record<StateClass, string>> = { running: 'pulse', waiting: 'glow' };

/** A dot in the state colour (`.glow` reads `currentColor`, so the dot carries its `state-*` class). */
export function StateDot({ state, live = false }: { state: StateClass; live?: boolean }) {
  const motion = MOTION[state];
  return <span className={cls('dot', `state-${state}`, motion, live && motion !== undefined && 'is-live')} aria-hidden="true" />;
}
