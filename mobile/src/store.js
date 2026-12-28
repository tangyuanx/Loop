// Roles are intentionally separate. Credentials never enter the workspace,
// checkpoint, operation journal or IndexedDB.
const database = new Promise((resolve, reject) => {
  const opening = indexedDB.open("loop-continuity", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore("records");
  opening.onerror = () => reject(opening.error);
  opening.onsuccess = () => resolve(opening.result);
});
async function transact(write, operation) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("records", write ? "readwrite" : "readonly");
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
    let request;
    try { request = operation(tx.objectStore("records")); }
    catch (error) { tx.abort(); reject(error); }
    tx.oncomplete = () => resolve(request?.result);
  });
}
export const load = key => transact(false, store => store.get(key));
export const save = (key, value) => transact(true, store => store.put(value, key));
export const saveWorkspace = (before, next) => transact(true, store => {
  store.put(before, "snapshot");
  store.put(next, "workspace");
});
export const saveBinding = (key, state, workspace) => transact(true, store => {
  store.put(workspace, "workspace");
  store.put(workspace, "snapshot");
  store.put(state, key);
});
export const blank = () => ({ localId: crypto.randomUUID(), tasks: [], taskGroups: [], knowledgeDocuments: [], nodeStates: [],
  recentlyDeleted: [], taskActivity: [], dayPlans: [], taskTemplates: [] });
