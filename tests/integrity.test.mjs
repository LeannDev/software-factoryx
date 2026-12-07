import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  createSnapshot,
  normalizeReviewedFiles,
  sha256
} from "../scripts/lib/integrity.mjs";
import { useRepo } from "./helpers/factory.mjs";

test("createSnapshot: repositorio limpio no tiene archivos", t => {
  const repo = useRepo(t);
  const snapshot = createSnapshot(repo.root);

  assert.deepEqual(snapshot.files, []);
  assert.equal(snapshot.branch, "main");
  assert.equal(snapshot.head, snapshot.main);
  assert.match(snapshot.fingerprint, /^[a-f0-9]{64}$/);
});

test("createSnapshot: incluye modificados y no rastreados, ordenados", t => {
  const repo = useRepo(t);
  repo.write("README.md", "cambio\n");
  repo.write("src/b.mjs", "b\n");
  repo.write("src/a.mjs", "a\n");

  const snapshot = createSnapshot(repo.root);

  assert.deepEqual(
    snapshot.files.map(item => [item.status, item.file]),
    [
      [" M", "README.md"],
      ["??", "src/a.mjs"],
      ["??", "src/b.mjs"]
    ]
  );

  assert.equal(snapshot.files[1].sha256, sha256("a\n"));
});

test("createSnapshot: el fingerprint cambia con el contenido", t => {
  const repo = useRepo(t);
  repo.write("src/a.mjs", "a\n");
  const first = createSnapshot(repo.root).fingerprint;

  repo.write("src/a.mjs", "b\n");
  const second = createSnapshot(repo.root).fingerprint;

  assert.notEqual(first, second);
  assert.equal(second, createSnapshot(repo.root).fingerprint);
});

test("createSnapshot: rechaza cambios en el indice", t => {
  const repo = useRepo(t);
  repo.write("src/a.mjs", "a\n");
  repo.git(["add", "src/a.mjs"]);

  assert.throws(
    () => createSnapshot(repo.root),
    /Cambio no permitido en indice Git: src\/a.mjs/
  );
});

test("createSnapshot: rechaza archivos eliminados", t => {
  const repo = useRepo(t);
  fs.unlinkSync(repo.path("README.md"));

  assert.throws(
    () => createSnapshot(repo.root),
    /Archivo eliminado: README.md/
  );
});

test("createSnapshot: rechaza enlaces simbolicos", t => {
  const repo = useRepo(t);
  fs.symlinkSync("README.md", repo.path("link.md"));

  assert.throws(
    () => createSnapshot(repo.root),
    /Tipo de archivo no permitido: link.md/
  );
});

test("normalizeReviewedFiles: normaliza rutas y rechaza las externas", t => {
  const repo = useRepo(t);
  const root = repo.root;

  const result = normalizeReviewedFiles(root, [
    path.join(root, "src/a.mjs"),
    "tests/a.test.mjs",
    "./src/a.mjs",
    "src/../src/b.mjs",
    "/etc/passwd",
    "../otro/x.mjs",
    root,
    "src/../../x"
  ]);

  assert.deepEqual(result.files, [
    "src/a.mjs",
    "src/b.mjs",
    "tests/a.test.mjs"
  ]);

  assert.deepEqual(result.rejected, [
    "/etc/passwd",
    "../otro/x.mjs",
    root,
    "src/../../x"
  ]);
});

test("normalizeReviewedFiles: acepta la ruta sin resolver symlinks", t => {
  const repo = useRepo(t);
  const link = `${repo.root}-link`;
  fs.symlinkSync(repo.root, link);
  t.after(() => fs.unlinkSync(link));

  const result = normalizeReviewedFiles(link, [
    path.join(repo.root, "src/a.mjs"),
    path.join(link, "src/b.mjs")
  ]);

  assert.deepEqual(result.files, ["src/a.mjs", "src/b.mjs"]);
  assert.deepEqual(result.rejected, []);
});
