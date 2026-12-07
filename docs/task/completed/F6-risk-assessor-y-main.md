# Diseño de F6: RISK_ASSESSOR y MAIN

Estado: aprobado con las recomendaciones (D1 no, D2 sí hasta F5, D3 no
integrar, D4 sí, D5 umbrales propuestos) e implementado.

## Diferencias con la propuesta, decididas al implementar

- **D3**: si `main` avanzó, MAIN termina en `MAIN:blocked` en lugar de volver a
  `awaiting_approval`. Una decisión humana no tendría efecto: todas las etapas
  exigen `main == base_commit`, así que la única salida real es relanzar el
  objetivo sobre el `main` actual.
- **Factor nuevo `human_returned`**: después de una devolución humana, el
  resultado vuelve a pedir confirmación de la persona, aunque pase todo.
  Configurable en `policies/risk.json`.
- **El hook también protege escrituras**: bloquea Write/Edit sobre
  `risk.json`, `decision.json`, `escalation.json`, `main.json` y
  `decision-request.md`, para que el orquestador no pueda falsificar una
  clasificación de riesgo bajo.
- **La persona ejecuta `decide.mjs` con el prefijo `!`** (o en una terminal).
  La skill `decidir` muestra la decisión pendiente y el comando, y retoma el
  flujo después; no ejecuta `decide.mjs`, porque el hook lo bloquea desde
  Bash.
- Una devolución humana permite crear archivos nuevos (`allow_new_files`),
  dentro de los prefijos de `policies/code.json`.

## Problema

El flujo termina, en el mejor caso, en `REVIEWER:pending` sin nadie que
decida si el cambio se integra. Y toda detención de la autocorrección (un
`CRITICAL`, un problema repetido, el presupuesto agotado, una disyuntiva que
CODE no puede resolver) termina la tarea en lugar de convertirse en una
decisión.

Objetivo (diagrama `docs/architecture/software_factory_flow.jpg`): que el flujo llegue
siempre a RISK_ASSESSOR. Si el riesgo es bajo, MAIN integra solo. Si es alto,
una persona decide. La persona interviene **solo** ahí.

## Principios

- **RISK_ASSESSOR es determinista**: un script con una política, no un agente.
  La clasificación de riesgo tiene que ser auditable y repetible; los agentes
  ya opinaron en sus informes, y RISK_ASSESSOR solo los combina.
- **Solo una persona aprueba.** Ningún script ni agente puede aprobar un riesgo
  alto (ver "Cómo decide la persona").
- **MAIN integra exactamente lo que se auditó.** Si `main` o el working tree
  cambiaron desde la validación, no integra.
- **MAIN no hace push.** CI/CD y STAGING quedan para después.

## 1. Flujo nuevo

```
REVIEWER:pending ─────────────► RISK_ASSESSOR ──► riesgo bajo ──► MAIN ──► integrado
                                     │
<etapa>:blocked ── ESCALATE ────────►├──► riesgo alto ──► espera a una persona
(STOP no técnico)                    │                        │
                                     │          ┌─────────────┼──────────────┐
                                     │      APROBAR       DEVOLVER        RECHAZAR
                                     │         │         (con indicaciones)    │
                                     │       MAIN        CODE:running      terminada
```

## 2. Escalamiento: STOP pasa a ser ESCALATE o STOP

`remediation.mjs` separa sus motivos de detención en dos grupos:

| Grupo | Motivos | Decisión |
|---|---|---|
| Técnicos | integridad, entorno Git modificado, política inválida, tarea v1, informes inválidos | `STOP` (como hoy: la tarea termina) |
| De criterio | `CRITICAL` en revisión humana, problema repetido, presupuesto agotado, CODE informó `BLOCKED`, hallazgo fuera de los archivos modificados, criterio sin evaluar, timeout | `ESCALATE` |

Con `ESCALATE`, `remediation.mjs` escribe `escalation.json` (etapa de origen,
motivos, problemas abiertos) y la skill continúa con RISK_ASSESSOR. Una
escalación es siempre **riesgo alto**.

Los errores técnicos siguen terminando la tarea: no son decisiones que una
persona pueda tomar con información confiable, porque los informes no
coinciden con el código.

## 3. RISK_ASSESSOR (`scripts/risk-assessor.mjs`, `policies/risk.json`)

Entradas: todos los informes normalizados, `remediation.json`,
`escalation.json` si existe, y el snapshot actual.

Salida: `risk.json` con `level` (`LOW` | `HIGH`), la lista de factores que
lo determinaron y un resumen para la persona, `decision-request.md`, cuando
el nivel es `HIGH`.

Factores de riesgo alto (cada uno configurable en `policies/risk.json`):

| Factor | Valor propuesto |
|---|---|
| La tarea llegó escalada | siempre alto |
| Verificaciones manuales pendientes (`pending_manual_verification`) | alto (ver decisión D2) |
| Hallazgos MEDIUM o mayores no bloqueantes en cualquier etapa | alto |
| Correcciones usadas | alto si son más de 2 |
| Archivos modificados | alto si son más de 10 |
| Líneas modificadas | alto si son más de 400 |
| Rutas sensibles | alto si algún archivo coincide con `**/auth/**`, `**/security/**`, `**/payment*/**`, `**/crypto/**`, `**/migrations/**` |
| UI/UX omitido con `UI_UX_REQUIRED: true` | alto (no debería pasar, por defensa) |

Si ningún factor aplica, el riesgo es bajo.

Los hallazgos LOW e INFO no suben el riesgo: se listan en el informe final.

