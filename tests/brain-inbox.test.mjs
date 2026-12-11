// F7b: captura del brain en la bandeja y promocion por la persona.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  PLUGIN_ROOT,
  qaReport,
  useRepo
} from "./helpers/factory.mjs";
import {
  collectCandidates,
  limitText,
  mergeInbox
} from "../scripts/lib/brain-inbox.mjs";
import { REPEATED_PROBLEM_REASON } from "../scripts/lib/remediation.mjs";

const TASK_ID = "SF-20261210-0123456789ab";
const LIMITS = { max_entries_per_task: 20, max_entry_bytes: 4000 };
const NOW = "2026-12-11T10:00:00.000Z";

function useDir(t, prefix = "sf-inbox-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}

// Directorio de tarea con una fuente de cada tipo.
function fullTaskDir(t) {
  const dir = useDir(t);

  writeJsonFile(path.join(dir, "remediation.json"), {
    schema_version: 2,
    history: [
      { attempt: 1, source_stage: "QA", signatures: ["test:test_failed::suma"] },
      { attempt: 2, source_stage: "RISK_ASSESSOR", human: true, instructions: "Usar la cookie real.", signatures: [] },
      { attempt: 3, source_stage: "QA", signatures: ["test:test_failed::suma"] }
    ]
  });
  writeJsonFile(path.join(dir, "decision.json"), { decision: "REJECT", reason: "No es lo pedido." });
  writeJsonFile(path.join(dir, "attempts", "000", "code.json"), {
    report: { plan_conflicts: [{ requirement: "R1", conflict: "C1", evidence: "E1" }] }
  });
  writeJsonFile(path.join(dir, "code.json"), {
    report: {
      plan_conflicts: [
        { requirement: "R1", conflict: "C1", evidence: "E1 otra vez" },
        { requirement: "R2", conflict: "C2", evidence: "E2" }
      ]
    }
  });
  writeJsonFile(path.join(dir, "attempts", "001", "escalation.json"), {
    source_stage: "SECURITY",
    reasons: [`${REPEATED_PROBLEM_REASON}finding:SECURITY:src/a.mjs:XSS`, "Otro motivo"]
  });
  writeJsonFile(path.join(dir, "reviewer.json"), {
    deferred_findings: [{
      id: "REV-001", severity: "MEDIUM", category: "CORRECTNESS",
      file: "src/a.mjs", line: 12, description: "Caso borde.", recommendation: "Validar."
    }]
  });
  writeJsonFile(path.join(dir, "qa.json"), {
    pending_manual_verification: [{ id: "CA2", criterion: "CA2: se ve bien.", evidence: "Requiere navegador." }]
  });

  return dir;
}

// ---- collectCandidates y mergeInbox ------------------------------

test("collectCandidates: una entrada por fuente, en orden fijo y sin repetidas", t => {
  const candidates = collectCandidates(fullTaskDir(t));

  assert.deepEqual(candidates.map(item => item.source), [
    "decision_return",
    "decision_reject",
    "plan_conflict",
    "plan_conflict",
    "repeated_problem",
    "repeated_problem",
    "deferred_finding",
    "manual_verification"
  ]);

  const [ret, reject, conflict1, conflict2, repeated1, repeated2, deferred, manual] = candidates;

  assert.equal(ret.text, "Usar la cookie real.");
  assert.equal(ret.author, "persona");
  assert.deepEqual(ret.audience, ["architect", "code"]);
  assert.equal(reject.text, "No es lo pedido.");
  assert.deepEqual(reject.audience, ["architect"]);
  // El mismo conflicto en dos intentos es una sola entrada (la primera).
  assert.match(conflict1.text, /Requisito: R1\nConflicto: C1\nEvidencia: E1$/);
  assert.equal(conflict1.evidence, "attempts/000/code.json");
  assert.match(conflict2.text, /R2/);
  assert.equal(conflict1.author, "agente");
  assert.equal(repeated1.text, "Etapa QA: test:test_failed::suma");
  assert.deepEqual(repeated1.audience, ["code", "qa"]);
  assert.equal(repeated2.text, "Etapa SECURITY: finding:SECURITY:src/a.mjs:XSS");
  assert.deepEqual(repeated2.audience, ["code", "security"]);
  assert.equal(repeated1.author, "factory");
  assert.match(deferred.text, /^MEDIUM REV-001 \(src\/a\.mjs:12\) \[CORRECTNESS\]: Caso borde\.\nRecomendacion: Validar\.$/);
  assert.match(manual.text, /CA2: se ve bien\.\nEvidencia de QA: Requiere navegador\./);
  assert.deepEqual(manual.audience, ["qa"]);

  // Determinista.
  assert.deepEqual(collectCandidates(fullTaskDir(t)), candidates);
});

test("collectCandidates: una tarea sin nada que capturar no produce entradas", t => {
  const dir = useDir(t);
  writeJsonFile(path.join(dir, "remediation.json"), {
    history: [{ attempt: 1, source_stage: "QA", signatures: ["test:a"] }]
  });
  writeJsonFile(path.join(dir, "decision.json"), { decision: "APPROVE", reason: "ok" });
  assert.deepEqual(collectCandidates(dir), []);
});

test("mergeInbox: ids estables, sin repetir, recorte por cantidad y por tamano", t => {
  const candidates = collectCandidates(fullTaskDir(t));
  const task = { task_id: TASK_ID, objective: "Cookies" };

  const first = mergeInbox({
    existing: null,
    task,
    candidates: candidates.slice(0, 3),
    limits: LIMITS,
    now: NOW
  });

  assert.deepEqual(first.added, [`${TASK_ID}#1`, `${TASK_ID}#2`, `${TASK_ID}#3`]);
  assert.ok(first.inbox.entries.every(entry => entry.status === "pending"));

  // Una segunda captura solo agrega lo nuevo, con el siguiente numero.
  first.inbox.entries[0].status = "promoted";
  const second = mergeInbox({
    existing: structuredClone(first.inbox),
    task,
    candidates,
    limits: { ...LIMITS, max_entries_per_task: 6 },
    now: NOW
  });

  assert.deepEqual(second.added, [`${TASK_ID}#4`, `${TASK_ID}#5`, `${TASK_ID}#6`]);
  assert.equal(second.inbox.entries[0].status, "promoted");
  assert.equal(second.inbox.entries.length, 6);
  assert.equal(second.omitted.length, 2);

  // Volver a capturar lo mismo no cambia nada.
  const third = mergeInbox({
    existing: structuredClone(second.inbox),
    task,
    candidates,
    limits: { ...LIMITS, max_entries_per_task: 6 },
    now: NOW
  });
  assert.deepEqual(third.added, []);
  assert.equal(third.omitted.length, 2);

  const long = limitText("á".repeat(100), 50);
  assert.equal(long.truncated, true);
  assert.ok(Buffer.byteLength(long.text) <= 50);
  assert.match(long.text, /recortado por max_entry_bytes/);
  assert.ok(!long.text.includes("�"));
});

// ---- brain-capture.mjs -------------------------------------------

const TWO_CRITERIA = [
  "- [auto] CA1: la suma devuelve el total.",
  "- [manual] CA2: el resultado se ve bien en pantalla."
];

function toAwaitingWithManual(t, repo) {
  repo.toUiUxPending({ planOptions: { criteria: TWO_CRITERIA } });
  repo.runQa(qaReport(repo.changedFiles(), {
    acceptance_criteria: [
      { id: "CA1", criterion: "CA1", status: "MET", evidence: "Prueba suma." },
      { id: "CA2", criterion: "CA2", status: "NOT_VERIFIED", evidence: "Requiere navegador." }
    ]
  }));
  assert.equal(repo.runReviewer(t).json.decision, "PASS");
  repo.ok("risk-assessor.mjs", [repo.taskId]);
  assert.equal(repo.state(), "RISK_ASSESSOR:awaiting_approval");
}

function inboxPath(repo, taskId = repo.taskId) {
  return path.join(repo.root, ".factory", "brain", "inbox", `${taskId}.json`);
}

test("brain-capture: rechaza una tarea en curso", t => {
  const repo = useRepo(t);
  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);

  const result = repo.run("brain-capture.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /sigue en curso/);
  assert.ok(!fs.existsSync(inboxPath(repo)));
});

test("brain-capture: sin nada que capturar no escribe la bandeja", t => {
  const repo = useRepo(t);
  repo.toReviewerPending(t);
  repo.ok("risk-assessor.mjs", [repo.taskId]);
  repo.ok("main.mjs", [repo.taskId]);
  assert.equal(repo.state(), "MAIN:pending");

  const result = repo.run("brain-capture.mjs", [repo.taskId]);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.inbox_file, null);
  assert.deepEqual(result.json.new_entries, []);
  assert.ok(!fs.existsSync(inboxPath(repo)));
});

