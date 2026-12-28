import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  Bytes, collection, connectFirestoreEmulator, deleteDoc, doc, getDoc, getDocs, getFirestore, serverTimestamp, setDoc, Timestamp,
} from 'firebase/firestore';
import { afterAll, expect, it } from 'vitest';

// Needs the emulator: npm run test:coop
const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const apps: FirebaseApp[] = [];
function as(uid?: string) {
  const app = initializeApp({ projectId: 'demo-squawk', apiKey: 'demo' }, uid ?? 'nobody');
  apps.push(app);
  const db = getFirestore(app), [host, port] = emulator!.split(':');
  connectFirestoreEmulator(db, host, Number(port), uid ? { mockUserToken: { sub: uid } } : {});
  return db;
}
afterAll(() => Promise.all(apps.map(deleteApp)));

it.skipIf(!emulator)('lets only the host publish a room and only the host read guest commands', async () => {
  const host = as('host'), guest = as('guest'), other = as('other'), nobody = as();
  const denied = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ code: 'permission-denied' });
  const frame = (uid: string, size = 10) => ({ host: uid, at: serverTimestamp(), frame: Bytes.fromUint8Array(new Uint8Array(size)) });
  const path = 'rooms/M2345678', mine = path + '/members/g1';
  const command = (uid: string, out = '[]') => ({ uid, at: serverTimestamp(), out });

  await denied(setDoc(doc(guest, mine), command('guest'))); // no room yet
  await denied(setDoc(doc(host, 'rooms/hello'), frame('host')));
  await denied(setDoc(doc(host, path), frame('other')));
  await denied(setDoc(doc(host, path), frame('host', 200000)));
  await denied(setDoc(doc(host, path), { ...frame('host'), at: Timestamp.fromMillis(0) }));
  await setDoc(doc(host, path), frame('host'));
  await setDoc(doc(host, path), frame('host'));

  expect((await getDoc(doc(guest, path))).exists()).toBe(true);
  await denied(getDoc(doc(nobody, path)));
  await denied(getDocs(collection(guest, 'rooms')));
  await denied(setDoc(doc(guest, path), frame('guest')));
  await denied(deleteDoc(doc(guest, path))); // not stale

  await setDoc(doc(guest, mine), command('guest'));
  await denied(setDoc(doc(guest, mine), command('guest', 'x'.repeat(8001))));
  await denied(setDoc(doc(other, mine), command('other')));
  await denied(getDocs(collection(other, path + '/members')));
  await denied(deleteDoc(doc(other, mine)));
  expect((await getDocs(collection(host, path + '/members'))).size).toBe(1);
  await deleteDoc(doc(guest, mine));

  // Bypass the rules to age the room, as after a browser crash.
  const url = 'http://' + emulator + '/v1/projects/demo-squawk/databases/(default)/documents/' + path + '?updateMask.fieldPaths=at';
  const aged = await fetch(url, { method: 'PATCH', headers: { Authorization: 'Bearer owner' },
    body: JSON.stringify({ fields: { at: { timestampValue: new Date(Date.now() - 100000).toISOString() } } }) });
  expect(aged.ok).toBe(true);
  await deleteDoc(doc(guest, path));
  expect((await getDoc(doc(host, path))).exists()).toBe(false);
}, 20000);
