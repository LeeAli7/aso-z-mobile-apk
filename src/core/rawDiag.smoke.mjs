import assert from "node:assert/strict";
import { rawCodePointLines } from "./rawDiag.ts";

const sample = "Ответ: 12 пм, энергия 5 эВ\u00a0и ещё 3 эВ.";
const lines = rawCodePointLines(sample, "content");
assert.equal(lines.length, 3, `expected 3 lines, got ${lines.length}`);
assert.match(lines[0], /«пм» #1 @cp\d+/);
assert.match(lines[0], /U\+043F/);
assert.match(lines[0], /U\+043C/);
assert.match(lines[1], /«эВ» #1/);
assert.match(lines[2], /«эВ» #2/);
assert.match(lines[2], /U\+00A0/);
assert.deepEqual(rawCodePointLines("без совпадений", "content"), []);
// Не режет суррогатную пару и ограничивает число совпадений.
const many = Array.from({ length: 20 }, () => "пм").join(" ");
assert.equal(rawCodePointLines(many, "x").length, 12);
const emoji = "😀 пм 😀";
const eLines = rawCodePointLines(emoji, "emoji");
assert.match(eLines[0], /U\+1F600/);
console.log("ok: rawDiag");