test("brain-capture: en espera de decision y despues del rechazo, solo agrega lo nuevo", t => {
  const repo = useRepo(t);
  toAwaitingWithManual(t, repo);
  const before = repo.git(["status", "--porcelain"]);
  const task = repo.task();

  const first = repo.run("brain-capture.mjs", [repo.taskId]);

  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.deepEqual(first.json.new_entries, [
    { id: `${repo.taskId}#1`, source: "manual_verification", audience: ["qa"] }
  ]);
  assert.equal(first.json.inbox_file, inboxPath(repo));
  // No cambia la tarea ni el working tree.
  assert.deepEqual(repo.task(), task);
  assert.equal(repo.git(["status", "--porcelain"]), before);

  const inbox = JSON.parse(fs.readFileSync(inboxPath(repo), "utf8"));
  assert.equal(inbox.task_id, repo.taskId);
  assert.equal(inbox.objective, task.objective);
  assert.match(inbox.entries[0].text, /CA2/);

  // Repetir la captura no duplica.
  const again = repo.run("brain-capture.mjs", [repo.taskId]);
  assert.deepEqual(again.json.new_entries, []);
  assert.equal(again.json.total_entries, 1);

  repo.ok("decide.mjs", [repo.taskId, "RECHAZAR", "El diseno no sigue la guia de estilo."]);

  const after = repo.run("brain-capture.mjs", [repo.taskId]);
  assert.deepEqual(after.json.new_entries.map(item => [item.id, item.source]), [
    [`${repo.taskId}#2`, "decision_reject"]
  ]);
  assert.equal(after.json.pending_entries, 2);
});

