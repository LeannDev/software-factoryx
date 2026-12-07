// F1: lectura tolerante del plan y umbral de QA desde la politica.

import test from "node:test";
import assert from "node:assert/strict";
import {
  REQUIRED_PLAN_SECTIONS,
  findSectionProblem,
  normalizeHeading,
  parseSections,
  readPlanStatus,
  readUiUxFlag
} from "../scripts/lib/plan.mjs";
import {
  buildPlan,
  codeReport,
  qaFinding,
  qaReport,
  useRepo,
  usePluginCopy
} from "./helpers/factory.mjs";

// ---- normalizeHeading y parseSections ---------------------------

test("normalizeHeading: ignora tildes, mayusculas, numeracion y enfasis", () => {
  for (const variant of [
    "Plan de implementacion",
    "Plan de implementación",
    "PLAN DE IMPLEMENTACIÓN",
    "3. Plan de implementación",
    "3) Plan de implementacion",
    "**Plan de implementación**",
    "Plan  de   implementación:"
  ]) {
    assert.equal(normalizeHeading(variant), "plan de implementacion", variant);
  }
});

test("parseSections: separa secciones de nivel 2 e ignora las de nivel 3", () => {
  const sections = parseSections([
    "# Plan tecnico",
    "## Estado",
    "READY",
    "### Detalle",
    "texto",
    "## Objetivo ##",
    "objetivo"
  ].join("\n"));

  assert.deepEqual(
    sections.map(section => [section.key, section.lines]),
    [
      ["estado", ["READY", "### Detalle", "texto"]],
      ["objetivo", ["objetivo"]]
    ]
  );
});

test("findSectionProblem: acepta encabezados con tildes", () => {
  const plan = buildPlan({
    rename: {
      "Plan de implementacion": "Plan de implementación",
      "Criterios de aceptacion": "Criterios de Aceptación",
      "Contexto del proyecto": "1. Contexto del proyecto"
    }
  });

  assert.equal(findSectionProblem(parseSections(plan)), null);
});

test("findSectionProblem: informa secciones faltantes y duplicadas", () => {
  assert.equal(
    findSectionProblem(parseSections(buildPlan({ omit: ["Alcance"] }))),
    "Falta una seccion del plan: Alcance"
  );

  const duplicated = buildPlan() + "\n## Alcance\n\nOtra vez.\n";

  assert.equal(
    findSectionProblem(parseSections(duplicated)),
    "Seccion duplicada en el plan: Alcance"
  );
});

test("REQUIRED_PLAN_SECTIONS coincide con el plan de ejemplo", () => {
  const keys = parseSections(buildPlan()).map(section => section.key);

  assert.deepEqual(
    REQUIRED_PLAN_SECTIONS.map(normalizeHeading),
    keys
  );
});

// ---- readPlanStatus y readUiUxFlag ------------------------------

test("readPlanStatus: lee la primera linea no vacia", () => {
  assert.equal(readPlanStatus(parseSections("## Estado\n\n\nREADY\n")), "READY");
  assert.equal(readPlanStatus(parseSections("## Estado\n**BLOCKED**\n")), "BLOCKED");
  assert.equal(readPlanStatus(parseSections("## Estado\nListo: READY\n")), null);
  assert.equal(readPlanStatus(parseSections("## Objetivo\nREADY\n")), null);
});

test("readUiUxFlag: tolera marcadores de lista y enfasis", () => {
  const flag = line => readUiUxFlag(
    parseSections(`## Especialistas necesarios\n\n${line}\n`)
  );

  assert.equal(flag("UI_UX_REQUIRED: true"), true);
  assert.equal(flag("UI_UX_REQUIRED: false"), false);
  assert.equal(flag("- UI_UX_REQUIRED: true"), true);
  assert.equal(flag("`UI_UX_REQUIRED: false`"), false);
  assert.equal(flag("**UI_UX_REQUIRED: true**"), true);
  assert.equal(flag("UI_UX_REQUIRED: tal vez"), null);
  assert.equal(flag("UI_UX_REQUIRED: true\nUI_UX_REQUIRED: false"), null);
  assert.equal(flag("Sin clasificacion"), null);
});

test("readUiUxFlag: encuentra la seccion con otro formato de encabezado", () => {
  const sections = parseSections(
    "## Especialistas Necesarios:\n\nUI_UX_REQUIRED: true\n"
  );

  assert.equal(readUiUxFlag(sections), true);
});

// ---- Integracion con los controladores --------------------------

test("ARCHITECT y BUILDER aceptan un plan con tildes y numeracion", t => {
  const repo = useRepo(t);
  const result = repo.toBuilderPending({
    rename: {
      "Plan de implementacion": "Plan de implementación",
      "Criterios de aceptacion": "Criterios de aceptación",
      "Especialistas necesarios": "8. Especialistas necesarios"
    }
  });

  assert.equal(result.success, true);
  assert.equal(repo.state(), "BUILDER:pending");
});

test("ARCHITECT rechaza secciones duplicadas", t => {
  const repo = useRepo(t);
  repo.initTask();
  repo.ok("update-task.mjs", [repo.taskId, "ARCHITECT", "running"]);
  repo.writeTaskFile("plan.md", buildPlan() + "\n## Objetivo\n\nOtro.\n");
  const result = repo.run("update-task.mjs", [repo.taskId, "ARCHITECT", "pending"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Seccion duplicada en el plan: Objetivo/);
});

test("UI/UX lee la clasificacion con un encabezado reformulado", t => {
  const repo = useRepo(t);
  repo.toSecurityPending({
    planOptions: {
      uiRequired: true,
      rename: { "Especialistas necesarios": "Especialistas Necesarios" }
    }
  });
  const result = repo.ok("ui-ux.mjs", ["start", repo.taskId]);

  assert.equal(result.decision, "REQUIRED");
  assert.deepEqual(result.reasons, ["Architect requiere UI/UX."]);
});

test("QA aplica blocking_severities de la politica", t => {
  const pluginRoot = usePluginCopy(t, {
    policies: {
      "qa.json": policy => ({
        ...policy,
        blocking_severities: ["CRITICAL", "HIGH"]
      })
    }
  });

  const repo = useRepo(t, { pluginRoot });
  repo.toUiUxPending();
  const result = repo.runQa(qaReport(repo.changedFiles(), {
    findings: [qaFinding({ severity: "MEDIUM" })]
  }));

  assert.equal(result.json.decision, "PASS");
  assert.equal(repo.state(), "QA:pending");
});

test("una politica QA sin CRITICAL como bloqueante se rechaza", t => {
  const pluginRoot = usePluginCopy(t, {
    policies: {
      "qa.json": policy => ({ ...policy, blocking_severities: ["HIGH"] })
    }
  });

  const repo = useRepo(t, { pluginRoot });
  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
  repo.writeSources();
  repo.writeTaskFile("code-report.json", codeReport());

  // CODE ya usa la politica QA para ejecutar las pruebas.
  const result = repo.run("finalize-code.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Politica QA invalida/);
  assert.equal(repo.state(), "CODE:running");
});
