/** A tiny key/value store in IndexedDB (spec §3: the PWA keeps the pairing token in IndexedDB). */
const DB = 'rematch';
const STORE = 'kv';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export const kv = {
  get: <T>(key: string) => run<T | undefined>('readonly', (s) => s.get(key)),
  set: (key: string, value: unknown) => run<void>('readwrite', (s) => s.put(value, key)),
  delete: (key: string) => run<void>('readwrite', (s) => s.delete(key)),
};

const SECRET_KEY = 'pairingSecret';
export const getSecret = () => kv.get<string>(SECRET_KEY);
export const setSecret = (secret: string) => kv.set(SECRET_KEY, secret);
export const forgetSecret = () => kv.delete(SECRET_KEY);