test("decision-request informa los archivos del brain ignorados (D3)", t => {
  const repo = useRepo(t);
  repo.commit({
    "docs/brain/roto.md": "---\norigen: modelo\n---\n# Roto\n",
    "docs/brain/bien.md": "# Bien\n"
  }, "brain");
  toAwaitingWithManual(t, repo);

  const request = fs.readFileSync(repo.taskFile("decision-request.md"), "utf8");
  assert.match(request, /## Brain del proyecto/);
  assert.match(request, /- docs\/brain\/roto\.md \(ignorado: invalid_front_matter\)/);
  assert.doesNotMatch(request, /bien\.md/);
});

// ---- brain-inbox.mjs y brain-promote.mjs -------------------------

// Repo en main con una bandeja escrita a mano.
function repoWithInbox(t, texts = ["Usar siempre la cookie real.", "Otra leccion."]) {
  const repo = useRepo(t);
  const { inbox } = mergeInbox({
    existing: null,
    task: { task_id: TASK_ID, objective: "Cookies de preferencias" },
    candidates: texts.map((text, index) => ({
      key: `return:${index + 1}`,
      source: "decision_return",
      author: "persona",
      audience: ["architect", "code"],
      text,
      evidence: `remediation.json (intento ${index + 1})`
    })),
    limits: LIMITS,
    now: NOW
  });
  writeJsonFile(inboxPath(repo, TASK_ID), inbox);
  return repo;
}

function promote(repo, ...args) {
  return repo.run("brain-promote.mjs", args);
}

function readInboxEntry(repo, index) {
  return JSON.parse(fs.readFileSync(inboxPath(repo, TASK_ID), "utf8")).entries[index];
}

test("brain-inbox: lista las pendientes y, con --todas, tambien las resueltas", t => {
  const repo = repoWithInbox(t);

  const pending = repo.run("brain-inbox.mjs");
  assert.equal(pending.status, 0, pending.stdout + pending.stderr);
  assert.deepEqual(pending.json.entries.map(item => item.id), [`${TASK_ID}#1`, `${TASK_ID}#2`]);
  assert.equal(pending.json.brain_dir, "docs/brain");
  assert.deepEqual(pending.json.counts, { pending: 2, promoted: 0, discarded: 0 });

  assert.equal(promote(repo, `${TASK_ID}#2`, "--descartar").status, 0);

  assert.deepEqual(repo.run("brain-inbox.mjs").json.entries.map(item => item.id), [`${TASK_ID}#1`]);
  const all = repo.run("brain-inbox.mjs", ["--todas"]).json;
  assert.equal(all.entries.length, 2);
  assert.deepEqual(all.counts, { pending: 1, promoted: 0, discarded: 1 });

  assert.equal(repo.run("brain-inbox.mjs", ["--otra"]).status, 1);
});

test("brain-promote: crea el destino con front matter y la tarea siguiente lo recibe", t => {
  const repo = repoWithInbox(t);

  const result = promote(repo, `${TASK_ID}#1`, "feedback/cookies.md");

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.action, "promoted");
  assert.equal(result.json.destination, "docs/brain/feedback/cookies.md");
  assert.equal(result.json.created, true);

  const content = fs.readFileSync(path.join(repo.root, "docs/brain/feedback/cookies.md"), "utf8");
  assert.match(content, /^---\naudiencia: \[architect, code\]\norigen: factory\nprioridad: 100\n---\n# cookies\n/);
  assert.match(content, new RegExp(`## ${TASK_ID}#1: devolucion de la persona \\(DEVOLVER\\)`));
  assert.match(content, /> Usar siempre la cookie real\./);
  assert.match(content, /- Tarea: SF-20261210-0123456789ab \(Cookies de preferencias\)/);
  assert.match(content, /- Texto escrito por una persona/);

  const entry = readInboxEntry(repo, 0);
  assert.equal(entry.status, "promoted");
  assert.equal(entry.promoted_to, "docs/brain/feedback/cookies.md");
  assert.ok(entry.resolved_at);

  // No hace commit: queda para que la persona lo revise.
  assert.match(repo.git(["status", "--porcelain"]), /docs\//);

  // Ya promovida.
  const twice = promote(repo, `${TASK_ID}#1`, "feedback/cookies.md");
  assert.equal(twice.status, 1);
  assert.match(twice.json.error, /ya fue promovida/);

  // Versionada, la recibe la tarea siguiente.
  repo.git(["add", "docs"]);
  repo.git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "brain"]);
  const init = repo.ok("init-task.mjs", ["Otra tarea"]);
  const brain = fs.readFileSync(init.brain_files.architect, "utf8");
  assert.match(brain, /Usar siempre la cookie real/);
  assert.match(brain, /origen: factory/);
});

