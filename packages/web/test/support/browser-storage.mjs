import { IDBFactory } from 'fake-indexeddb';

const result = request =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** A localStorage in memory. Its content is in `items`. */
export function memoryStorage(entries = []) {
  const items = new Map(entries);
  return { items, getItem: name => items.get(name) ?? null, setItem: (name, value) => void items.set(name, String(value)), removeItem: name => void items.delete(name) };
}

/** A copy of all databases of a browser, as a backup makes it. */
export async function copyDatabases(from) {
  const to = new IDBFactory();
  for (const { name, version } of await from.databases()) {
    const source = await result(from.open(name)),
      opening = to.open(name, version);
    opening.onupgradeneeded = () => {
      for (const storeName of source.objectStoreNames) {
        const store = source.transaction(storeName).objectStore(storeName),
          copy = opening.result.createObjectStore(storeName, { keyPath: store.keyPath, autoIncrement: store.autoIncrement });
        for (const indexName of store.indexNames) {
          const { keyPath, unique, multiEntry } = store.index(indexName);
          copy.createIndex(indexName, keyPath, { unique, multiEntry });
        }
      }
    };
    const target = await result(opening);
    for (const storeName of source.objectStoreNames) {
      const store = source.transaction(storeName).objectStore(storeName),
        [keys, values] = await Promise.all([result(store.getAllKeys()), result(store.getAll())]),
        writing = target.transaction(storeName, 'readwrite').objectStore(storeName);
      await Promise.all(values.map((value, index) => result(store.keyPath === null ? writing.put(value, keys[index]) : writing.put(value))));
    }
    source.close();
    target.close();
  }
  return to;
}
