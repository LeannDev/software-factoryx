// F6: escalacion, RISK_ASSESSOR, decision humana y MAIN.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  PLUGIN_ROOT,
  SOURCE_FILES,
  codeReport,
  qaReport,
  securityFinding,
  securityReport,
  uiUxFinding,
  uiUxReport,
  usePluginCopy,
  useRepo
} from "./helpers/factory.mjs";
import { humanReturnedDetail } from "../scripts/lib/risk.mjs";

const TWO_CRITERIA = [
  "- [auto] CA1: la suma devuelve el total.",
  "- [manual] CA2: el resultado se ve bien en pantalla."
];

test("el motivo human_returned dice vez o veces segun la cantidad (B-108)", () => {
  assert.equal(
    humanReturnedDetail(1),
    "Una persona la devolvio a CODE 1 vez: confirmar el resultado."
  );
  assert.equal(
    humanReturnedDetail(2),
    "Una persona la devolvio a CODE 2 veces: confirmar el resultado."
  );
});

const FIXED_SUM = "export function sum(a, b) {\n  return b + a;\n}\n";

function assess(repo) {
  return repo.run("risk-assessor.mjs", [repo.taskId]);
}

function decide(repo, word, text = "Motivo de la decision.") {
  return repo.run("decide.mjs", [repo.taskId, word, text]);
}

function integrate(repo) {
  return repo.run("main.mjs", [repo.taskId]);
}

function reviewFinding(overrides = {}) {
  return securityFinding({
    id: "REV-001",
    severity: "MEDIUM",
    category: "CORRECTNESS",
    ...overrides
  });
}

// Lleva la tarea a REVIEWER/pending con un criterio [manual] sin verificar.
function withManualPending(t, repo) {
  repo.toUiUxPending({ planOptions: { criteria: TWO_CRITERIA } });
  const qa = repo.runQa(qaReport(repo.changedFiles(), {
    acceptance_criteria: [
      { id: "CA1", criterion: "CA1", status: "MET", evidence: "Prueba suma." },
      { id: "CA2", criterion: "CA2", status: "NOT_VERIFIED", evidence: "Requiere navegador." }
    ]
  }));
  assert.equal(qa.json.decision, "PASS");
  assert.equal(repo.runReviewer(t).json.decision, "PASS");
}

// ---- Riesgo bajo: integracion automatica -------------------------

test("riesgo bajo: RISK_ASSESSOR aprueba y MAIN integra en main", t => {
  const repo = useRepo(t);
  repo.toReviewerPending(t);
  const base = repo.task().base_commit;

  const risk = assess(repo);

  assert.equal(risk.status, 0, risk.stdout + risk.stderr);
  assert.equal(risk.json.decision, "AUTO_APPROVED");
  assert.deepEqual(risk.json.factors, []);
  assert.equal(repo.state(), "RISK_ASSESSOR:pending");
  assert.ok(!fs.existsSync(repo.taskFile("decision-request.md")));

  const merged = integrate(repo);

  assert.equal(merged.status, 0, merged.stdout + merged.stderr);
  assert.equal(merged.json.decision, "MERGED");
  assert.equal(repo.state(), "MAIN:pending");

  const commit = repo.git(["rev-parse", "main"]);
  assert.equal(commit, merged.json.commit);
  assert.equal(repo.git(["rev-parse", "HEAD~1"]), base);
  assert.equal(repo.git(["branch", "--show-current"]), "main");

  assert.deepEqual(
    repo.git(["diff", "--name-only", base, commit]).split("\n").sort(),
    Object.keys(SOURCE_FILES).sort()
  );

  const message = repo.git(["log", "-1", "--format=%B"]);
  assert.match(message, new RegExp(`Software-Factory-Task: ${repo.taskId}`));
  assert.match(message, /Riesgo: LOW/);

  const main = repo.readTaskFile("main.json");
  assert.equal(main.outcome, "merged");
  assert.equal(main.pushed, false);
  assert.equal(repo.git(["status", "--porcelain"]), "");
  assert.equal(repo.git(["remote"]), "");
});

