# Flujo de Software Factory

El orquestador (`skills/desarrollo/SKILL.md`) ejecuta las etapas en orden
estricto. Cada etapa la controla un script determinista; los agentes solo
producen informes. La persona interviene únicamente cuando RISK_ASSESSOR
clasifica el resultado como riesgo alto.

![Diagrama original del flujo](software_factory_flow.jpg)

## Etapas

```mermaid
flowchart TD
    IN([INPUT<br/>init-task.mjs<br/>perfil del stack y entorno]) --> AR[ARCHITECT<br/>agente architect<br/>plan.md]
    AR --> BU[BUILDER<br/>prepare-builder.mjs<br/>rama factory/&lt;task_id&gt;]
    BU --> CO[CODE<br/>agente code + finalize-code.mjs<br/>pruebas unitarias y de navegador]
    CO --> SE[SECURITY<br/>agente security]
    SE --> UX{UI/UX<br/>requerido?}
    UX -- no --> QA
    UX -- sí --> UXA[UI/UX<br/>agente ui-ux<br/>axe + capturas]
    UXA --> QA[QA<br/>runner + agente qa<br/>criterios auto/manual]
    QA --> RE[REVIEWER<br/>Codex en sandbox read-only]
    RE --> RA{RISK_ASSESSOR<br/>riesgo}
    RA -- bajo --> MA([MAIN<br/>commit + merge --ff-only])
    RA -- alto --> HU{{Persona<br/>/software-factory:decidir}}
    HU -- APROBAR --> MA
    HU -- DEVOLVER --> CO
    HU -- RECHAZAR --> RJ([Rechazada])

    CO -. bloqueo .-> RM[[Autocorrección<br/>remediation.mjs]]
    SE -. bloqueo .-> RM
    UXA -. bloqueo .-> RM
    QA -. bloqueo .-> RM
    RE -. bloqueo .-> RM
    RM -- RETRY --> CO
    RM -- ESCALATE --> RA
    RM -- STOP técnico --> ST([Detenida])
```

- **RETRY**: el problema es corregible (hallazgo, criterio no cumplido,
  prueba fallida, violación de accesibilidad). CODE recibe `fix-plan.json`
  y, después de corregir, se repite todo desde SECURITY hasta REVIEWER.
- **ESCALATE**: no es corregible automáticamente (hallazgo `CRITICAL`,
  problema repetido, presupuesto agotado, disyuntiva del plan, tiempo
  agotado). Llega a RISK_ASSESSOR como decisión de riesgo alto.
- **STOP**: error técnico (integridad del working tree, entorno
  incompleto, informes inválidos). La tarea termina.

## Máquina de estados

`task.json` guarda `stage` y `status`. `pending` significa "etapa terminada,
lista para la siguiente". Las únicas transiciones válidas están en el mapa
`transitions` de `scripts/update-task.mjs`.

```mermaid
stateDiagram-v2
    [*] --> INPUT_pending
    INPUT_pending --> ARCHITECT_running
    ARCHITECT_running --> ARCHITECT_pending
    ARCHITECT_running --> ARCHITECT_blocked
    ARCHITECT_pending --> BUILDER_running
    BUILDER_running --> BUILDER_pending
    BUILDER_pending --> CODE_running
    CODE_running --> CODE_pending
    CODE_running --> CODE_blocked
    CODE_pending --> SECURITY_running
    SECURITY_running --> SECURITY_pending
    SECURITY_running --> SECURITY_blocked
    SECURITY_pending --> UI_UX_running
    UI_UX_running --> UI_UX_pending
    UI_UX_running --> UI_UX_blocked
    UI_UX_pending --> QA_running
    QA_running --> QA_pending
    QA_running --> QA_blocked
    QA_pending --> REVIEWER_running
    REVIEWER_running --> REVIEWER_pending
    REVIEWER_running --> REVIEWER_blocked
    REVIEWER_pending --> RISK_ASSESSOR_running

    CODE_blocked --> CODE_running: RETRY
    SECURITY_blocked --> CODE_running: RETRY
    UI_UX_blocked --> CODE_running: RETRY
    QA_blocked --> CODE_running: RETRY
    REVIEWER_blocked --> CODE_running: RETRY
    CODE_blocked --> RISK_ASSESSOR_running: ESCALATE
    SECURITY_blocked --> RISK_ASSESSOR_running: ESCALATE
    UI_UX_blocked --> RISK_ASSESSOR_running: ESCALATE
    QA_blocked --> RISK_ASSESSOR_running: ESCALATE
    REVIEWER_blocked --> RISK_ASSESSOR_running: ESCALATE

    RISK_ASSESSOR_running --> RISK_ASSESSOR_pending: riesgo bajo
    RISK_ASSESSOR_running --> RISK_ASSESSOR_awaiting_approval: riesgo alto
    RISK_ASSESSOR_awaiting_approval --> RISK_ASSESSOR_pending: APROBAR
    RISK_ASSESSOR_awaiting_approval --> CODE_running: DEVOLVER
    RISK_ASSESSOR_awaiting_approval --> RISK_ASSESSOR_rejected: RECHAZAR
    RISK_ASSESSOR_pending --> MAIN_running
    MAIN_running --> MAIN_pending
    MAIN_running --> MAIN_blocked: main avanzó
    MAIN_pending --> [*]
```

Cada estado `running` puede pasar además a `failed` ante un error
inesperado (omitido en el diagrama).

## Garantías entre etapas

- **Integridad**: cada etapa posterior a CODE exige que el fingerprint
  SHA-256 del working tree coincida con el registrado por las anteriores
  (`scripts/lib/integrity.mjs`). Cualquier cambio después de CODE invalida
  la cadena.
- **Una sola ejecución de navegador por intento**: la suite end-to-end
  corre en `finalize-code.mjs`; UI/UX y QA reutilizan su resultado porque
  el fingerprint no cambió.
- **Integración exacta**: MAIN agrega uno por uno los archivos del
  snapshot auditado y nunca hace push, rebase ni reset.
