# B-106 - DEVOLVER no podía autorizar archivos existentes que la tarea no tocó

Estado: resuelto (detectado en una corrida real en `factory-lab`).

## Síntoma

Tarea `SF-20261211-60770f41-8b5`. La persona devolvió la tarea con
DEVOLVER e indicó "quitá lo de contenido provisional". CODE lo quitó de
`src/politica-cookies.html`, pero una prueba e2e anterior a la tarea,
`tests/e2e/cookies.spec.mjs:460`, exigía ese texto y empezó a fallar.
CODE no podía actualizarla y lo declaró en `plan_conflicts`.

`remediation.mjs` devolvió RETRY. El orquestador, en vez de invocar a
CODE, le preguntó a la persona cómo seguir: fuera del protocolo, que solo
admite la decisión humana en RISK_ASSESSOR (base 4).

## Causa

- `decide.mjs` armaba los `allowed_files` de DEVOLVER solo con los archivos
  que la tarea ya había modificado. `allow_new_files` permitía crear
  archivos, no editar otros existentes. La persona no tenía forma de
  autorizar la prueba que sus propias indicaciones volvían obsoleta.
- `remediation.mjs` no miraba `plan_conflicts`: reintentaba aunque el fallo
  dependiera de un archivo que la siguiente corrección tampoco autorizaba.
  El reintento no podía funcionar y terminaba en "problema repetido".
- La skill no prohibía de forma explícita que el orquestador consultara a
  la persona; la regla de "solicitar insumos faltantes" lo invitaba.

## Impacto

Callejón sin salida: el reintento fallaba, escalaba a RISK_ASSESSOR, y un
nuevo DEVOLVER volvía a salir con los mismos archivos. APROBAR no estaba
disponible (auditorías incompletas), así que solo quedaba RECHAZAR. Además,
el orquestador improvisó una decisión humana fuera de RISK_ASSESSOR.

## Arreglo

- `decide.mjs <task_id> DEVOLVER --permitir <ruta> "<indicaciones>"`
  (repetible, también `--permitir=<ruta>`, antes del texto): suma archivos
  existentes a `allowed_files`. Cada ruta debe ser relativa y normalizada,
  estar permitida por el perfil y ser un archivo regular del commit base;
  si una falla, no se escribe nada. Queda en `decision.json.permitted_files`
  y en `fix-plan.json.human_permitted_files`, con una restricción para CODE.
  `validate-code.mjs` sigue aplicando las rutas del perfil.
- `remediation.mjs` escala en vez de reintentar cuando CODE declaró un
  conflicto sobre un archivo que un fallo de pruebas nombra (campo `file` o
  texto del detalle), que no está entre los modificados y que existía en el
  commit base (`conflictsOutsideScope` en `lib/remediation.mjs`). El motivo
  y `out_of_scope_files` quedan en `escalation.json` y en `risk.json`, y
  `decision-request.md` propone el comando con `--permitir` y esas rutas.
- La skill `desarrollo` prohíbe preguntarle a la persona durante el flujo
  (salvo el objetivo vacío de INPUT) y aclara que ante RETRY con
  `plan_conflicts` no se consulta. La skill `decidir` y el agente CODE
  documentan `--permitir` y `human_permitted_files`.

## Limitación residual

La prohibición de consultar a la persona es una instrucción de la skill,
no un control determinista. Un hook sobre AskUserQuestion bloquearía
también las preguntas legítimas mientras quede una tarea activa en el
proyecto, y no cubriría las preguntas en texto. Con el arreglo de
`remediation.mjs`, el caso que llevó a improvisar escala por sí solo.

## Test que lo cubre

`tests/out-of-scope.test.mjs`: `conflictsOutsideScope`, reintento sin
conflicto declarado, escalación con conflicto (y comando en
`decision-request.md`), DEVOLVER `--permitir` hasta que CODE corrige la
prueba previa, DEVOLVER sin `--permitir` y validación de rutas sin efectos.
