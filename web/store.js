const db = new Promise((resolve,reject) => {
  const req = indexedDB.open('parkline-device',1);
  req.onupgradeneeded = () => {
    req.result.createObjectStore('copies', {keyPath:'id'});
    req.result.createObjectStore('graphics');
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
async function run(store,mode,action) {
  const connection = await db;
  return new Promise((resolve,reject) => {
    const tx = connection.transaction(store,mode);
    const req = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = tx.onerror = () => reject(tx.error || req.error || new Error('Device storage is unavailable.'));
  });
}
export const copies = () => run('copies','readonly',s => s.getAll());
export const getCopy = id => run('copies','readonly',s => s.get(id));
export const saveCopy = copy => run('copies','readwrite',s => s.put(copy));
export const getPart = key => run('graphics','readonly',s => s.get(key));
export const putPart = (key,blob) => run('graphics','readwrite',s => s.put(blob,key));

