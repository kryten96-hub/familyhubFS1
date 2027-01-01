// Tests for firestore.rules, run against Firebase's pretend database (the emulator).
// Each test signs in as someone (a stranger, a family member, someone waiting to join,
// a grandparent) and checks what they can and can't do.
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, Timestamp } from "firebase/firestore";

let env;
const FID = "fam1";
const days = n => Timestamp.fromMillis(Date.now() + n * 864e5);

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-corkboard",
    firestore: { rules: readFileSync(new URL("./firestore.rules", import.meta.url), "utf8"), host: "127.0.0.1", port: 8080 }
  });
});
after(async () => { await env.cleanup(); });

// The same family before every test: Stephen owns it, Amy is a member, Pat is waiting
// to be approved, Gran is a grandparent guest who can see the copy called "g1".
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, "families", FID), { name: "Test family", owner: "stephen" });
    await setDoc(doc(db, "families", FID, "members", "stephen"), { role: "owner" });
    await setDoc(doc(db, "families", FID, "members", "amy"), { role: "member" });
    await setDoc(doc(db, "families", FID, "members", "pat"), { role: "member", pending: true, code: "GOODCODE" });
    await setDoc(doc(db, "families", FID, "guests", "gran"), { gid: "g1", code: "GRANCODE" });
    await setDoc(doc(db, "families", FID, "data", "state"), { j: "{}" });
    await setDoc(doc(db, "families", FID, "vault", "key"), { v: 1, gen: 1 });
    await setDoc(doc(db, "families", FID, "pics", "p1"), { d: "x" });
    await setDoc(doc(db, "families", FID, "shared", "g1"), { ev: [] });
    await setDoc(doc(db, "families", FID, "shared", "g2"), { ev: [] });
    await setDoc(doc(db, "families", FID, "gpics", "gp1"), { d: "x", at: 1 });
    await setDoc(doc(db, "invites", "GOODCODE"), { fid: FID, exp: days(5) });
    await setDoc(doc(db, "invites", "OLDCODE1"), { fid: FID, exp: days(-1) });
    await setDoc(doc(db, "ginvites", "GRANCOD2"), { fid: FID, gid: "g2", exp: days(5) });
    await setDoc(doc(db, "usage", "amy_2026-12-30"), { n: 3 });
    await setDoc(doc(db, "sitters", "LIVELINK0000000001"), { fid: FID, exp: days(1), iv: "a", ct: "b", at: 1 });
    await setDoc(doc(db, "sitters", "OLDLINK00000000001"), { fid: FID, exp: days(-1), iv: "a", ct: "b", at: 1 });
  });
});

const as = uid => env.authenticatedContext(uid).firestore();
const nobody = () => env.unauthenticatedContext().firestore();
const fam = (db, ...p) => doc(db, "families", FID, ...p);

/* ---------- people outside the family ---------- */
test("someone not signed in can't read anything", async () => {
  await assertFails(getDoc(fam(nobody())));
  await assertFails(getDoc(fam(nobody(), "data", "state")));
});
test("a stranger can't read the family, its data, its key or its photos", async () => {
  const db = as("stranger");
  await assertFails(getDoc(fam(db)));
  await assertFails(getDoc(fam(db, "data", "state")));
  await assertFails(getDoc(fam(db, "vault", "key")));
  await assertFails(getDoc(fam(db, "pics", "p1")));
  await assertFails(getDoc(fam(db, "members", "amy")));
});
test("a stranger can't write the family's data", async () => {
  await assertFails(setDoc(fam(as("stranger"), "data", "state"), { j: "hacked" }));
});
test("a stranger can't join without an invite", async () => {
  await assertFails(setDoc(fam(as("stranger"), "members", "stranger"), { role: "member", pending: true, code: "NOTACODE" }));
});
test("a stranger can't join with an expired invite", async () => {
  await assertFails(setDoc(fam(as("stranger"), "members", "stranger"), { role: "member", pending: true, code: "OLDCODE1" }));
});
test("joining with a good invite puts you in the waiting list, not straight in", async () => {
  const db = as("newbie");
  await assertFails(setDoc(fam(db, "members", "newbie"), { role: "member", pending: false, code: "GOODCODE" }));
  await assertFails(setDoc(fam(db, "members", "newbie"), { role: "owner", pending: true, code: "GOODCODE" }));
  await assertSucceeds(setDoc(fam(db, "members", "newbie"), { role: "member", pending: true, code: "GOODCODE" }));
});
test("you can't add someone else as a member", async () => {
  await assertFails(setDoc(fam(as("newbie"), "members", "friend"), { role: "member", pending: true, code: "GOODCODE" }));
});
test("a stranger can't take over the family by saying they own it", async () => {
  await assertFails(setDoc(fam(as("stranger")), { name: "Mine", owner: "stranger" }));
});

