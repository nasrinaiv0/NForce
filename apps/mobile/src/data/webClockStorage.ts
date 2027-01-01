import { ApiError } from './types';

// Separate from web auth (which stays memory-only) and app preferences.
const database = 'nforce.clock.v1';
const store = 'receipts';
const failure = () => new ApiError('clock_storage', 'Cannot access saved clock actions. Check browser storage and try again.');
const bytes = (value: string) => new TextEncoder().encode(value);

export function webClockAvailable() {
  try {
    return !!(globalThis.indexedDB && globalThis.crypto?.subtle && globalThis.navigator?.locks);
  } catch {
    return false;
  }
}

async function address(scope: string) {
  const digest = await crypto.subtle.digest('SHA-256', bytes(scope));
  return database + '.' + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

// The lock covers the complete read / RPC / acknowledgement, including the
// awaits where an IndexedDB transaction would have already closed. A crashed
// tab releases its lock without a timestamp or a persistent lease.
export async function withClockLock<T>(scope: string, work: () => Promise<T>): Promise<T> {
  const name = await address(scope);
  return navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new ApiError('busy', 'A clock action is already in progress.');
    return work();
  });
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onblocked = () => {
      blocked = true;
      reject(failure());
    };
    request.onerror = () => reject(failure());
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

async function transact<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open().catch(() => { throw failure(); });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode, { durability: 'strict' });
      const request = run(tx.objectStore(store));
      // A successful request can still be rolled back, e.g. on quota failure.
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(failure());
    });
  } catch {
    throw failure();
  } finally {
    db.close();
  }
}

// Store a fresh non-exportable browser key with its one sealed receipt. Bind
// the ciphertext to the scope so a copied row cannot become another's action.
// Same-origin code can use the key. Only a signed-in workspace may read it.
export const webClockStorage = {
  async getItem(scope: string): Promise<string | null> {
    const id = await address(scope);
    const row = await transact<unknown>('readonly', (s) => s.get(id));
    if (row === undefined) return null;
    try {
      const { key, iv, data } = row as { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
      if (key.extractable || iv.byteLength !== 12 || data.byteLength > 16384) throw new Error();
      const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: bytes(id) }, key, data);
      return new TextDecoder('utf-8', { fatal: true }).decode(clear);
    } catch {
      throw new ApiError('invalid', 'Cannot read the interrupted clock action.');
    }
  },
  async setItem(scope: string, value: string) {
    try {
      const id = await address(scope);
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bytes(id) }, key, bytes(value));
      await transact('readwrite', (s) => s.put({ key, iv, data }, id));
    } catch {
      throw failure();
    }
  },
  async removeItem(scope: string) {
    const id = await address(scope);
    await transact('readwrite', (s) => s.delete(id));
  },
};