test("MAIN: no integra si main avanzo desde el inicio de la tarea", t => {
  const repo = useRepo(t);
  repo.toReviewerPending(t);
  assess(repo);

  const base = repo.task().base_commit;
  const moved = repo.git([
    "commit-tree", `${base}^{tree}`, "-p", base, "-m", "otro cambio"
  ]);
  repo.git(["update-ref", "refs/heads/main", moved]);

  const result = integrate(repo);

  assert.equal(result.status, 1);
  assert.equal(result.json.decision, "BLOCK");
  assert.equal(repo.state(), "MAIN:blocked");
  assert.equal(repo.git(["rev-parse", "main"]), moved);
  assert.equal(repo.git(["rev-parse", "HEAD"]), base);
  assert.equal(repo.readTaskFile("main.json").outcome, "blocked");
});

test("MAIN: exige una tarea aprobada", t => {
  const repo = useRepo(t);
  repo.toReviewerPending(t);

  const result = integrate(repo);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /no esta aprobada para MAIN/);
});

// ---- Factores de riesgo alto -------------------------------------

test("riesgo alto: verificaciones manuales pendientes requieren a una persona", t => {
  const repo = useRepo(t);
  withManualPending(t, repo);

  const risk = assess(repo);

  assert.equal(risk.json.decision, "HUMAN_APPROVAL_REQUIRED");
  assert.deepEqual(risk.json.factors.map(item => item.id), ["pending_manual_verification"]);
  assert.equal(risk.json.approvable, true);
  assert.equal(repo.state(), "RISK_ASSESSOR:awaiting_approval");

  const request = fs.readFileSync(repo.taskFile("decision-request.md"), "utf8");
  assert.match(request, /Verificaciones manuales pendientes/);
  assert.match(request, /CA2/);
  assert.match(request, new RegExp(`decide\\.mjs" ${repo.taskId} APROBAR`));

  assert.equal(integrate(repo).status, 1);
});

test("riesgo alto: tamaño del cambio y rutas sensibles segun la politica", t => {
  const pluginRoot = usePluginCopy(t, {
    policies: {
      "risk.json": policy => ({
        ...policy,
        high_risk: {
          ...policy.high_risk,
          max_changed_files: 1,
          max_changed_lines: 2,
          sensitive_paths: ["src/*.mjs"]
        }
      })
    }
  });
  const repo = useRepo(t, { pluginRoot });
  repo.toReviewerPending(t);

  const risk = assess(repo);

  assert.deepEqual(
    risk.json.factors.map(item => item.id),
    ["changed_files", "changed_lines", "sensitive_paths"]
  );
  assert.match(risk.json.factors[2].detail, /src\/sum\.mjs/);
});

test("riesgo alto: un hallazgo MEDIUM no bloqueante; LOW no cuenta", t => {
  const repo = useRepo(t);
  const files = {
    ...SOURCE_FILES,
    "src/styles.css": ":focus { outline-color: #1e3a8a; }\n"
  };
  repo.toSecurityPending({
    files,
    report: codeReport({ files_created: Object.keys(files) })
  });

  // En UI/UX solo bloquean CRITICAL y HIGH.
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);
  repo.writeTaskFile("ui-ux-report.json", uiUxReport(repo.changedFiles(), {
    findings: [
      uiUxFinding({ id: "UX-002", severity: "MEDIUM" }),
      uiUxFinding({ id: "UX-003", severity: "LOW" })
    ]
  }));
  assert.equal(repo.run("ui-ux.mjs", ["finalize", repo.taskId]).json.decision, "PASS");
  assert.equal(repo.runQa().json.decision, "PASS");
  assert.equal(repo.runReviewer(t).json.decision, "PASS");

  const risk = assess(repo);

  assert.deepEqual(risk.json.factors.map(item => item.id), ["findings"]);
  assert.match(risk.json.factors[0].detail, /UI_UX UX-002/);
  assert.doesNotMatch(risk.json.factors[0].detail, /UX-003/);
  assert.equal(repo.readTaskFile("risk.json").findings.length, 2);
});