/* ---------- someone waiting to be approved ---------- */
test("someone waiting can see their own member record", async () => {
  await assertSucceeds(getDoc(fam(as("pat"), "members", "pat")));
});
test("someone waiting can't read the family's data, key or photos", async () => {
  const db = as("pat");
  await assertFails(getDoc(fam(db, "data", "state")));
  await assertFails(getDoc(fam(db, "vault", "key")));
  await assertFails(getDoc(fam(db, "pics", "p1")));
});
test("someone waiting can't approve themselves", async () => {
  await assertFails(updateDoc(fam(as("pat"), "members", "pat"), { pending: false }));
});

/* ---------- family members ---------- */
test("a member can read and write the family's data", async () => {
  const db = as("amy");
  await assertSucceeds(getDoc(fam(db, "data", "state")));
  await assertSucceeds(setDoc(fam(db, "data", "state"), { j: "{\"shop\":[]}" }));
});
test("a member can approve someone waiting", async () => {
  await assertSucceeds(updateDoc(fam(as("amy"), "members", "pat"), { pending: false }));
});
test("approving can't change anything else about them", async () => {
  await assertFails(updateDoc(fam(as("amy"), "members", "pat"), { pending: false, role: "owner" }));
});
test("a member can't hand the family to someone else", async () => {
  await assertFails(updateDoc(fam(as("amy")), { owner: "amy" }));
});
test("only the owner can delete the family", async () => {
  await assertFails(deleteDoc(fam(as("amy"))));
  await assertSucceeds(deleteDoc(fam(as("stephen"))));
});
test("a member can't remove another approved member, but the owner can", async () => {
  await assertFails(deleteDoc(fam(as("amy"), "members", "stephen")));
  await assertSucceeds(deleteDoc(fam(as("stephen"), "members", "amy")));
});
test("a member can turn down someone waiting", async () => {
  await assertSucceeds(deleteDoc(fam(as("amy"), "members", "pat")));
});

/* ---------- invites ---------- */
test("a member can make an invite that lasts a week", async () => {
  await assertSucceeds(setDoc(doc(as("amy"), "invites", "NEWCODE1"), { fid: FID, exp: days(7) }));
});
test("an invite can't last longer than 8 days", async () => {
  await assertFails(setDoc(doc(as("amy"), "invites", "NEWCODE2"), { fid: FID, exp: days(30) }));
});
test("a stranger can't make invites for the family", async () => {
  await assertFails(setDoc(doc(as("stranger"), "invites", "NEWCODE3"), { fid: FID, exp: days(7) }));
});
test("someone waiting can't make invites", async () => {
  await assertFails(setDoc(doc(as("pat"), "invites", "NEWCODE4"), { fid: FID, exp: days(7) }));
});