Estado: `REVIEWER:pending | <etapa>:blocked (escalada) → RISK_ASSESSOR:running
→ RISK_ASSESSOR:pending` (bajo) o `RISK_ASSESSOR:awaiting_approval` (alto).
`awaiting_approval` es un estado nuevo.

## 4. Cómo decide la persona

Una skill nueva, `/software-factory:decidir <task_id>`, con
`disable-model-invocation: true` en su frontmatter: Claude Code solo la
ejecuta cuando el usuario la escribe, nunca por iniciativa del modelo.

Muestra `decision-request.md` y pide una de tres decisiones, que registra
`scripts/decide.mjs`:

- **APROBAR**: el riesgo se acepta. `RISK_ASSESSOR:pending` y continúa a MAIN.
  Solo está disponible si la implementación pasó REVIEWER, o si la escalación
  vino de REVIEWER (ver decisión D1).
- **DEVOLVER** con indicaciones escritas por la persona: genera un
  `fix-plan.json` con `source_stage: RISK_ASSESSOR` y las indicaciones, y
  vuelve a `CODE:running`. Es la flecha RISK_ASSESSOR → BUILDER del diagrama.
  No consume el presupuesto automático; tiene un límite propio
  (`max_human_returns: 2`). Después se repite todo desde SECURITY.
- **RECHAZAR**: la tarea termina en `RISK_ASSESSOR:rejected`. La rama queda
  para inspección; no se borra nada.

`decision.json` registra la decisión, el motivo, la fecha y el usuario de Git.

Límite honesto: un script no puede comprobar que quien lo ejecuta es una
persona. La protección es la combinación de la skill invocable solo por el
usuario y la prohibición explícita en la skill del orquestador de ejecutar
`decide.mjs`. Se puede reforzar con un hook `PreToolUse` que bloquee
cualquier comando Bash que invoque `decide.mjs` (ver decisión D4).

## 5. MAIN (`scripts/main.mjs`)

Precondiciones:

- `RISK_ASSESSOR:pending`, con riesgo bajo o con una aprobación registrada.
- El fingerprint actual coincide con el de todas las etapas.
- `main` sigue en `base_commit`. Si avanzó, MAIN no integra y la tarea pasa a
  `awaiting_approval` con el motivo "main avanzó" (ver decisión D3).

Pasos, todos con `execFileSync` y argumentos en arreglo:

1. `git add` de los archivos del snapshot, uno por uno. Nunca `git add -A`.
2. Comprobar que el índice contiene exactamente esos archivos.
3. `git commit` en `factory/<task_id>` con un mensaje generado: un título a
   partir del objetivo, el resumen de etapas y el trailer
   `Software-Factory-Task: <task_id>`.
4. `git checkout main` y `git merge --ff-only factory/<task_id>`. Un solo
   commit sobre `main`, sin commits de merge.
5. Registrar `main.json` con el commit resultante. Estado `MAIN:pending`.

Si algún paso falla, MAIN no intenta reparar: deja todo como está, informa y
la tarea termina en `MAIN:failed`. No hace reset, no borra la rama, no hace
push.

`prepare-builder.mjs` deja de ser "el único lugar que toca ramas": MAIN pasa a
ser el único que hace commit y merge. Se actualizan CLAUDE.md y la skill.

## 6. Cambios por archivo

- `scripts/update-task.mjs`: transiciones nuevas, estado `awaiting_approval`
  y `rejected`, checks de `risk.json`, `decision.json` y `main.json`.
- `scripts/remediation.mjs`: decisión `ESCALATE` y `escalation.json`.
- `scripts/risk-assessor.mjs`, `scripts/decide.mjs`, `scripts/main.mjs`: nuevos.
- `policies/risk.json`, `policies/main.json`: nuevas.
- `skills/desarrollo/SKILL.md`: etapas 9 y 10, ESCALATE en Autocorrección,
  resultado final.
- `skills/decidir/SKILL.md`: nueva, solo invocable por el usuario.
- `skills/status`: mostrar las tareas que esperan una decisión.
- Tests: clasificación de riesgo, cada factor, escalaciones, las tres
  decisiones, MAIN con éxito, MAIN con `main` avanzado, índice con archivos de
  más, ausencia de push.

## Decisiones pendientes

- **D1. ¿Se puede aprobar una escalación anterior a REVIEWER?** Por ejemplo,
  un `CRITICAL` de SECURITY. Aprobarla integraría código que QA y Codex no
  revisaron. Propuesta: no. En esos casos solo se puede DEVOLVER o RECHAZAR.
  Una variante más flexible, "aceptar el hallazgo y continuar con las etapas
  siguientes", queda para después si hace falta.
- **D2. ¿Las verificaciones manuales pendientes son riesgo alto?** Si lo son,
  casi toda tarea con interfaz va a pedir una persona hasta que exista F5.
  Propuesta: sí hasta F5, porque nadie las comprobó; F5 va a convertir la
  mayoría en `[auto]`. La alternativa es tratarlas como riesgo bajo y
  listarlas en el informe.
- **D3. ¿Qué hace MAIN si `main` avanzó?** Propuesta: no integra y pide una
  decisión. Hacer rebase cambiaría el árbol que se auditó.
- **D4. ¿Agregar el hook que bloquea `decide.mjs` desde Bash?** Propuesta: sí;
  es poco código y cierra la vía por la que el orquestador podría aprobarse a
  sí mismo.
- **D5. Umbrales**: más de 2 correcciones, más de 10 archivos, más de 400
  líneas y las rutas sensibles listadas. Son un punto de partida para afinar
  con corridas reales.