// ---- Escalaciones ------------------------------------------------

test("escalacion desde REVIEWER: una persona aprueba y MAIN integra", t => {
  const repo = useRepo(t);
  repo.toQaPending();
  repo.runReviewer(t, [reviewFinding({ severity: "CRITICAL" })]);

  const escalation = repo.run("remediation.mjs", [repo.taskId]);
  assert.equal(escalation.json.decision, "ESCALATE");
  assert.ok(escalation.json.reasons.includes("Requiere revision humana: REV-001"));
  assert.equal(repo.state(), "REVIEWER:blocked");

  const risk = assess(repo);
  assert.equal(risk.json.decision, "HUMAN_APPROVAL_REQUIRED");
  assert.equal(risk.json.approvable, true);
  assert.equal(risk.json.factors[0].id, "escalated");

  const request = fs.readFileSync(repo.taskFile("decision-request.md"), "utf8");
  assert.match(request, /Escalada desde: REVIEWER/);
  assert.match(request, /REV-001/);

  const approved = decide(repo, "APROBAR", "Riesgo aceptado.");
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  assert.equal(repo.state(), "RISK_ASSESSOR:pending");
  assert.ok("decided_by" in repo.readTaskFile("decision.json"));

  const merged = integrate(repo);
  assert.equal(merged.json.decision, "MERGED");
  assert.match(repo.git(["log", "-1", "--format=%B"]), /Riesgo: HIGH \(aprobado por .*Riesgo aceptado\.\)/);
});

test("escalacion desde SECURITY: no se puede aprobar; DEVOLVER vuelve a CODE", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  repo.runSecurity(securityReport(repo.changedFiles(), {
    findings: [securityFinding({ severity: "CRITICAL" })]
  }));
  assert.equal(repo.state(), "SECURITY:blocked");
  assert.equal(repo.run("remediation.mjs", [repo.taskId]).json.decision, "ESCALATE");

  const risk = assess(repo);
  assert.equal(risk.json.approvable, false);
  assert.match(
    fs.readFileSync(repo.taskFile("decision-request.md"), "utf8"),
    /APROBAR no esta disponible/
  );

  const approve = decide(repo, "APROBAR");
  assert.equal(approve.status, 1);
  assert.match(approve.json.error, /APROBAR no esta disponible/);
  assert.equal(repo.state(), "RISK_ASSESSOR:awaiting_approval");

  const returned = decide(repo, "DEVOLVER", "Validar la entrada y agregar src/check.mjs.");
  assert.equal(returned.status, 0, returned.stdout + returned.stderr);
  assert.equal(repo.state(), "CODE:running");
  assert.equal(repo.task().attempt, 1);

  const fixPlan = repo.readTaskFile("fix-plan.json");
  assert.equal(fixPlan.source_stage, "RISK_ASSESSOR");
  assert.equal(fixPlan.human_instructions, "Validar la entrada y agregar src/check.mjs.");
  assert.equal(fixPlan.allow_new_files, true);
  assert.equal(fixPlan.findings[0].id, "SEC-001");
  // Contexto de la correccion, igual que en la autocorreccion.
  assert.deepEqual(Object.keys(fixPlan.previous_baseline).sort(), repo.changedFiles().sort());
  assert.deepEqual(fixPlan.previous_corrections, []);
  assert.equal(fixPlan.last_correction, null);
  assert.equal(fixPlan.existing_tests.base_commit, repo.task().base_commit);
  assert.ok(fixPlan.constraints.some(item => /existing_tests/.test(item)));
  // El hallazgo escalado es obligatorio: no se repite como opcional.
  assert.deepEqual(fixPlan.optional_findings, []);

  for (const name of ["risk.json", "decision.json", "escalation.json", "security.json"]) {
    assert.ok(fs.existsSync(repo.taskFile(`attempts/000/${name}`)), name);
    assert.ok(!fs.existsSync(repo.taskFile(name)), name);
  }

  const remediation = repo.readTaskFile("remediation.json");
  assert.equal(remediation.retries_used, 0);
  assert.equal(remediation.human_returns, 1);

  // La correccion puede crear un archivo nuevo.
  repo.writeSources({
    "src/sum.mjs": FIXED_SUM,
    "src/check.mjs": "export const check = value => Number.isFinite(value);\n"
  });
  repo.writeTaskFile("code-report.json", codeReport({
    files_created: ["src/check.mjs"],
    files_modified: ["src/sum.mjs"]
  }));
  const fixed = repo.run("finalize-code.mjs", [repo.taskId]);
  assert.equal(fixed.status, 0, fixed.stdout + fixed.stderr);

  assert.equal(repo.runSecurity().json.result.decision, "PASS");
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);
  assert.equal(repo.runQa().json.decision, "PASS");
  assert.equal(repo.runReviewer(t).json.decision, "PASS");

  // Tras una devolucion humana, la persona confirma el resultado.
  const again = assess(repo);
  assert.deepEqual(again.json.factors.map(item => item.id), ["human_returned"]);
  assert.match(again.json.factors[0].detail, /devolvio a CODE 1 vez:/);
  assert.match(fs.readFileSync(repo.taskFile("decision-request.md"), "utf8"), /1 vez:/);
  assert.equal(again.json.approvable, true);

  assert.equal(decide(repo, "APROBAR").status, 0);
  assert.equal(integrate(repo).json.decision, "MERGED");
  assert.ok(repo.git(["show", "--name-only", "--format=", "main"]).includes("src/check.mjs"));
});

