import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createSnapshot } from "./lib/integrity.mjs";

const transitions = {
  "INPUT:pending": [
    "ARCHITECT:running"
  ],
  "ARCHITECT:running": [
    "ARCHITECT:pending",
    "ARCHITECT:blocked",
    "ARCHITECT:failed"
  ],
  "ARCHITECT:pending": [
    "BUILDER:running"
  ],
  "BUILDER:running": [
    "BUILDER:pending",
    "BUILDER:failed"
  ],
  "BUILDER:pending": [
    "CODE:running"
  ],
  "CODE:running": [
    "CODE:pending",
    "CODE:blocked",
    "CODE:failed"
  ],
  "CODE:pending": [
    "SECURITY:running"
  ],
  "SECURITY:running": [
    "SECURITY:pending",
    "SECURITY:blocked",
    "SECURITY:failed"
  ],
  "SECURITY:blocked": [
    "CODE:running"
  ],
  "SECURITY:pending": [
    "UI_UX:running"
  ],
  "UI_UX:running": [
    "UI_UX:pending",
    "UI_UX:blocked",
    "UI_UX:failed"
  ],
  "UI_UX:pending": [
    "QA:running"
  ],
  "QA:running": [
    "QA:pending",
    "QA:blocked",
    "QA:failed"
  ]
};

