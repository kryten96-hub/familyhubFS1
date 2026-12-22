// Checks the sync merge inside index.html. Run with: node tests/merge.test.js
const fs = require("fs"), path = require("path"), assert = require("assert");
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const start = html.indexOf("const mJ = v =>"), end = html.indexOf("/* Only the parts of the family data");
const merge3 = new Function(html.slice(start, end) + "\nreturn merge3;")();
const base = [{ id: "a", t: "Milk" }, { id: "b", t: "Eggs" }];
assert.deepStrictEqual(merge3(base, [...base, { id: "c" }], [...base, { id: "d" }]).map(x => x.id), ["a", "b", "c", "d"], "both phones add");
assert.deepStrictEqual(merge3(base, [{ id: "a", t: "Milk", d: 1 }, base[1]], [base[0]]).map(x => x.id), ["a"], "I tick, they delete");
assert.deepStrictEqual(merge3(base, [base[1]], [...base, { id: "d" }]).map(x => x.id), ["b", "d"], "I delete, they add");
assert.deepStrictEqual(merge3(base, [{ id: "a", t: "Oat milk" }, base[1]], [base[1]]).map(x => x.t), ["Oat milk", "Eggs"], "they delete what I edited");
assert.deepStrictEqual(merge3({}, { mon: { t: "Pie" } }, { tue: { t: "Curry" } }), { mon: { t: "Pie" }, tue: { t: "Curry" } }, "meals on different days");
assert.deepStrictEqual(merge3(base, base, [{ id: "z" }]), [{ id: "z" }], "unchanged here: take theirs");
console.log("Sync merge: all checks passed");
