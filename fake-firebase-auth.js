export const getAuth = () => ({}), setPersistence = async () => {}, indexedDBLocalPersistence = {};
export const onAuthStateChanged = (auth, cb) => { setTimeout(() => cb({ uid: window.__uid || "u1", isAnonymous: false, email: "t@x" }), 50); return () => {}; };
export const signInAnonymously = async () => {}, signOut = async () => {}, signInWithEmailAndPassword = async () => {}, createUserWithEmailAndPassword = async () => {}, sendPasswordResetEmail = async () => {}, signInWithRedirect = async () => {};
export class GoogleAuthProvider {}
