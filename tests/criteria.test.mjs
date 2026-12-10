// F2: criterios de aceptacion [auto] / [manual].

import test from "node:test";
import assert from "node:assert/strict";
import {
  parseAcceptanceCriteria,
  parseSections
} from "../scripts/lib/plan.mjs";
import {
  buildPlan,
  qaReport,
  useRepo
} from "./helpers/factory.mjs";

const TWO_CRITERIA = [
  "- [auto] CA1: la suma devuelve el total.",
  "- [manual] CA2: el foco es visible sobre fondo claro."
];

function criteriaOf(lines) {
  return parseAcceptanceCriteria(
    parseSections(`## Criterios de aceptacion\n\n${lines.join("\n")}\n`)
  );
}

// ---- Parser ------------------------------------------------------

test("parseAcceptanceCriteria: lee tipo, identificador y texto", () => {
  const { criteria, problems } = criteriaOf([
    "Texto introductorio que se ignora.",
    ...TWO_CRITERIA
  ]);

  assert.deepEqual(problems, []);
  assert.deepEqual(criteria, [
    { id: "CA1", type: "auto", text: "la suma devuelve el total." },
    { id: "CA2", type: "manual", text: "el foco es visible sobre fondo claro." }
  ]);
});

test("parseAcceptanceCriteria: tolera variaciones de formato", () => {
  const { criteria, problems } = criteriaOf([
    "* [AUTO] **CA1** - primero",
    "1. [Manual] CA-2. segundo",
    "+ [auto] `CA3`: tercero"
  ]);

  assert.deepEqual(problems, []);
  assert.deepEqual(
    criteria.map(item => [item.id, item.type, item.text]),
    [
      ["CA1", "auto", "primero"],
      ["CA2", "manual", "segundo"],
      ["CA3", "auto", "tercero"]
    ]
  );
});

test("parseAcceptanceCriteria: acepta una etiqueta entre parentesis antes del separador", () => {
  const { criteria, problems } = criteriaOf([
    "- [auto] CA1 (E2E): con Preferencias aceptada, crea la cookie.",
    "- [auto] **CA2** (unitaria) - devuelve null.",
    "- [manual] CA3: (E2E) sin destello."
  ]);

  assert.deepEqual(problems, []);
  assert.deepEqual(
    criteria.map(item => [item.id, item.type, item.text]),
    [
      ["CA1", "auto", "(E2E) con Preferencias aceptada, crea la cookie."],
      ["CA2", "auto", "(unitaria) devuelve null."],
      ["CA3", "manual", "(E2E) sin destello."]
    ]
  );
});

test("parseAcceptanceCriteria: informa criterios sin clasificar y duplicados", () => {
  assert.deepEqual(
    criteriaOf(["- [auto] CA1: uno", "- CA2: sin etiqueta"]).problems,
    ["Criterio sin clasificar: CA2: sin etiqueta"]
  );

  assert.deepEqual(
    criteriaOf(["- [auto] CA1: uno", "- [manual] CA1: otra vez"]).problems,
    ["Criterio duplicado: CA1"]
  );
});

test("parseAcceptanceCriteria: exige criterios y al menos uno [auto]", () => {
  assert.deepEqual(
    criteriaOf(["Sin lista."]).problems,
    ["El plan no define criterios de aceptacion."]
  );

  assert.deepEqual(
    criteriaOf(["- [manual] CA1: solo manual"]).problems,
    ["El plan debe incluir al menos un criterio [auto]."]
  );
});

// ---- ARCHITECT ---------------------------------------------------

function architectRunning(repo, plan) {
  repo.initTask();
  repo.ok("update-task.mjs", [repo.taskId, "ARCHITECT", "running"]);
  repo.writeTaskFile("plan.md", plan);
}