test("brain-promote: agrega a un archivo existente y avisa si no llega a la audiencia", t => {
  const repo = repoWithInbox(t);
  repo.commit({
    "docs/brain/convenciones.md": "---\naudiencia: [architect]\n---\n# Convenciones\n\nTexto previo."
  }, "brain");

  const result = promote(repo, `${TASK_ID}#1`, "convenciones.md");

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.created, false);
  assert.deepEqual(result.json.warnings, [
    "docs/brain/convenciones.md no llega a code (audiencia sugerida de la entrada)."
  ]);

  const content = fs.readFileSync(path.join(repo.root, "docs/brain/convenciones.md"), "utf8");
  assert.match(content, /^---\naudiencia: \[architect\]\n---\n# Convenciones\n\nTexto previo\.\n\n## SF-/);
});

test("brain-promote: rechaza destinos invalidos, fuera de main o demasiado grandes, sin efectos", t => {
  const repo = repoWithInbox(t, ["x".repeat(3000), "Corta."]);
  const id = `${TASK_ID}#1`;

  const cases = [
    [[id], /Uso:/],
    [["SF-1#1", "a.md"], /Uso:/],
    [[`${TASK_ID}#9`, "a.md"], /No existe la entrada/],
    [["SF-20261210-ffffffffffff#1", "a.md"], /No hay bandeja/],
    [[id, "../fuera.md"], /Destino invalido/],
    [[id, "/tmp/a.md"], /Destino invalido/],
    [[id, ".oculto/a.md"], /Destino invalido/],
    [[id, "notas.txt"], /debe ser un archivo \.md/],
    [[id, "a.md", "extra"], /Uso:/]
  ];

  for (const [args, pattern] of cases) {
    const result = promote(repo, ...args);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.json.error, pattern, args.join(" "));
  }

  // Un archivo que superaria max_file_bytes.
  repo.commit({ "docs/brain/grande.md": "# Grande\n\n" + "y".repeat(18000) + "\n" }, "brain grande");
  const big = promote(repo, id, "grande.md");
  assert.equal(big.status, 1);
  assert.match(big.json.error, /superaria max_file_bytes/);

  // Un enlace simbolico en la ruta.
  fs.symlinkSync(os.tmpdir(), path.join(repo.root, "docs/brain/enlace"));
  const link = promote(repo, id, "enlace/a.md");
  assert.equal(link.status, 1);
  assert.match(link.json.error, /enlace simbolico/);
  fs.unlinkSync(path.join(repo.root, "docs/brain/enlace"));

  // Fuera de main.
  repo.git(["checkout", "-q", "-b", "otra"]);
  const branch = promote(repo, id, "a.md");
  assert.equal(branch.status, 1);
  assert.match(branch.json.error, /se hace en main/);
  repo.git(["checkout", "-q", "main"]);

  assert.equal(readInboxEntry(repo, 0).status, "pending");
  assert.ok(!fs.existsSync(path.join(repo.root, "docs/brain/a.md")));
});

