import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

export function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }).trimEnd();
}

export function sha256(data) {
  return createHash("sha256")
    .update(data)
    .digest("hex");
}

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
