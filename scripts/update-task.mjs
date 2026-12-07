import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createSnapshot, git } from "./lib/integrity.mjs";
import {
  assertTaskId,
  errorMessage,
  policyFile,
  printFailure,
  printResult,
  projectRoot as findProjectRoot,
  readJson,
  taskDirectory
} from "./lib/common.mjs";
import {
  findSectionProblem,
  parseAcceptanceCriteria,
  parseSections,
  readPlanStatus,
  readUiUxFlag
} from "./lib/plan.mjs";
import {
  REMEDIABLE_STAGES,
  STAGE_RESULT,
  attemptCount,
  isValidBlockedResult,
  isValidRemediationPolicy
} from "./lib/remediation.mjs";
import { isValidRiskPolicy } from "./lib/risk.mjs";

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
  // Autocorreccion: solo la autoriza remediation.mjs.
  "CODE:blocked": [
    "CODE:running",
    "RISK_ASSESSOR:running"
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
    "CODE:running",
    "RISK_ASSESSOR:running"
  ],
  "SECURITY:pending": [
    "UI_UX:running"
  ],
  "UI_UX:running": [
    "UI_UX:pending",
    "UI_UX:blocked",
    "UI_UX:failed"
  ],
  "UI_UX:blocked": [
    "CODE:running",
    "RISK_ASSESSOR:running"
  ],
  "UI_UX:pending": [
    "QA:running"
  ],
  "QA:running": [
    "QA:pending",
    "QA:blocked",
    "QA:failed"
  ],
  "QA:blocked": [
    "CODE:running",
    "RISK_ASSESSOR:running"
  ],
  "QA:pending": [
    "REVIEWER:running"
  ],
  "REVIEWER:running": [
    "REVIEWER:pending",
    "REVIEWER:blocked",
    "REVIEWER:failed"
  ],
  "REVIEWER:blocked": [
    "CODE:running",
    "RISK_ASSESSOR:running"
  ],
  "REVIEWER:pending": [
    "RISK_ASSESSOR:running"
  ],
  "RISK_ASSESSOR:running": [
    "RISK_ASSESSOR:pending",
    "RISK_ASSESSOR:awaiting_approval",
    "RISK_ASSESSOR:failed"
  ],
  // Decision humana registrada por decide.mjs. CODE:running es la
  // devolucion con indicaciones.
  "RISK_ASSESSOR:awaiting_approval": [
    "RISK_ASSESSOR:pending",
    "RISK_ASSESSOR:rejected",
    "CODE:running"
  ],
  "RISK_ASSESSOR:pending": [
    "MAIN:running"
  ],
  "MAIN:running": [
    "MAIN:pending",
    "MAIN:blocked",
    "MAIN:failed"
  ]
};