// ---- hooks/guard-decision.mjs ------------------------------------

function runGuard(input) {
  return spawnSync(
    process.execPath,
    [path.join(PLUGIN_ROOT, "hooks", "guard-decision.mjs")],
    { input: JSON.stringify(input), encoding: "utf8" }
  );
}

test("guard-decision: el modelo no promueve ni toca la bandeja", () => {
  const blocked = [
    { tool_name: "Bash", tool_input: { command: `node /p/scripts/brain-promote.mjs "${TASK_ID}#1" a.md` } },
    { tool_name: "Bash", tool_input: { command: "sed -i s/pending/promoted/ .factory/brain/inbox/x.json" } },
    { tool_name: "Write", tool_input: { file_path: `/repo/.factory/brain/inbox/${TASK_ID}.json`, content: "{}" } },
    { tool_name: "Edit", tool_input: { file_path: `/repo/.factory/brain/inbox/${TASK_ID}.json` } }
  ];

  for (const input of blocked) {
    const result = runGuard(input);
    assert.equal(result.status, 2, JSON.stringify(input));
    assert.match(result.stderr, /brain/);
  }

  const allowed = [
    { tool_name: "Bash", tool_input: { command: "node /p/scripts/brain-inbox.mjs --todas" } },
    { tool_name: "Bash", tool_input: { command: "node /p/scripts/brain-capture.mjs SF-20261210-0123456789ab" } },
    { tool_name: "Write", tool_input: { file_path: "/repo/docs/brain/notas.md", content: "x" } }
  ];

  for (const input of allowed) {
    assert.equal(runGuard(input).status, 0, JSON.stringify(input));
  }
});
