/**
 * A rollback anchor for a browser queue or publication cache that also works without a connection. The floor on the device notices when a browser has deleted
 * the databases. The one on the server notices what the device cannot know: that all its data is gone, or is an older copy from a backup.
 */
export type DeviceRollbackAnchorOptions = {
  /** Names the floor on this device. Use another name for every store and every account. */
  name: string;
  /** The highest counter that the server has from this device, 0 for a new device, or undefined if the server cannot be reached. */
  read(): Promise<number | undefined>;
  /**
   * Tells the server a higher counter. It must keep the highest one. Resolves to true, or to another true value such as the answer, once the server has it.
   * After anything else the server is asked again.
   */
  advance(counter: number): Promise<unknown>;
  indexedDB?: IDBFactory;
  localStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
};
export type DeviceRollbackAnchor = {
  read(): Promise<number>;
  advance(counter: number): Promise<void>;
  /**
   * Forgets the floor on this device, once someone has decided how to go on. The server has to treat it as a new device from then on, and to keep the old
   * floor. If it lowered that instead, a backup from before the decision could go unnoticed.
   */
  reset(): Promise<void>;
};
const DATABASE = 'app-mixer-rollback-floors',
  valid = (counter: unknown): counter is number => Number.isSafeInteger(counter) && Number(counter) >= 0;

export function createDeviceRollbackAnchor(options: DeviceRollbackAnchorOptions): DeviceRollbackAnchor {
  const factory = options?.indexedDB ?? globalThis.indexedDB,
    storage = options?.localStorage ?? globalThis.localStorage,
    name = options?.name;
  if (typeof name !== 'string' || !name.trim() || name.length > 256 || typeof options.read !== 'function' || typeof options.advance !== 'function' || !factory || !storage)
    throw Error('Invalid device rollback anchor configuration');
  const ask = options.read.bind(options),
    tell = options.advance.bind(options),
    item = `${DATABASE}:${name}`;
  // Whether this device remembered the floor when the server last answered. Without that, it must not tell the server anything: it would then remember a floor
  // that comes from newer data than its own.
  let current = false,
    // The highest counter that the server certainly has. Only this device raises it, so it need not be asked again while the page is open.
    confirmed: number | undefined,
    resets = 0;

  // The highest counter that this device has reached. localStorage is what Chromium keeps when it evicts the databases.
  const reached = (): number => {
    const value = Number(storage.getItem(item) ?? 0);
    if (!valid(value)) throw Error('Invalid device rollback floor');
    return value;
  };
  // The highest counter that this device has told the server, or has tried to. It is in IndexedDB, so that it is lost and restored together with the queue, and
  // is on the disk before the server hears of it, so that a phone that loses power does not forget it. A floor that the device does not remember therefore comes
  // from data that it no longer has.
  const told = async (change?: (store: IDBObjectStore) => void): Promise<number> => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('told');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? Error('IndexedDB request failed'));
    });
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction('told', change ? 'readwrite' : 'readonly', { durability: 'strict' }),
          store = transaction.objectStore('told');
        change?.(store);
        const request = store.get(name);
        transaction.oncomplete = () => (request.result === undefined || valid(request.result) ? resolve(request.result ?? 0) : reject(Error('Invalid device rollback floor')));
        transaction.onabort = () => reject(transaction.error ?? Error('IndexedDB transaction aborted'));
      });
    } finally {
      db.close();
    }
  };
  const report = async (counter: number): Promise<void> => {
    await told(store => {
      const request = store.get(name);
      request.onsuccess = () => {
        if (!(request.result >= counter)) store.put(counter, name);
      };
    });
    const before = resets;
    let heard = false;
    try {
      heard = Boolean(await tell(counter));
    } finally {
      if (before === resets) confirmed = heard ? Math.max(confirmed ?? 0, counter) : undefined;
    }
  };
  return {
    async read() {
      let floor = confirmed;
      if (floor === undefined) {
        current = false;
        floor = await ask();
        if (floor === undefined) return reached();
        if (!valid(floor)) throw Error('Invalid server rollback floor');
        // Read after the answer, because another tab may just have told the server more. No counter reaches this floor, so the store reports the rollback.
        if (floor > (await told())) return Number.MAX_SAFE_INTEGER;
        current = true;
        confirmed = Math.max(confirmed ?? 0, floor);
      }
      const own = reached();
      if (own > floor) await report(own);
      return Math.max(own, floor);
    },
    async advance(counter) {
      if (!valid(counter)) throw Error('Invalid device rollback floor');
      if (counter > reached()) storage.setItem(item, String(counter));
      if (current) await report(counter);
    },
    async reset() {
      resets++;
      confirmed = undefined;
      await told(store => store.delete(name));
      storage.removeItem(item);
    }
  };
}
