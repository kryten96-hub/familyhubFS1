const B = "http://127.0.0.1:8827/db/";
const get = async p => (await fetch(B + p)).json();
const post = async (p, o) => (await fetch(B + p, { method: "POST", body: JSON.stringify(o) })).json();
const snapOf = (r, path) => ({ exists: () => r.exists, data: () => r.data && JSON.parse(JSON.stringify(r.data)), id: path.split("/").pop(), metadata: { fromCache: false, hasPendingWrites: false } });
export const initializeFirestore = () => ({}), persistentLocalCache = () => ({}), persistentMultipleTabManager = () => ({});
export const doc = (db, ...p) => ({ path: p.join("/") }), collection = (db, ...p) => ({ path: p.join("/") });
export const deleteField = () => ({ __del: 1 });
export const getDoc = async r => snapOf(await get(r.path), r.path);
export const setDoc = async (r, o) => { await post(r.path, { op: "set", data: o }); };
export const updateDoc = async (r, o) => { const x = await post(r.path, { op: "update", data: o }); if (!x.ok) throw new Error("missing"); };
export const deleteDoc = async r => { await post(r.path, { op: "delete" }); };
export const onSnapshot = (r, cb) => { let v = -1, live = true; const tick = async () => { if (!live) return; try { const x = await get(r.path); if (x.v !== v) { v = x.v; cb(snapOf(x, r.path)); } } catch (e) {} setTimeout(tick, 150); }; tick(); return () => { live = false; }; };
export const runTransaction = async (db, fn) => {
  for (let i = 0; i < 8; i++) {
    const reads = {}, ops = [];
    const tx = { get: async r => { const x = await get(r.path); reads[r.path] = x.v; return snapOf(x, r.path); }, set: (r, o) => ops.push([r.path, "set", o]), update: (r, o) => ops.push([r.path, "update", o]) };
    const res = await fn(tx); let ok = true;
    for (const [p, op, data] of ops) { const x = await post(p, { op, data, expect: reads[p] }); if (!x.ok) { ok = false; break; } }
    if (ok) return res;
  }
  throw new Error("tx failed");
};
