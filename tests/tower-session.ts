import { expect } from 'vitest';
import type { World } from '../src/sim/world';

/** Act at the player position while the adjacent AI units handle their own traffic. */
export function towerHour(w: World) {
  const errors: string[] = [];
  let approved = 0;
  w.onEvent(e => {
    if (e.kind === 'collision' || e.kind === 'left') errors.push(e.text);
  });
  for (let t = 0; t < 3600; t++) {
    w.step();
    for (const a of w.aircraft) {
      const f = a.local;
      if (f?.offer) {
        w.tower.answer(a, true);
        if (f.approvedEntry) approved++;
      }
      if (!f || !a.onFrequency || f.pending || !w.staffed(a) || f.readyAt !== undefined || w.radioStatus(a).seconds) continue;
      const commands: Record<string, string> = {
        VACATED: 'GRD', MISSED: 'APP', AIRBORNE: 'DEP', FINAL: a.vfr?.circuits ? 'TGO' : 'LAND',
        VFRIN: a.vfr?.exit ? 'CROSS' : 'JOIN', LEAVING: 'FCA',
      };
      if (f.phase === 'SHORT' && !w.aircraft.some(b => b !== a && b.expectedRunway === a.expectedRunway &&
        ['ROLL','ENTERING','FINAL','LANDING','ROLLOUT'].includes(b.local?.phase ?? ''))) {
        if (!a.vfr && !w.tower.tickets.has('release' + a.expectedRunway)) w.tower.request('release', a.expectedRunway, a);
        else w.issue('TO', a.id);
      } else if (commands[f.phase]) w.issue(commands[f.phase], a.id);
    }
  }
  expect(errors).toEqual([]);
  expect(approved).toBeGreaterThan(0);
  expect(w.score.landed).toBeGreaterThan(2);
  expect(w.score.departed).toBeGreaterThan(2);
}