test("ARCHITECT: un plan READY con criterios sin clasificar se rechaza", t => {
  const repo = useRepo(t);
  architectRunning(repo, buildPlan({ criteria: ["- CA1: sin etiqueta"] }));
  const result = repo.run("update-task.mjs", [repo.taskId, "ARCHITECT", "pending"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Criterio sin clasificar: CA1: sin etiqueta/);
  assert.equal(repo.state(), "ARCHITECT:running");
});

test("ARCHITECT: un plan BLOCKED no exige criterios clasificados", t => {
  const repo = useRepo(t);
  architectRunning(
    repo,
    buildPlan({ status: "BLOCKED", criteria: ["- CA1: pendiente"] })
  );
  repo.ok("update-task.mjs", [repo.taskId, "ARCHITECT", "blocked"]);

  assert.equal(repo.state(), "ARCHITECT:blocked");
});

// ---- QA ----------------------------------------------------------

function qaWithTwoCriteria(t) {
  const repo = useRepo(t);
  repo.toUiUxPending({ planOptions: { criteria: TWO_CRITERIA } });
  return repo;
}

function evaluation(id, status, evidence = "Evidencia.") {
  return { id, criterion: id, status, evidence };
}

test("QA: start informa los criterios del plan", t => {
  const repo = qaWithTwoCriteria(t);
  const start = repo.ok("qa.mjs", ["start", repo.taskId]);

  assert.deepEqual(
    start.acceptance_criteria.map(item => [item.id, item.type]),
    [["CA1", "auto"], ["CA2", "manual"]]
  );
  assert.equal(
    repo.readTaskFile("qa-snapshot.json").acceptance_criteria.length,
    2
  );
});

test("QA: un criterio [manual] sin verificar no bloquea y queda pendiente", t => {
  const repo = qaWithTwoCriteria(t);
  const result = repo.runQa(qaReport(repo.changedFiles(), {
    acceptance_criteria: [
      evaluation("CA1", "MET"),
      evaluation("CA2", "NOT_VERIFIED", "Requiere navegador.")
    ]
  }));

  assert.equal(result.json.decision, "PASS");
  assert.equal(repo.state(), "QA:pending");

  const pending = result.json.result.pending_manual_verification;
  assert.deepEqual(pending.map(item => item.id), ["CA2"]);
  assert.equal(pending[0].criterion, "CA2: el foco es visible sobre fondo claro.");
  assert.deepEqual(result.json.result.unmet_criteria, []);
});

test("QA: un criterio [manual] no cumplido bloquea y es corregible", t => {
  const repo = qaWithTwoCriteria(t);
  const result = repo.runQa(qaReport(repo.changedFiles(), {
    acceptance_criteria: [
      evaluation("CA1", "MET"),
      evaluation("CA2", "NOT_MET", "El contraste es 2.15:1.")
    ]
  }));

  assert.equal(result.json.decision, "BLOCK");
  assert.deepEqual(
    result.json.result.unmet_criteria.map(item => [item.id, item.type]),
    [["CA2", "manual"]]
  );

  const retry = repo.run("remediation.mjs", [repo.taskId]);
  assert.equal(retry.json.decision, "RETRY");
});

test("QA: un criterio sin evaluar bloquea y no es corregible", t => {
  const repo = qaWithTwoCriteria(t);
  const result = repo.runQa(qaReport(repo.changedFiles(), {
    acceptance_criteria: [evaluation("CA1", "MET")]
  }));

  assert.equal(result.json.decision, "BLOCK");
  assert.deepEqual(result.json.result.missing_criteria, ["CA2"]);

  const stop = repo.run("remediation.mjs", [repo.taskId]);
  assert.equal(stop.json.decision, "ESCALATE");
  assert.ok(stop.json.reasons.includes("Evaluacion incompleta: faltan criterios."));
});

test("QA: un criterio desconocido invalida el informe", t => {
  const repo = qaWithTwoCriteria(t);
  const result = repo.runQa(qaReport(repo.changedFiles(), {
    acceptance_criteria: [
      evaluation("CA1", "MET"),
      evaluation("CA2", "MET"),
      evaluation("CA9", "MET")
    ]
  }));

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Criterio desconocido en el informe QA: CA9/);
  assert.equal(repo.state(), "QA:failed");
});

test("QA: acepta identificadores con otro formato", t => {
  const repo = qaWithTwoCriteria(t);
  const result = repo.runQa(qaReport(repo.changedFiles(), {
    acceptance_criteria: [
      evaluation("ca1", "MET"),
      evaluation("CA-2", "MET")
    ]
  }));

  assert.equal(result.json.decision, "PASS");
});