try {
  const [taskId, newStage, newStatus] = process.argv.slice(2);

  if (!taskId || !newStage || !newStatus) {
    throw new Error(
      "Uso: update-task.mjs <task_id> <stage> <status>"
    );
  }

  assertTaskId(taskId);

  const projectRoot = findProjectRoot();

  const taskDir = taskDirectory(projectRoot, taskId);

  const taskFile = path.join(taskDir, "task.json");

  const task = readJson(taskFile);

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

    const sections = parseSections(
      fs.readFileSync(planFile, "utf8")
    );

    const sectionProblem = findSectionProblem(sections);

    if (sectionProblem) {
      throw new Error(sectionProblem);
    }

    if (readUiUxFlag(sections) === null) {
      throw new Error(
        "Clasificacion UI_UX_REQUIRED invalida."
      );
    }

    const planStatus = readPlanStatus(sections);

    const expected = newStatus === "blocked"
      ? "BLOCKED"
      : "READY";

    if (planStatus !== expected) {
      throw new Error("El estado del plan no coincide.");
    }

    // Un plan READY debe clasificar cada criterio en [auto] o [manual].
    if (expected === "READY") {
      const { problems } = parseAcceptanceCriteria(sections);

      if (problems.length > 0) {
        throw new Error(problems[0]);
      }
    }
  }

  if (
    newStage === "BUILDER" &&
    newStatus === "pending"
  ) {
    const expectedBranch = `factory/${taskId}`;
    const buildFile = path.join(taskDir, "build.json");

    const build = readJson(buildFile);

    const currentBranch = git(["branch", "--show-current"], projectRoot);

    const currentCommit = git(["rev-parse", "HEAD"], projectRoot);

    const changes = git(["status", "--porcelain"], projectRoot);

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

    const build = readJson(path.join(taskDir, "build.json"));

    const currentBranch = git(["branch", "--show-current"], projectRoot);

    const currentCommit = git(["rev-parse", "HEAD"], projectRoot);

    const mainCommit = git(["rev-parse", "main"], projectRoot);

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
        task.status === "blocked" ||
        task.stage === "RISK_ASSESSOR"
      ) {
        // Correccion autorizada por remediation.mjs, o devolucion
        // humana registrada por decide.mjs.
        const humanReturn = task.stage === "RISK_ASSESSOR";
        const remediationPolicy = readJson(
          policyFile("remediation.json")
        );

        const remediation = readJson(
          path.join(taskDir, "remediation.json")
        );

        const fixPlan = readJson(
          path.join(taskDir, "fix-plan.json")
        );

        const attempts = attemptCount(remediation);

        if (
          !isValidRemediationPolicy(remediationPolicy) ||
          (!REMEDIABLE_STAGES.includes(task.stage) && !humanReturn) ||
          remediation.schema_version !== 2 ||
          remediation.task_id !== taskId ||
          remediation.status !== "authorized" ||
          !Number.isInteger(remediation.retries_used) ||
          remediation.retries_used < 0 ||
          remediation.retries_used >
            remediationPolicy.max_retries ||
          attempts < 1 ||
          attempts !== (task.attempt ?? 0) + 1 ||
          remediation.history?.length !== attempts ||
          remediation.history?.at(-1)?.source_stage !==
            task.stage ||
          fixPlan.schema_version !== 2 ||
          fixPlan.task_id !== taskId ||
          fixPlan.source_stage !== task.stage ||
          fixPlan.attempt !== attempts ||
          fixPlan.previous_fingerprint !==
          remediation.previous_fingerprint
        ) {
          throw new Error(
            "Correccion no autorizada."
          );
        }

        const previousAttempt = String(attempts - 1).padStart(3, "0");
        const archived = name => readJson(
          path.join(taskDir, "attempts", previousAttempt, name)
        );

        if (humanReturn) {
          const riskPolicy = readJson(policyFile("risk.json"));
          const risk = archived("risk.json");
          const decision = archived("decision.json");

          if (
            !isValidRiskPolicy(riskPolicy) ||
            remediation.human_returns < 1 ||
            remediation.human_returns > riskPolicy.max_human_returns ||
            risk.task_id !== taskId ||
            risk.level !== "HIGH" ||
            risk.fingerprint !== remediation.previous_fingerprint ||
            decision.task_id !== taskId ||
            decision.decision !== "RETURN" ||
            decision.fingerprint !== remediation.previous_fingerprint
          ) {
            throw new Error(
              "No existe una devolucion humana valida."
            );
          }

        } else if (
          !isValidBlockedResult(
            task.stage,
            archived(STAGE_RESULT[task.stage]),
            taskId,
            remediation.previous_fingerprint
          )
        ) {
          throw new Error(
            "No existe un bloqueo valido para corregir."
          );
        }

        task.attempt = attempts;

      } else {
        const changes = git(["status", "--porcelain"], projectRoot);

        if (changes) {
          throw new Error(
            "CODE debe comenzar con el repositorio limpio."
          );
        }

        task.attempt = 0;
      }
    }

    if (newStatus === "pending") {
      const report = readJson(path.join(taskDir, "code.json"));

      if (
        report.task_id !== taskId ||
        report.status !== "IMPLEMENTED" ||
        report.validation?.passed !== true ||
        report.tests?.passed !== true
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
    const code = readJson(path.join(taskDir, "code.json"));

    const currentBranch = git(["branch", "--show-current"], projectRoot);

    const head = git(["rev-parse", "HEAD"], projectRoot);

    const main = git(["rev-parse", "main"], projectRoot);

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
      const security = readJson(path.join(taskDir, "security.json"));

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
    const security = readJson(path.join(taskDir, "security.json"));

    const code = readJson(path.join(taskDir, "code.json"));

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
      const ux = readJson(path.join(taskDir, "ui-ux.json"));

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
    const code = readJson(path.join(taskDir, "code.json"));

    const security = readJson(path.join(taskDir, "security.json"));

    const ux = readJson(path.join(taskDir, "ui-ux.json"));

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
      const qa = readJson(path.join(taskDir, "qa.json"));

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

  if (
    newStage === "REVIEWER" &&
    ["running", "pending"].includes(newStatus)
  ) {
    const readReport = name => readJson(path.join(taskDir, name));

    const code = readReport("code.json");
    const security = readReport("security.json");
    const ux = readReport("ui-ux.json");
    const qa = readReport("qa.json");

    const current = createSnapshot(projectRoot);
    const attempt = task.attempt ?? 0;

    const reports = [code, security, ux, qa];

    if (
      reports.some(report =>
        report.task_id !== taskId ||
        report.attempt !== attempt ||
        report.outcome !== "pending"
      ) ||
      code.status !== "IMPLEMENTED" ||
      code.validation?.passed !== true ||
      security.decision !== "PASS" ||
      security.integrity?.passed !== true ||
      !["PASS", "SKIPPED"].includes(ux.decision) ||
      ux.integrity?.passed !== true ||
      qa.decision !== "PASS" ||
      qa.execution_passed !== true ||
      qa.integrity?.passed !== true ||
      current.branch !== `factory/${taskId}` ||
      current.branch !== task.branch ||
      current.head !== task.base_commit ||
      current.main !== task.base_commit ||
      current.fingerprint !==
      code.validation.fingerprint ||
      current.fingerprint !==
      security.integrity.after ||
      current.fingerprint !==
      ux.integrity.after ||
      current.fingerprint !==
      qa.integrity.after
    ) {
      throw new Error(
        "El entorno de REVIEWER no es valido."
      );
    }

    if (newStatus === "pending") {
      const review = readReport("reviewer.json");

      if (
        review.task_id !== taskId ||
        review.attempt !== attempt ||
        review.provider !== "openai" ||
        review.decision !== "PASS" ||
        review.outcome !== "pending" ||
        review.execution_passed !== true ||
        review.integrity?.passed !== true ||
        review.integrity?.after !==
        current.fingerprint
      ) {
        throw new Error(
          "REVIEWER no ha superado las validaciones."
        );
      }
    }
  }

  if (newStage === "RISK_ASSESSOR" && newStatus === "running") {
    if (task.status === "blocked") {
      // Escalacion: remediation.mjs determino que no es corregible
      // automaticamente.
      const escalation = readJson(path.join(taskDir, "escalation.json"));

      if (
        escalation.task_id !== taskId ||
        escalation.decision !== "ESCALATE" ||
        escalation.attempt !== (task.attempt ?? 0) ||
        escalation.source_stage !== task.stage
      ) {
        throw new Error("Escalacion invalida.");
      }
    }
  }

  if (
    newStage === "RISK_ASSESSOR" &&
    ["pending", "awaiting_approval", "rejected"].includes(newStatus)
  ) {
    const risk = readJson(path.join(taskDir, "risk.json"));
    const attempt = task.attempt ?? 0;

    if (risk.task_id !== taskId || risk.attempt !== attempt) {
      throw new Error("Resultado de RISK_ASSESSOR invalido.");
    }

    const decisionFile = path.join(taskDir, "decision.json");
    const decision = fs.existsSync(decisionFile)
      ? readJson(decisionFile)
      : null;

    const validDecision = expected =>
      decision?.task_id === taskId &&
      decision.attempt === attempt &&
      decision.decision === expected &&
      decision.fingerprint === risk.fingerprint;

    const valid = {
      awaiting_approval: risk.level === "HIGH",
      pending: task.status === "running"
        ? risk.level === "LOW"
        : risk.level === "HIGH" &&
          risk.approvable === true &&
          validDecision("APPROVE"),
      rejected: risk.level === "HIGH" && validDecision("REJECT")
    }[newStatus];

    if (!valid) {
      throw new Error("La decision de riesgo no es valida.");
    }
  }

  if (newStage === "MAIN" && newStatus === "running") {
    const risk = readJson(path.join(taskDir, "risk.json"));
    const current = createSnapshot(projectRoot);

    if (
      risk.task_id !== taskId ||
      risk.attempt !== (task.attempt ?? 0) ||
      current.branch !== task.branch ||
      current.head !== task.base_commit ||
      // Si main avanzo, MAIN termina bloqueado sin integrar.
      (
        current.main === task.base_commit &&
        current.fingerprint !== risk.fingerprint
      )
    ) {
      throw new Error("El entorno de MAIN no es valido.");
    }
  }

  if (newStage === "MAIN" && ["pending", "blocked"].includes(newStatus)) {
    const result = readJson(path.join(taskDir, "main.json"));

    const valid = newStatus === "blocked"
      ? result.outcome === "blocked"
      : result.outcome === "merged" &&
        git(["rev-parse", "main"], projectRoot) === result.commit &&
        git(["rev-parse", task.branch], projectRoot) === result.commit;

    if (result.task_id !== taskId || !valid) {
      throw new Error("El resultado de MAIN no es valido.");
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

  printResult({
    success: true,
    transition: {
      from: current,
      to: next
    },
    task
  });

} catch (error) {
  printFailure({
    success: false,
    error: errorMessage(error)
  });
}