test("RECHAZAR termina la tarea sin integrar", t => {
  const repo = useRepo(t);
  withManualPending(t, repo);
  assess(repo);

  const rejected = decide(repo, "RECHAZAR", "No es lo que se pidio.");

  assert.equal(rejected.status, 0);
  assert.equal(repo.state(), "RISK_ASSESSOR:rejected");
  assert.equal(repo.readTaskFile("decision.json").decision, "REJECT");
  assert.equal(integrate(repo).status, 1);
  assert.equal(repo.git(["rev-parse", "main"]), repo.task().base_commit);
});

test("DEVOLVER respeta el limite de devoluciones humanas", t => {
  const pluginRoot = usePluginCopy(t, {
    policies: { "risk.json": policy => ({ ...policy, max_human_returns: 0 }) }
  });
  const repo = useRepo(t, { pluginRoot });
  withManualPending(t, repo);
  assess(repo);

  const result = decide(repo, "DEVOLVER", "Otra vuelta.");

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Limite de devoluciones humanas/);
  assert.equal(repo.state(), "RISK_ASSESSOR:awaiting_approval");
});

test("decide.mjs exige motivo, una decision valida y una tarea en espera", t => {
  const repo = useRepo(t);
  repo.toReviewerPending(t);

  assert.match(decide(repo, "APROBAR").json.error, /no espera una decision/);

  assess(repo);

  assert.match(repo.run("decide.mjs", [repo.taskId, "APROBAR"]).json.error, /Falta el motivo/);
  assert.match(decide(repo, "QUIZAS").json.error, /Uso: decide\.mjs/);
});

test("un motivo tecnico sigue terminando la tarea (STOP)", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  repo.runSecurity(securityReport(repo.changedFiles(), {
    findings: [securityFinding()]
  }));
  repo.writeSources({ "src/sum.mjs": FIXED_SUM });

  const result = repo.run("remediation.mjs", [repo.taskId]);

  assert.equal(result.json.decision, "STOP");
  assert.ok(result.json.reasons.includes("Error de integridad."));
  assert.ok(!fs.existsSync(repo.taskFile("escalation.json")));
  assert.match(assess(repo).json.error, /Escalacion invalida|ENOENT|no existe/i);
});