/* ---------- grandparents ---------- */
test("a grandparent can read their own copy but not another one", async () => {
  const db = as("gran");
  await assertSucceeds(getDoc(fam(db, "shared", "g1")));
  await assertFails(getDoc(fam(db, "shared", "g2")));
});
test("a grandparent can't read the family's data, key or members", async () => {
  const db = as("gran");
  await assertFails(getDoc(fam(db, "data", "state")));
  await assertFails(getDoc(fam(db, "vault", "key")));
  await assertFails(getDoc(fam(db, "members", "amy")));
});
test("a grandparent can't change what they're allowed to see", async () => {
  await assertFails(setDoc(fam(as("gran"), "shared", "g1"), { ev: ["everything"] }));
});
test("a grandparent can only write the allowed fields to their own box", async () => {
  const db = as("gran");
  await assertSucceeds(setDoc(fam(db, "guestbox", "gran"), { gid: "g1", msgs: [], at: 1 }));
  await assertFails(setDoc(fam(db, "guestbox", "gran"), { gid: "g1", msgs: [], at: 1, sneaky: true }));
  await assertFails(setDoc(fam(db, "guestbox", "amy"), { gid: "g1", msgs: [], at: 1 }));
});
test("a grandparent's box can't hold more than 60 messages", async () => {
  await assertFails(setDoc(fam(as("gran"), "guestbox", "gran"), { gid: "g1", msgs: Array(61).fill({ t: "hi" }), at: 1 }));
});
test("photos have a size limit", async () => {
  const db = as("gran");
  await assertSucceeds(setDoc(fam(db, "gpics", "gp2"), { d: "x".repeat(1000), at: 1 }));
  await assertFails(setDoc(fam(db, "gpics", "gp3"), { d: "x".repeat(900001), at: 1 }));
});
test("a grandparent invite only lets you in to the copy it was made for", async () => {
  const db = as("grandad");
  await assertFails(setDoc(fam(db, "guests", "grandad"), { gid: "g1", code: "GRANCOD2" }));
  await assertSucceeds(setDoc(fam(db, "guests", "grandad"), { gid: "g2", code: "GRANCOD2" }));
});

/* ---------- AI allowance ---------- */
test("the AI counter can only go up by one, and only your own", async () => {
  const db = as("amy");
  await assertSucceeds(setDoc(doc(db, "usage", "amy_2026-12-30"), { n: 4 }));
  await assertFails(setDoc(doc(db, "usage", "amy_2026-12-30"), { n: 1 }));
  await assertFails(setDoc(doc(db, "usage", "amy_2026-12-30"), { n: 9 }));
  await assertFails(setDoc(doc(db, "usage", "stephen_2026-12-30"), { n: 1 }));
});

/* ---------- your own account ---------- */
test("you can only read your own account record", async () => {
  await assertSucceeds(setDoc(doc(as("amy"), "users", "amy"), { fid: FID }));
  await assertFails(getDoc(doc(as("stranger"), "users", "amy")));
});

/* ---------- private Study planner ---------- */
test("only you can read or write your own study planner", async () => {
  await assertSucceeds(setDoc(doc(as("amy"), "users", "amy", "private", "study"), { mods: [], items: [], at: 1 }));
  await assertSucceeds(getDoc(doc(as("amy"), "users", "amy", "private", "study")));
  await assertFails(getDoc(doc(as("stephen"), "users", "amy", "private", "study")));
  await assertFails(setDoc(doc(as("stephen"), "users", "amy", "private", "study"), { mods: [], items: [] }));
  await assertFails(getDoc(doc(nobody(), "users", "amy", "private", "study")));
});
test("only the study planner can be stored privately", async () => {
  await assertFails(setDoc(doc(as("amy"), "users", "amy", "private", "other"), { a: 1 }));
});

/* ---------- babysitter links ---------- */
const sitDoc = (exp, extra = {}) => ({ fid: FID, exp, iv: "a", ct: "b", at: 1, ...extra });
test("anyone with a babysitter link can open it while it lasts, even without signing in", async () => {
  await assertSucceeds(getDoc(doc(nobody(), "sitters", "LIVELINK0000000001")));
});
test("an expired babysitter link can't be opened", async () => {
  await assertFails(getDoc(doc(nobody(), "sitters", "OLDLINK00000000001")));
});
test("a member can make a babysitter link for up to a week", async () => {
  await assertSucceeds(setDoc(doc(as("amy"), "sitters", "NEWLINK00000000001"), sitDoc(days(7))));
  await assertFails(setDoc(doc(as("amy"), "sitters", "NEWLINK00000000002"), sitDoc(days(30))));
});
test("a stranger, someone waiting or a grandparent can't make a babysitter link", async () => {
  await assertFails(setDoc(doc(as("stranger"), "sitters", "BADLINK00000000001"), sitDoc(days(1))));
  await assertFails(setDoc(doc(as("pat"), "sitters", "BADLINK00000000002"), sitDoc(days(1))));
  await assertFails(setDoc(doc(as("gran"), "sitters", "BADLINK00000000003"), sitDoc(days(1))));
});
test("a babysitter link can't carry extra fields", async () => {
  await assertFails(setDoc(doc(as("amy"), "sitters", "BADLINK00000000004"), sitDoc(days(1), { wifi: "plain text" })));
});
test("only family members can stop a babysitter link", async () => {
  await assertFails(deleteDoc(doc(as("stranger"), "sitters", "LIVELINK0000000001")));
  await assertSucceeds(deleteDoc(doc(as("amy"), "sitters", "LIVELINK0000000001")));
});
test("nobody can list all the babysitter links", async () => {
  const { collection, getDocs } = await import("firebase/firestore");
  await assertFails(getDocs(collection(nobody(), "sitters")));
});

