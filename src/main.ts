import { Session } from './game/session';

const start = document.getElementById('start')!;
const btn = document.getElementById('start-btn') as HTMLButtonElement;

btn.addEventListener('click', () => {
  const seedRaw = (document.getElementById('opt-seed') as HTMLInputElement).value;
  const seed = seedRaw ? Number(seedRaw) : Math.floor(Math.random() * 1e9);
  const meanInterval = Number((document.getElementById('opt-traffic') as HTMLSelectElement).value);
  const depInterval = Number((document.getElementById('opt-deps') as HTMLSelectElement).value);
  const config = (document.getElementById('opt-config') as HTMLSelectElement).value;
  start.hidden = true;
  const session = new Session({ seed, meanInterval, depInterval, config });
  (window as unknown as { atc: Session }).atc = session; // handy for debugging in the console
  document.getElementById('cmd')!.focus();
});
btn.focus();
