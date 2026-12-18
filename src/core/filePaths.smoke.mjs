import assert from "node:assert/strict";
import { resolveFileToolPath, ASO_FILES_DIR } from "./filePaths.ts";

const path = (raw, fallback) => {
  const r = resolveFileToolPath(raw, fallback);
  assert.equal(r.error, undefined, `unexpected error for ${raw}: ${r.error}`);
  return r.path;
};

assert.equal(ASO_FILES_DIR, "/storage/emulated/0/Aso/files");
assert.equal(path("note.md"), "/storage/emulated/0/Aso/files/note.md");
assert.equal(path("sub/note.md"), "/storage/emulated/0/Aso/files/sub/note.md");
assert.equal(path(""), "/storage/emulated/0/Aso/files");
assert.equal(path("files/note.md"), "/storage/emulated/0/Aso/files/note.md");
assert.equal(path("projects/demo/a.ts"), "/storage/emulated/0/Aso/projects/demo/a.ts");
assert.equal(path("Download/aso/a.md"), "/storage/emulated/0/Download/aso/a.md");
assert.equal(path("Documents/a.txt"), "/storage/emulated/0/Documents/a.txt");
assert.equal(path("/storage/emulated/0/Download/custom/a.md"), "/storage/emulated/0/Download/custom/a.md");
assert.equal(path("~/Pictures/a.png"), "/storage/emulated/0/Pictures/a.png");

assert.match(resolveFileToolPath("/data/data/x").error ?? "", /системный/);
assert.match(resolveFileToolPath("/system/bin/sh").error ?? "", /системный/);
assert.match(resolveFileToolPath("/proc/self/maps").error ?? "", /системный/);
assert.match(resolveFileToolPath("/dev/null").error ?? "", /системный/);
assert.match(resolveFileToolPath("/sys/class").error ?? "", /системный/);
assert.match(resolveFileToolPath("files/../../../../../../../data/x").error ?? "", /системный/);
assert.match(resolveFileToolPath('bad"path').error ?? "", /недопустимые/);

console.log("ok: filePaths");