/* ---------- a student sharing term dates with the family; leaving and handing over a space ---------- */
const awayDoc = extra => Object.assign({ n: "Amy", c: "#6c6cff", terms: [], items: [], ci: null, at: 1 }, extra || {});
test("a member can share their own term dates and the family can read them", async () => {
  await assertSucceeds(setDoc(fam(as("amy"), "away", "amy"), awayDoc()));
  await assertSucceeds(getDoc(fam(as("stephen"), "away", "amy")));
});
test("nobody can write someone else's shared dates, and outsiders can't read them", async () => {
  await assertFails(setDoc(fam(as("stephen"), "away", "amy"), awayDoc()));
  await assertFails(setDoc(fam(as("stranger"), "away", "stranger"), awayDoc()));
  await assertFails(setDoc(fam(as("pat"), "away", "pat"), awayDoc()));
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), "families", FID, "away", "amy"), awayDoc()); });
  await assertFails(getDoc(fam(as("stranger"), "away", "amy")));
  await assertFails(getDoc(fam(as("gran"), "away", "amy")));
});
test("shared dates can't carry extra fields or too many items", async () => {
  await assertFails(setDoc(fam(as("amy"), "away", "amy"), awayDoc({ notes: "private" })));
  await assertFails(setDoc(fam(as("amy"), "away", "amy"), awayDoc({ items: Array.from({ length: 81 }, (_, i) => ({ id: "i" + i })) })));
});
test("the student or the owner can remove shared dates", async () => {
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), "families", FID, "away", "amy"), awayDoc()); });
  await assertSucceeds(deleteDoc(fam(as("stephen"), "away", "amy")));
});
test("a member can leave by removing their own membership", async () => {
  await assertSucceeds(deleteDoc(fam(as("amy"), "members", "amy")));
});
test("the owner can hand the space to an approved member, but not to someone waiting or a stranger", async () => {
  await assertFails(updateDoc(fam(as("stephen")), { owner: "pat" }));
  await assertFails(updateDoc(fam(as("stephen")), { owner: "stranger" }));
  await assertSucceeds(updateDoc(fam(as("stephen")), { owner: "amy" }));
});
test("a member who isn't the owner can't take the space over", async () => {
  await assertFails(updateDoc(fam(as("amy")), { owner: "amy" }));
});

