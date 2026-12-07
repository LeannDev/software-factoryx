// @ts-check
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

/**
 * @typedef {object} SnapshotFile
 * @property {string} file Ruta relativa a la raiz, con "/".
 * @property {string} status Estado de git status --porcelain.
 * @property {number} mode Permisos (mode & 0o777).
 * @property {number} bytes
 * @property {string} sha256
 */

/**
 * @typedef {object} Snapshot
 * @property {string} branch
 * @property {string} head
 * @property {string} main
 * @property {SnapshotFile[]} files
 * @property {string} fingerprint
 */

/**
 * @param {string[]} args
 * @param {string} [cwd]
 * @returns {string} Salida sin espacios finales.
 */
export function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }).trimEnd();
}

/**
 * @param {string | Buffer} data
 * @returns {string}
 */
export function sha256(data) {
  return createHash("sha256")
    .update(data)
    .digest("hex");
}

/**
 * Fingerprint del working tree: rama, HEAD, main y cada archivo
 * modificado o sin seguimiento.
 *
 * @param {string} projectRoot
 * @returns {Snapshot}
 */
export function createSnapshot(projectRoot) {
  const root = fs.realpathSync(projectRoot);

  const raw = git([
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--no-renames"
  ], root);

  const entries = raw.split("\0").filter(Boolean);

  const files = entries.map(entry => {
    const status = entry.slice(0, 2);
    const file = entry.slice(3);

    if (status.includes("D")) {
      throw new Error(
        `Archivo eliminado: ${file}`
      );
    }

    if (status[0] !== " " && status !== "??") {
      throw new Error(
        `Cambio no permitido en indice Git: ${file}`
      );
    }

    const absolutePath = path.resolve(root, file);
    const stat = fs.lstatSync(absolutePath);

    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(
        `Tipo de archivo no permitido: ${file}`
      );
    }

    const realPath = fs.realpathSync(absolutePath);

    if (!realPath.startsWith(root + path.sep)) {
      throw new Error(
        `Archivo fuera del proyecto: ${file}`
      );
    }

    return {
      file,
      status,
      mode: stat.mode & 0o777,
      bytes: stat.size,
      sha256: sha256(fs.readFileSync(absolutePath))
    };
  });

  files.sort((a, b) =>
    a.file < b.file ? -1 :
    a.file > b.file ? 1 : 0
  );

  const snapshot = {
    branch: git([
      "branch",
      "--show-current"
    ], root),
    head: git([
      "rev-parse",
      "HEAD"
    ], root),
    main: git([
      "rev-parse",
      "main"
    ], root),
    files
  };

  return {
    ...snapshot,
    fingerprint: sha256(JSON.stringify(snapshot))
  };
}

// Normaliza las rutas declaradas por un agente en files_reviewed
// al formato del snapshot: relativas a la raiz del proyecto,
// con separador "/". Acepta rutas absolutas o relativas.
// Las rutas que quedan fuera del proyecto se rechazan
// y no cuentan como revisadas.
/**
 * @param {string} projectRoot
 * @param {string[]} files
 * @returns {{ files: string[], rejected: string[] }}
 */
export function normalizeReviewedFiles(projectRoot, files) {
  const bases = [...new Set([
    path.resolve(projectRoot),
    fs.realpathSync(projectRoot)
  ])];

  const normalized = new Set();
  const rejected = [];

  for (const file of files) {
    let relative = null;

    for (const base of bases) {
      const candidate = path.relative(
        base,
        path.resolve(base, file)
      );

      if (
        candidate !== "" &&
        candidate !== ".." &&
        !candidate.startsWith(".." + path.sep) &&
        !path.isAbsolute(candidate)
      ) {
        relative = candidate;
        break;
      }
    }

    if (relative === null) {
      rejected.push(file);
    } else {
      normalized.add(
        relative.split(path.sep).join("/")
      );
    }
  }

  return {
    files: [...normalized].sort(),
    rejected
  };
}
