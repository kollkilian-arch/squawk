import { initializeApp } from 'firebase/app';
import { browserSessionPersistence, connectAuthEmulator, initializeAuth, onIdTokenChanged, signInAnonymously } from 'firebase/auth';
import {
  Bytes, collection, connectFirestoreEmulator, deleteDoc, doc, getFirestore, onSnapshot, serverTimestamp, setDoc,
} from 'firebase/firestore';
import { ICAO } from '../data/airport';
import { frameReader, Outbox } from './frame';
import { Room } from './room';

export interface Link { send(message: object): boolean }
export interface Handlers { receive(m: any): void; closed(text: string): void }

const BEAT = 30000, GONE = 75000;
const LOST = 'Connection lost. The daily co-op limit may also be used up.';

async function connect() {
  const dev = import.meta.env.DEV;
  // Firebase Hosting serves the project's public web config. Development only ever talks to the local emulators.
  const config = dev ? { projectId: 'demo-squawk', apiKey: 'demo' }
    : await fetch('/__/firebase/init.json').then(r => r.json());
  const app = initializeApp(config);
  const auth = initializeAuth(app, { persistence: browserSessionPersistence });
  const db = getFirestore(app);
  if (dev) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
  const { user } = await signInAnonymously(auth);
  let token = await user.getIdToken();
  onIdTokenChanged(auth, async u => { if (u) token = await u.getIdToken(); });
  const rest = (dev ? 'http://127.0.0.1:8080' : 'https://firestore.googleapis.com') +
    '/v1/projects/' + config.projectId + '/databases/(default)/documents/';
  /** The SDK cannot finish a request while the page closes. A keepalive request can. */
  const erase = (path: string) => {
    fetch(rest + path, { method: 'DELETE', keepalive: true, headers: { Authorization: 'Bearer ' + token } }).catch(() => {});
  };
  return { db, uid: user.uid, erase };
}

/** Browsers slow down page timers in hidden tabs, but not worker timers. */
function ticker(tick: () => void) {
  const url = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 250)']));
  const worker = new Worker(url);
  worker.onmessage = tick;
  return () => { worker.terminate(); URL.revokeObjectURL(url); };
}

async function pack(value: unknown) {
  const stream = new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream('gzip'));
  return Bytes.fromUint8Array(new Uint8Array(await new Response(stream).arrayBuffer()));
}