// ---- Party invitations and replies ----
const rsvpDoc = (exp, more) => Object.assign({ fid: FID, exp, iv: "a", ct: "b", at: 1 }, more || {});
const reply = more => Object.assign({ iv: "a", ct: "b", tok: "secrettoken12345678", at: 1 }, more || {});
test("a family member can make an invitation; strangers and other families can't", async () => {
  await assertSucceeds(setDoc(doc(as("amy"), "rsvp", "PARTY000000000001"), rsvpDoc(days(30))));
  await assertFails(setDoc(doc(as("stranger"), "rsvp", "PARTY000000000002"), rsvpDoc(days(30))));
  await assertFails(setDoc(doc(as("pat"), "rsvp", "PARTY000000000003"), rsvpDoc(days(30))));
  await assertSucceeds(setDoc(doc(as("amy"), "rsvp", "PARTY000000000006"), rsvpDoc(days(300))));
  await assertFails(setDoc(doc(as("amy"), "rsvp", "PARTY000000000004"), rsvpDoc(days(500))));
  await assertFails(setDoc(doc(as("amy"), "rsvp", "PARTY000000000005"), rsvpDoc(days(30), { names: "x" })));
});
test("anyone with the link can read a live invitation and reply once, but not read replies", async () => {
  await env.withSecurityRulesDisabled(async c => { const db = c.firestore(); await setDoc(doc(db, "rsvp", "LIVEPARTY00000001"), rsvpDoc(days(10))); await setDoc(doc(db, "rsvp", "OLDPARTY000000001"), rsvpDoc(days(-1))); });
  await assertSucceeds(getDoc(doc(nobody(), "rsvp", "LIVEPARTY00000001")));
  await assertFails(getDoc(doc(nobody(), "rsvp", "OLDPARTY000000001")));
  await assertSucceeds(setDoc(doc(nobody(), "rsvp", "LIVEPARTY00000001", "r", "reply1"), reply()));
  await assertFails(setDoc(doc(nobody(), "rsvp", "OLDPARTY000000001", "r", "reply2"), reply()));
  await assertFails(setDoc(doc(nobody(), "rsvp", "LIVEPARTY00000001", "r", "reply3"), reply({ name: "plain text" })));
  await assertFails(getDoc(doc(nobody(), "rsvp", "LIVEPARTY00000001", "r", "reply1")));
  await assertFails(getDoc(doc(as("stranger"), "rsvp", "LIVEPARTY00000001", "r", "reply1")));
  await assertSucceeds(getDoc(doc(as("amy"), "rsvp", "LIVEPARTY00000001", "r", "reply1")));
});
test("only the person who replied can change their reply, and the family can delete replies", async () => {
  await env.withSecurityRulesDisabled(async c => { const db = c.firestore(); await setDoc(doc(db, "rsvp", "LIVEPARTY00000001"), rsvpDoc(days(10))); await setDoc(doc(db, "rsvp", "LIVEPARTY00000001", "r", "reply1"), reply()); });
  await assertSucceeds(setDoc(doc(nobody(), "rsvp", "LIVEPARTY00000001", "r", "reply1"), reply({ ct: "changed" })));
  await assertFails(setDoc(doc(nobody(), "rsvp", "LIVEPARTY00000001", "r", "reply1"), reply({ tok: "someoneelsetoken1234" })));
  await assertSucceeds(deleteDoc(doc(as("stephen"), "rsvp", "LIVEPARTY00000001", "r", "reply1")));
  await assertSucceeds(deleteDoc(doc(as("stephen"), "rsvp", "LIVEPARTY00000001")));
});

test("the family's own picture goes with a live invitation, and only the family can add it", async () => {
  await env.withSecurityRulesDisabled(async c => { const db = c.firestore(); await setDoc(doc(db, "rsvp", "LIVEPARTY00000002"), rsvpDoc(days(10))); await setDoc(doc(db, "rsvp", "OLDPARTY000000002"), rsvpDoc(days(-1))); });
  const pic = more => Object.assign({ iv: "a", ct: "b", at: 1 }, more || {});
  await assertSucceeds(setDoc(doc(as("amy"), "rsvp", "LIVEPARTY00000002", "p", "img"), pic()));
  await assertFails(setDoc(doc(as("stranger"), "rsvp", "LIVEPARTY00000002", "p", "img"), pic()));
  await assertFails(setDoc(doc(nobody(), "rsvp", "LIVEPARTY00000002", "p", "img"), pic()));
  await assertFails(setDoc(doc(as("amy"), "rsvp", "LIVEPARTY00000002", "p", "other"), pic()));
  await assertFails(setDoc(doc(as("amy"), "rsvp", "LIVEPARTY00000002", "p", "img"), pic({ name: "plain text" })));
  await assertSucceeds(getDoc(doc(nobody(), "rsvp", "LIVEPARTY00000002", "p", "img")));
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), "rsvp", "OLDPARTY000000002", "p", "img"), pic()); });
  await assertFails(getDoc(doc(nobody(), "rsvp", "OLDPARTY000000002", "p", "img")));
  await assertSucceeds(deleteDoc(doc(as("amy"), "rsvp", "LIVEPARTY00000002", "p", "img")));
});
