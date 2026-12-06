import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

try {
  const taskId = process.argv[2];

  if (!taskId || !/^SF-\d{8}-[a-f0-9-]{12}$/.test(taskId)) {
    throw new Error("Identificador de tarea invalido.");
  }

  const scriptsDir = path.dirname(
    fileURLToPath(import.meta.url)
  );

  const projectRoot = execFileSync(
    "git",
    ["rev-parse", "--show-toplevel"],
    { encoding: "utf8" }
  ).trim();

  process.chdir(projectRoot);

  const taskDir = path.join(
    projectRoot,
    ".factory",
    "tasks",
    taskId
  );

  const task = JSON.parse(
    fs.readFileSync(
      path.join(taskDir, "task.json"),
      "utf8"
    )
  );

  if (
    task.task_id !== taskId ||
    task.stage !== "CODE" ||
    task.status !== "running"
  ) {
    throw new Error("La tarea no esta en CODE/running.");
  }

  function updateTask(status) {
    return JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.join(scriptsDir, "update-task.mjs"),
          taskId,
          "CODE",
          status
        ],
        { encoding: "utf8" }
      )
    );
  }

  const report = JSON.parse(
    fs.readFileSync(
      path.join(taskDir, "code-report.json"),
      "utf8"
    )
  );

  const validStatuses = [
    "IMPLEMENTED",
    "BLOCKED",
    "FAILED"
  ];

  if (!validStatuses.includes(report.status)) {
    throw new Error("Estado de CODE invalido.");
  }

  if (typeof report.summary !== "string") {
    throw new Error("Resumen de CODE invalido.");
  }

  const arrayFields = [
    "files_created",
    "files_modified",
    "files_deleted",
    "tests_created",
    "deviations",
    "warnings",
    "blockers"
  ];

  for (const field of arrayFields) {
    if (
      !Array.isArray(report[field]) ||
      !report[field].every(
        value => typeof value === "string"
      )
    ) {
      throw new Error(
        `Campo invalido en informe: ${field}`
      );
    }
  }

  if (report.tests_executed !== false) {
    throw new Error(
      "CODE no tiene permitido ejecutar pruebas."
    );
  }

  const validationProcess = spawnSync(
    process.execPath,
    [
      path.join(scriptsDir, "validate-code.mjs"),
      taskId
    ],
    { encoding: "utf8" }
  );

  let validation;

  try {
    validation = JSON.parse(
      validationProcess.stdout
    );
  } catch {
    validation = {
      passed: false,
      violations: [
        "No fue posible validar los cambios."
      ]
    };
  }

  const validationPassed =
    validationProcess.status === 0 &&
    validation.passed === true;

  let finalStatus;

  if (report.status === "FAILED") {
    finalStatus = "failed";
  } else if (report.status === "BLOCKED") {
    finalStatus = "blocked";
  } else if (!validationPassed) {
    finalStatus = "blocked";
  } else if (report.blockers.length > 0) {
    finalStatus = "blocked";
  } else {
    finalStatus = "pending";
  }

  const result = {
    attempt: task.attempt ?? 0,
    schema_version: 1,
    task_id: taskId,
    agent: "software-factory:code",
    configured_model: "sonnet",
    status: report.status,
    finalized_at: new Date().toISOString(),
    report,
    validation: {
      ...validation,
      passed: validationPassed
    },
    outcome: finalStatus
  };

  fs.writeFileSync(
    path.join(taskDir, "code.json"),
    JSON.stringify(result, null, 2) + "\n",
    { flag: "wx" }
  );

  const updated = updateTask(finalStatus);

  const buildFile = path.join(taskDir, "build.json");

  const build = JSON.parse(
    fs.readFileSync(buildFile, "utf8")
  );

  if (!build.specialists.includes("CODE")) {
    build.specialists.push("CODE");
  }

  build.results.push({
    specialist: "CODE",
    attempt: task.attempt ?? 0,
    outcome: finalStatus,
    report: "code.json",
    finished_at: new Date().toISOString()
  });

  fs.writeFileSync(
    buildFile,
    JSON.stringify(build, null, 2) + "\n"
  );

  console.log(JSON.stringify({
    success: finalStatus === "pending",
    task: updated.task,
    result
  }, null, 2));

  if (finalStatus !== "pending") {
    process.exitCode = 1;
  }

} catch (error) {
  console.error(JSON.stringify({
    success: false,
    error: error.message
  }, null, 2));

  process.exitCode = 1;
}