try {
  const [taskId, newStage, newStatus] = process.argv.slice(2);

  if (!taskId || !newStage || !newStatus) {
    throw new Error(
      "Uso: update-task.mjs <task_id> <stage> <status>"
    );
  }

  if (!/^SF-\d{8}-[a-f0-9-]{12}$/.test(taskId)) {
    throw new Error("Identificador de tarea invalido.");
  }

  const projectRoot = execFileSync(
    "git",
    ["rev-parse", "--show-toplevel"],
    { encoding: "utf8" }
  ).trim();

  const taskDir = path.join(
    projectRoot,
    ".factory",
    "tasks",
    taskId
  );

  const taskFile = path.join(taskDir, "task.json");

  const task = JSON.parse(
    fs.readFileSync(taskFile, "utf8")
  );

  if (
    task.schema_version !== 1 ||
    task.task_id !== taskId
  ) {
    throw new Error("Archivo de tarea invalido.");
  }

  const current = `${task.stage}:${task.status}`;
  const next = `${newStage}:${newStatus}`;

  if (!transitions[current]?.includes(next)) {
    throw new Error(
      `Transicion no permitida: ${current} -> ${next}`
    );
  }

  if (
    (
      newStage === "ARCHITECT" &&
      ["pending", "blocked"].includes(newStatus)
    ) ||
    (
      newStage === "BUILDER" &&
      newStatus === "running"
    )
  ) {

    const planFile = path.join(taskDir, "plan.md");

    if (!fs.existsSync(planFile)) {
      throw new Error("No existe plan.md.");
    }

    const plan = fs.readFileSync(planFile, "utf8");

    const requiredSections = [
      "Estado",
      "Objetivo",
      "Contexto del proyecto",
      "Requisitos funcionales",
      "Requisitos no funcionales",
      "Alcance",
      "Fuera de alcance",
      "Archivos afectados",
      "Especialistas necesarios",
      "Plan de implementacion",
      "Estrategia de pruebas",
      "Criterios de aceptacion",
      "Riesgos preliminares",
      "Supuestos y bloqueos"
    ];

    const headings = plan
      .split(/\r?\n/)
      .filter(line => line.startsWith("## "))
      .map(line => line.slice(3).trim());

    for (const section of requiredSections) {
      if (!headings.includes(section)) {
        throw new Error(
          `Falta una seccion del plan: ${section}`
        );
      }
    }

    const specialistLines = [];
    let insideSpecialists = false;

    for (const line of plan.split(/\r?\n/)) {
      if (line.trim() === "## Especialistas necesarios") {
        insideSpecialists = true;
        continue;
      }

      if (insideSpecialists && line.startsWith("## ")) {
        break;
      }

      if (insideSpecialists) {
        specialistLines.push(line);
      }
    }

    const uiFlags = specialistLines.filter(
      line => /^\s*UI_UX_REQUIRED:/.test(line)
    );

    if (
      uiFlags.length !== 1 ||
      !/^UI_UX_REQUIRED: (true|false)$/.test(
        uiFlags[0].trim()
      )
    ) {
      throw new Error(
        "Clasificacion UI_UX_REQUIRED invalida."
      );
    }

    const planStatus = plan.match(
      /^## Estado[ \t]*\r?\n\s*(READY|BLOCKED)[ \t]*$/m
    )?.[1];

    const expected = newStatus === "blocked"
      ? "BLOCKED"
      : "READY";

    if (planStatus !== expected) {
      throw new Error("El estado del plan no coincide.");
    }
  }

  if (
    newStage === "BUILDER" &&
    newStatus === "pending"
  ) {
    const expectedBranch = `factory/${taskId}`;
    const buildFile = path.join(taskDir, "build.json");

    const build = JSON.parse(
      fs.readFileSync(buildFile, "utf8")
    );

    const currentBranch = execFileSync(
      "git",
      ["branch", "--show-current"],
      { encoding: "utf8", cwd: projectRoot }
    ).trim();

    const currentCommit = execFileSync(
      "git",
      ["rev-parse", "HEAD"],
      { encoding: "utf8", cwd: projectRoot }
    ).trim();

    const changes = execFileSync(
      "git",
      ["status", "--porcelain"],
      { encoding: "utf8", cwd: projectRoot }
    ).trim();

    if (
      build.task_id !== taskId ||
      build.branch !== expectedBranch ||
      build.base_commit !== task.base_commit ||
      build.status !== "prepared" ||
      currentBranch !== expectedBranch ||
      currentCommit !== task.base_commit ||
      changes
    ) {
      throw new Error(
        "El entorno de BUILDER no es valido."
      );
    }

    task.branch = expectedBranch;
  }

  if (
    newStage === "CODE" &&
    ["running", "pending"].includes(newStatus)
  ) {
    const expectedBranch = `factory/${taskId}`;

    const build = JSON.parse(
      fs.readFileSync(
        path.join(taskDir, "build.json"),
        "utf8"
      )
    );

    const currentBranch = execFileSync(
      "git",
      ["branch", "--show-current"],
      { encoding: "utf8", cwd: projectRoot }
    ).trim();

    const currentCommit = execFileSync(
      "git",
      ["rev-parse", "HEAD"],
      { encoding: "utf8", cwd: projectRoot }
    ).trim();

    const mainCommit = execFileSync(
      "git",
      ["rev-parse", "main"],
      { encoding: "utf8", cwd: projectRoot }
    ).trim();

    if (
      task.branch !== expectedBranch ||
      build.task_id !== taskId ||
      build.branch !== expectedBranch ||
      build.base_commit !== task.base_commit ||
      build.status !== "prepared" ||
      currentBranch !== expectedBranch ||
      currentCommit !== task.base_commit ||
      mainCommit !== task.base_commit
    ) {
      throw new Error(
        "El entorno de CODE no es valido."
      );
    }

    if (newStatus === "running") {
      if (
        task.stage === "SECURITY" &&
        task.status === "blocked"
      ) {
        const remediation = JSON.parse(
          fs.readFileSync(
            path.join(taskDir, "remediation.json"),
            "utf8"
          )
        );

        const fixPlan = JSON.parse(
          fs.readFileSync(
            path.join(taskDir, "fix-plan.json"),
            "utf8"
          )
        );

        if (
          remediation.task_id !== taskId ||
          remediation.status !== "authorized" ||
          !Number.isInteger(remediation.retries_used) ||
          remediation.retries_used < 1 ||
          remediation.retries_used > 2 ||
          fixPlan.task_id !== taskId ||
          fixPlan.attempt !== remediation.retries_used ||
          fixPlan.previous_fingerprint !==
          remediation.previous_fingerprint
        ) {
          throw new Error(
            "Correccion no autorizada."
          );
        }

        const previousAttempt = String(
          remediation.retries_used - 1
        ).padStart(3, "0");

        const previousSecurity = JSON.parse(
          fs.readFileSync(
            path.join(
              taskDir,
              "attempts",
              previousAttempt,
              "security.json"
            ),
            "utf8"
          )
        );

        if (
          previousSecurity.task_id !== taskId ||
          previousSecurity.decision !== "BLOCK" ||
          previousSecurity.integrity?.passed !== true ||
          previousSecurity.integrity?.after !==
          remediation.previous_fingerprint
        ) {
          throw new Error(
            "No existe una auditoria valida para corregir."
          );
        }

        task.attempt = remediation.retries_used;

      } else {
        const changes = execFileSync(
          "git",
          ["status", "--porcelain"],
          { encoding: "utf8", cwd: projectRoot }
        ).trim();

        if (changes) {
          throw new Error(
            "CODE debe comenzar con el repositorio limpio."
          );
        }

        task.attempt = 0;
      }
    }

    if (newStatus === "pending") {
      const report = JSON.parse(
        fs.readFileSync(
          path.join(taskDir, "code.json"),
          "utf8"
        )
      );

      if (
        report.task_id !== taskId ||
        report.status !== "IMPLEMENTED" ||
        report.validation?.passed !== true
      ) {
        throw new Error(
          "El resultado de CODE no es valido."
        );
      }
    }
  }

  if (
    newStage === "SECURITY" &&
    ["running", "pending"].includes(newStatus)
  ) {
    const code = JSON.parse(
      fs.readFileSync(
        path.join(taskDir, "code.json"),
        "utf8"
      )
    );

    const currentBranch = execFileSync(
      "git",
      ["branch", "--show-current"],
      { encoding: "utf8", cwd: projectRoot }
    ).trim();

    const head = execFileSync(
      "git",
      ["rev-parse", "HEAD"],
      { encoding: "utf8", cwd: projectRoot }
    ).trim();

    const main = execFileSync(
      "git",
      ["rev-parse", "main"],
      { encoding: "utf8", cwd: projectRoot }
    ).trim();

    if (
      code.task_id !== taskId ||
      code.status !== "IMPLEMENTED" ||
      code.outcome !== "pending" ||
      code.validation?.passed !== true ||
      task.branch !== `factory/${taskId}` ||
      currentBranch !== task.branch ||
      head !== task.base_commit ||
      main !== task.base_commit
    ) {
      throw new Error(
        "El entorno de SECURITY no es valido."
      );
    }

    if (newStatus === "pending") {
      const security = JSON.parse(
        fs.readFileSync(
          path.join(taskDir, "security.json"),
          "utf8"
        )
      );

      if (
        security.task_id !== taskId ||
        security.decision !== "PASS" ||
        security.outcome !== "pending" ||
        security.integrity?.passed !== true
      ) {
        throw new Error(
          "SECURITY no ha superado las validaciones."
        );
      }
    }
  }

  if (
    newStage === "UI_UX" &&
    ["running", "pending"].includes(newStatus)
  ) {
    const security = JSON.parse(
      fs.readFileSync(
        path.join(taskDir, "security.json"),
        "utf8"
      )
    );

    const code = JSON.parse(
      fs.readFileSync(
        path.join(taskDir, "code.json"),
        "utf8"
      )
    );

    const current = createSnapshot(projectRoot);
    const attempt = task.attempt ?? 0;

    if (
      security.task_id !== taskId ||
      code.task_id !== taskId ||
      security.decision !== "PASS" ||
      security.outcome !== "pending" ||
      security.integrity?.passed !== true ||
      code.validation?.passed !== true ||
      code.attempt !== attempt ||
      security.attempt !== attempt ||
      current.branch !== task.branch ||
      current.head !== task.base_commit ||
      current.main !== task.base_commit ||
      current.fingerprint !== security.integrity.after ||
      current.fingerprint !== code.validation.fingerprint
    ) {
      throw new Error(
        "El entorno de UI_UX no es valido."
      );
    }

    if (newStatus === "pending") {
      const ux = JSON.parse(
        fs.readFileSync(
          path.join(taskDir, "ui-ux.json"),
          "utf8"
        )
      );

      if (
        ux.task_id !== taskId ||
        ux.attempt !== attempt ||
        ux.outcome !== "pending" ||
        ux.integrity?.passed !== true ||
        ux.integrity?.after !== current.fingerprint ||
        !["PASS", "SKIPPED"].includes(ux.decision) ||
        typeof ux.required !== "boolean" ||
        (ux.required && ux.decision !== "PASS") ||
        (!ux.required && ux.decision !== "SKIPPED")
      ) {
        throw new Error(
          "UI_UX no ha superado las validaciones."
        );
      }
    }
  }

  if (
    newStage === "QA" &&
    ["running", "pending"].includes(newStatus)
  ) {
    const code = JSON.parse(
      fs.readFileSync(
        path.join(taskDir, "code.json"),
        "utf8"
      )
    );

    const security = JSON.parse(
      fs.readFileSync(
        path.join(taskDir, "security.json"),
        "utf8"
      )
    );

    const ux = JSON.parse(
      fs.readFileSync(
        path.join(taskDir, "ui-ux.json"),
        "utf8"
      )
    );

    const current = createSnapshot(projectRoot);
    const attempt = task.attempt ?? 0;

    if (
      code.task_id !== taskId ||
      security.task_id !== taskId ||
      ux.task_id !== taskId ||
      code.attempt !== attempt ||
      security.attempt !== attempt ||
      ux.attempt !== attempt ||
      code.outcome !== "pending" ||
      code.validation?.passed !== true ||
      security.decision !== "PASS" ||
      security.integrity?.passed !== true ||
      !["PASS", "SKIPPED"].includes(ux.decision) ||
      ux.integrity?.passed !== true ||
      ux.outcome !== "pending" ||
      current.branch !== task.branch ||
      current.head !== task.base_commit ||
      current.main !== task.base_commit ||
      current.fingerprint !== code.validation.fingerprint ||
      current.fingerprint !== security.integrity.after ||
      current.fingerprint !== ux.integrity.after
    ) {
      throw new Error(
        "El entorno de QA no es valido."
      );
    }

    if (newStatus === "pending") {
      const qa = JSON.parse(
        fs.readFileSync(
          path.join(taskDir, "qa.json"),
          "utf8"
        )
      );

      if (
        qa.task_id !== taskId ||
        qa.attempt !== attempt ||
        qa.decision !== "PASS" ||
        qa.outcome !== "pending" ||
        qa.execution_passed !== true ||
        qa.integrity?.passed !== true ||
        qa.integrity?.after !== current.fingerprint
      ) {
        throw new Error(
          "QA no ha superado las validaciones."
        );
      }
    }
  }

  task.stage = newStage;
  task.status = newStatus;
  task.updated_at = new Date().toISOString();

  const temporaryFile =
    `${taskFile}.${randomUUID()}.tmp`;

  fs.writeFileSync(
    temporaryFile,
    JSON.stringify(task, null, 2) + "\n",
    { flag: "wx" }
  );

  fs.renameSync(temporaryFile, taskFile);

  console.log(JSON.stringify({
    success: true,
    transition: {
      from: current,
      to: next
    },
    task
  }, null, 2));

} catch (error) {
  console.error(JSON.stringify({
    success: false,
    error: error.message
  }, null, 2));

  process.exitCode = 1;
}