test("update-task rechaza aprobar sin una decision registrada", t => {
  const repo = useRepo(t);
  withManualPending(t, repo);
  assess(repo);

  const result = repo.run("update-task.mjs", [repo.taskId, "RISK_ASSESSOR", "pending"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /decision de riesgo no es valida/);
});

// ---- Hook --------------------------------------------------------

function runHook(input) {
  return spawnSync(
    process.execPath,
    [path.join(PLUGIN_ROOT, "hooks", "guard-decision.mjs")],
    { input: JSON.stringify(input), encoding: "utf8" }
  );
}

test("hook: bloquea decide.mjs y decision.json desde Bash", () => {
  for (const command of [
    'node "/plugin/scripts/decide.mjs" SF-1 APROBAR "ok"',
    "echo '{}' > .factory/tasks/SF-1/decision.json"
  ]) {
    const result = runHook({ tool_name: "Bash", tool_input: { command } });
    assert.equal(result.status, 2, command);
    assert.match(result.stderr, /Software Factory/);
  }

  assert.equal(
    runHook({ tool_name: "Bash", tool_input: { command: "node scripts/main.mjs SF-1" } }).status,
    0
  );
});

test("hook: bloquea escribir los registros de riesgo con herramientas", () => {
  for (const name of ["risk.json", "decision.json", "main.json", "escalation.json"]) {
    const result = runHook({
      tool_name: "Write",
      tool_input: { file_path: `/repo/.factory/tasks/SF-1/${name}` }
    });
    assert.equal(result.status, 2, name);
  }

  assert.equal(
    runHook({
      tool_name: "Write",
      tool_input: { file_path: "/repo/.factory/tasks/SF-1/qa-report.json" }
    }).status,
    0
  );
});

test("hook: la configuracion del plugin registra el guardia", () => {
  const config = JSON.parse(
    fs.readFileSync(path.join(PLUGIN_ROOT, "hooks", "hooks.json"), "utf8")
  );
  const entry = config.hooks.PreToolUse[0];

  assert.match(entry.matcher, /Bash/);
  assert.match(entry.hooks[0].command, /guard-decision\.mjs/);
});

// ---- Conflictos del plan declarados por CODE --------------------------

const PLAN_CONFLICT = {
  requirement: "RF8: transicion al aparecer",
  conflict: "tests/tema.test.mjs prohibe transiciones",
  evidence: "Prueba 'ninguna transicion' en la linea 12."
};

test("conflictos del plan: suben el riesgo y aparecen en la solicitud de decision", t => {
  const repo = useRepo(t);
  repo.toReviewerPending(t, { report: codeReport({ plan_conflicts: [PLAN_CONFLICT] }) });

  const risk = assess(repo);

  assert.equal(risk.json.level, "HIGH", risk.stdout + risk.stderr);
  assert.equal(risk.json.approvable, true);
  assert.ok(risk.json.factors.some(item => item.id === "plan_conflicts"));
  assert.deepEqual(repo.readTaskFile("risk.json").plan_conflicts, [PLAN_CONFLICT]);

  const request = fs.readFileSync(repo.taskFile("decision-request.md"), "utf8");
  assert.match(request, /## Conflictos del plan declarados por CODE/);
  assert.match(request, /- Requisito: RF8: transicion al aparecer/);
  assert.match(request, /  Conflicto: tests\/tema\.test\.mjs prohibe transiciones/);
});

test("conflictos del plan: sin conflictos no hay factor ni seccion", t => {
  const repo = useRepo(t);
  repo.toReviewerPending(t);

  const risk = assess(repo);

  assert.ok(!risk.json.factors.some(item => item.id === "plan_conflicts"));
  assert.deepEqual(repo.readTaskFile("risk.json").plan_conflicts, []);
});

test("conflictos del plan: la politica no permite ignorarlos", t => {
  const pluginRoot = usePluginCopy(t, {
    policies: {
      "risk.json": policy => ({
        ...policy,
        high_risk: { ...policy.high_risk, plan_conflicts: false }
      })
    }
  });
  const repo = useRepo(t, { pluginRoot });
  repo.toReviewerPending(t);

  const risk = assess(repo);

  assert.equal(risk.status, 1);
  assert.match(risk.json.error, /Politica/i);
});