function unpack(bytes: Bytes) {
  const stream = new Blob([bytes.toUint8Array() as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}

function newCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return (ICAO === 'EDDN' ? 'N' : 'M') +
    Array.from(crypto.getRandomValues(new Uint8Array(7)), b => alphabet[b & 31]).join('');
}

/** The host's browser runs the simulation and publishes it. The room ends when this page closes. */
export async function hostRoom(search: string, desk: string, raw: string | undefined, on: Handlers): Promise<Link> {
  const { db, uid, erase } = await connect();
  const code = newCode(), room = doc(db, 'rooms', code), out = new Outbox();
  const guests = new Map<string, { seen: number; heard: number }>();

  // A crashed browser leaves its room behind. The rules only allow deleting it once it is stale.
  const previous = localStorage.getItem('squawk-room');
  if (previous) deleteDoc(doc(db, 'rooms', previous)).catch(() => {});

  const sim = new Room(code, search, raw, crypto.getRandomValues(new Uint32Array(1))[0], (id, m) => {
    if (id !== 'host') return out.push(id, m as { type: string });
    // The host's display gets a copy, like everyone else's, so it cannot alter the simulation.
    const copy = JSON.parse(JSON.stringify(m));
    queueMicrotask(() => on.receive(copy));
  });
  const act = (id: string, m: Record<string, unknown>) => {
    try { sim.receive(id, m); }
    catch (err) {
      console.error('Room action failed', err);
      if (id === 'host') on.receive({ type: 'error', text: 'Unable to apply this action.' });
      else out.push(id, { type: 'error', text: 'Unable to apply this action.' });
    }
  };

  const write = async () => {
    await setDoc(room, { host: uid, at: serverTimestamp(), frame: await pack(out.frame(Date.now())) });
  };
  await write();
  localStorage.setItem('squawk-room', code);

  let ended = false, busy = false, wrote = Date.now(), last = Date.now(), count = 0;
  const close = () => {
    ended = true;
    stopClock();
    stopGuests();
    window.removeEventListener('beforeunload', warn);
    for (const id of guests.keys()) erase('rooms/' + code + '/members/' + id);
    erase('rooms/' + code);
  };
  const fail = (text: string) => {
    if (ended) return;
    close();
    on.closed(text);
  };
  const drop = (id: string) => { if (guests.delete(id)) sim.leave(id); };

  const stopGuests = onSnapshot(collection(room, 'members'), changes => {
    for (const { type, doc: member } of changes.docChanges()) {
      const id = member.id;
      if (type === 'removed') { drop(id); continue; }
      let guest = guests.get(id);
      if (!guest) {
        if (guests.size >= 9) continue;
        guests.set(id, guest = { seen: 0, heard: 0 });
        sim.watch(id);
      }
      guest.heard = Date.now();
      let queue: unknown;
      try { queue = JSON.parse(member.data().out); } catch { continue; }
      if (!Array.isArray(queue)) continue;
      for (const item of queue) {
        if (!item || !Number.isSafeInteger(item.n) || item.n <= guest.seen || !item.m || typeof item.m !== 'object') continue;
        guest.seen = item.n;
        act(id, item.m);
      }
    }
  }, () => fail(LOST));

  const stopClock = ticker(() => {
    const now = Date.now();
    // After sleep, wait for guests to report again before removing them.
    if (now - last > 5000) for (const g of guests.values()) g.heard = now;
    last = now;
    count = (count + 1) % 4;
    if (count % (4 / sim.speed) === 0) sim.step();
    if (count) return;
    for (const [id, g] of guests) if (now - g.heard > GONE) {
      drop(id);
      deleteDoc(doc(room, 'members', id)).catch(() => {});
    }
    if (busy) {
      if (now - wrote > GONE) fail(LOST);
      return;
    }
    if (!out.dirty && now - wrote < BEAT) return;
    busy = true;
    wrote = now;
    write().then(() => { busy = false; }, () => fail(LOST));
  });
  const warn = (e: Event) => { if (guests.size) e.preventDefault(); };
  window.addEventListener('beforeunload', warn);
  window.addEventListener('pagehide', () => { if (!ended) close(); });

  act('host', { type: 'enter', desk });
  return { send: m => { if (!ended) act('host', m as Record<string, unknown>); return !ended; } };
}

export async function joinRoom(code: string, on: Handlers): Promise<Link> {
  const { db, uid, erase } = await connect();
  const room = doc(db, 'rooms', code), id = crypto.randomUUID(), member = doc(room, 'members', id);
  const read = frameReader(id, m => { answered = true; paused = m.paused ?? paused; on.receive(m); });
  let joined = false, answered = false, paused = true, ended = false, n = 0;
  let heard = Date.now(), sent = Date.now(), last = Date.now();
  let queue: { n: number; m: object }[] = [];
  let frames = Promise.resolve();

  const close = () => {
    ended = true;
    stop();
    stopClock();
    if (joined) erase('rooms/' + code + '/members/' + id);
  };
  const fail = (text: string) => {
    if (ended) return;
    close();
    on.closed(text);
  };
  const write = () => {
    sent = Date.now();
    setDoc(member, { uid, at: serverTimestamp(), out: JSON.stringify(queue) }).catch(() => fail(LOST));
  };

  const stop = onSnapshot(room, snap => {
    if (!snap.exists()) {
      return fail(joined ? 'The host ended the room.' : snap.metadata.fromCache ? LOST : 'Room not found. Check the code or ask the host for a new invite.');
    }
    heard = Date.now();
    if (!joined) { joined = true; write(); }
    // Unpacking is asynchronous. Keep the frames in order.
    frames = frames.then(async () => {
      const frame = await unpack(snap.data().frame);
      if (!ended) read(frame);
    }).catch(err => { console.error('Room update failed', err); fail('Unable to read the room. Reload the page.'); });
  }, () => fail(LOST));

  const stopClock = ticker(() => {
    const now = Date.now();
    if (now - last > 5000) heard = now;
    last = now;
    if (!answered && now - heard > 15000) {
      deleteDoc(room).catch(() => {}); // Allowed only for a stale room.
      return fail('The host is not responding. The room may have ended.');
    }
    if (now - heard > (paused ? GONE : 20000)) return fail('No updates from the host.');
    if (joined && now - sent > BEAT) write();
  });
  window.addEventListener('pagehide', () => { if (!ended) close(); });

  return {
    send(m) {
      if (ended) return false;
      // Firestore may skip versions here too, so recent messages are repeated.
      queue = [...queue.slice(-9), { n: ++n, m }];
      while (queue.length > 1 && JSON.stringify(queue).length > 8000) queue.shift();
      write();
      return true;
    },
  };
}
