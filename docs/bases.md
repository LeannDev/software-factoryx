# Bases de Software Factory

Las bases son las reglas que no se negocian. Antes de modificar o crear
cualquier pieza de la factory (script, política, agente, skill, perfil),
hay que comprobar que la cumpla. Si un cambio necesita romper una base, se
discute la base primero; no se hace una excepción en silencio.

Cada base tiene:

- **Reglas**: enunciados concretos y verificables.
- **Por qué**: el problema que evita.
- **Al modificar algo, preguntarse**: checklist para revisar un cambio.
- **Dónde se cumple hoy**: las piezas que la aplican.
- **Huecos conocidos**: dónde todavía no se cumple.

| Base | En una línea |
|---|---|
| [1. Determinista](#1-determinista) | Con las mismas entradas, la misma decisión. |
| [2. Programática](#2-programática) | Scripts con contratos explícitos; el modelo no es la fuente de verdad. |
| [3. Con contexto](#3-con-contexto-nunca-a-ciegas) | Nadie trabaja a ciegas: el conocimiento vive en archivos. |
| [4. Persona solo en riesgo alto](#4-la-persona-interviene-solo-en-riesgo-alto) | Todo bloqueo se corrige o llega a RISK_ASSESSOR. |
| [5. Integrar lo verificado](#5-se-integra-exactamente-lo-que-se-verificó) | MAIN integra el snapshot auditado y nada más. |

## 1. Determinista

Con las mismas entradas, la factory toma la misma decisión.

### Reglas

1. Las decisiones de flujo (transiciones, `PASS`/`BLOCK`,
   `RETRY`/`ESCALATE`/`STOP`, nivel de riesgo, integrar o no) las toma un
   script con una política versionada.
2. Un agente aporta evidencia en un formato validado; su opinión no cambia
   el flujo hasta que un script la valida contra la política. Ejemplo: la
   severidad de una regla de diseño móvil la impone `ui-ux.mjs`, no el
   agente.
3. Un agente puede endurecer un control, nunca relajarlo. Ejemplo: UI/UX
   corre si ARCHITECT lo pide **o** si se detectan archivos de interfaz.
4. Cada decisión queda registrada en la tarea con sus entradas (informe,
   snapshot, política, sha256 del perfil).
5. Políticas y perfiles no cambian durante una tarea; el perfil queda
   fijado con su sha256.
6. La lectura de lo que escribe un modelo es tolerante pero no ambigua:
   encabezados normalizados (`lib/plan.mjs`), secciones duplicadas
   rechazadas.

### Por qué

Una decisión que depende del criterio de un modelo no se puede repetir,
auditar ni testear.

### Al modificar algo, preguntarse

- ¿Este cambio hace que un agente decida algo que antes decidía un script?
- ¿La decisión nueva tiene un test con entradas fijas?
- ¿Quedan registradas las entradas que la produjeron?
- ¿Un agente puede, con este cambio, evitar un control en vez de sumarlo?

### Dónde se cumple hoy

`update-task.mjs` (transiciones), controladores `finalize`,
`remediation.mjs`, `risk-assessor.mjs` con `policies/risk.json`,
`lib/profile.mjs` (`loadTaskProfile` verifica los sha256), `lib/plan.mjs`.

### Huecos conocidos

- [B-101](bugs/open/B-101-registros-del-fixture-falsificables.md): una
  prueba puede escribir registros de axe falsos.
- [B-103](bugs/open/B-103-control-cruzado-por-conteo.md): el control de
  pruebas auditadas compara cantidades, no identificadores.

## 2. Programática

El trabajo avanza por scripts con contratos explícitos, no por
instrucciones sueltas.

### Reglas

1. Cada paso del flujo es un script: recibe argumentos, lee y escribe
   archivos con formato definido e imprime JSON (éxito en stdout,
   `{success:false,error}` en stderr y `exitCode=1`).
2. Los contratos son explícitos y se validan: JSON contra política o
   esquema (`schemas/`), Markdown con secciones obligatorias. Un informe
   inválido no avanza.
3. El estado vive solo en archivos de `.factory/tasks/<task_id>/`, y solo
   lo escriben los scripts. La excepción son los informes de los agentes,
   que el orquestador persiste tal cual.
4. El orquestador solo invoca y transporta: no implementa, no audita, no
   corrige, no interpreta.
5. Cada agente tiene un rol acotado y controlado por código: solo CODE
   escribe, solo en las rutas del perfil y solo con el runner permitido
   (`hooks/guard-code.mjs`). Los demás son de solo lectura.
6. Ningún paso depende de que un modelo "recuerde" algo: todo lo que
   necesita lo recibe en archivos.
7. Procesos siempre con `execFileSync`/`spawnSync`, argumentos en arreglo y
   `shell: false`. Archivos de estado nuevos con `flag: "wx"`.
8. Un contrato se cambia en conjunto: script, política, agente, skill y
   test.

### Por qué

Un paso programático se puede probar sin agentes, reanudar desde su estado
y diagnosticar leyendo archivos. Una instrucción suelta depende de que el
modelo la siga.

### Al modificar algo, preguntarse

- ¿El paso nuevo es un script con entrada y salida definidas, o una
  instrucción para el modelo?
- ¿El formato que agrego se valida antes de usarse?
- ¿Cambié un nombre de archivo o un campo? ¿Actualicé la skill, los
  agentes y los tests?
- ¿El orquestador empieza a decidir o a transformar algo?
- ¿Se puede probar con los informes de ejemplo de `tests/helpers/`?

### Dónde se cumple hoy

`scripts/*.mjs`, `lib/common.mjs` (`printResult`/`printFailure`,
`writeJson` exclusivo), `schemas/reviewer-output.json`,
`hooks/guard-code.mjs`, `skills/desarrollo/SKILL.md`, suite de
`tests/`.

### Huecos conocidos

- [B-105](bugs/open/B-105-informes-persistidos-por-el-orquestador.md):
  los informes de los agentes los escribe el orquestador con Write; nada
  comprueba que los persista sin modificarlos.
- [B-104](bugs/open/B-104-decide-no-verifica-persona.md): un script no
  puede comprobar que lo ejecuta una persona; depende de hooks y de la
  skill.

## 3. Con contexto: nunca a ciegas

Ningún agente trabaja sin el contexto que necesita.

### Reglas

1. El conocimiento vive en archivos, no en la memoria de una sesión.
2. Cada agente recibe el contexto pertinente a su etapa antes de trabajar
   (hoy: `profile-summary.md`, `plan.md`, `fix-plan.json` con el historial
   de correcciones, `existing_tests`, `optional_findings`,
   `plan_conflicts`).
3. Lo que se aprende en una tarea (decisiones, conflictos, errores
   recurrentes) queda disponible para las siguientes, a través del
   *brain*.
4. La selección del contexto que recibe cada agente es determinista y
   queda registrada en la tarea (base 1).
5. Contexto no es instrucción: lo que llega del *brain* o de documentación
   del proyecto informa, pero no relaja controles ni políticas.
6. Excepción deliberada: Codex (REVIEWER) no recibe hallazgos anteriores,
   solo el delta, para que su revisión siga siendo independiente.

### El *brain*

Es la base de conocimiento del **proyecto objetivo**: su arquitectura,
convenciones, decisiones y errores recurrentes.

- **Arquitectura por capas.** Combina archivos versionados, bases de
  conocimiento, servidores MCP y motores de memoria persistente. Se
  construye por etapas, de menos a más, empezando por la capa más simple:
  archivos Markdown versionados en el proyecto.
- **Quién escribe.** La factory, de forma programática (por ejemplo, al
  cerrar una tarea), y una persona, a modo de *feedback*. Cada entrada deja
  constancia de su origen.
- **Cómo se consulta.** ARCHITECT, CODE y los auditores reciben archivos
  Markdown. REVIEWER no, para mantener su independencia.
- **Formato abierto.** Markdown plano y legible, para que más adelante se
  pueda usar con herramientas como Obsidian sin migrar el contenido.
- Las capas siguientes (búsqueda, MCP, memoria persistente) se agregan sin
  romper las bases 1 y 2: lo que llegue a un agente tiene que poder
  reproducirse y quedar registrado en la tarea.

**Estado: parcial.** La capa 1 ([F7](task/completed/F7-brain-capa-1.md))
está completa, con sus hitos probados en una corrida real: lectura (F7a),
y captura en la bandeja y promoción por la persona (F7b). Faltan las capas
siguientes.

### Por qué

Un agente sin contexto repite errores, contradice decisiones anteriores y
gasta correcciones en problemas ya resueltos.

### Al modificar algo, preguntarse

- ¿Qué necesita saber el agente afectado y de qué archivo lo saca?
- ¿Lo que recibe se elige de forma determinista y queda registrado?
- ¿Este cambio genera conocimiento que debería quedar en el *brain*?
- ¿El contexto nuevo puede usarse para saltear un control?

### Dónde se cumple hoy

`init-task.mjs` (`profile-summary.md`, `brain/<agente>.md`),
`lib/brain.mjs`, `policies/brain.json`, `brain-capture.mjs`,
`brain-promote.mjs` (`lib/brain-inbox.mjs`), `lib/correction-context.mjs`,
`remediation.mjs` y `decide.mjs` (`fix-plan.json`), `lib/review-delta.mjs`.

### Huecos conocidos

- La captura depende de que la skill ejecute `brain-capture.mjs` al
  terminar el flujo: si el orquestador no lo hace, se puede ejecutar a
  mano y captura igual (lee lo registrado en la tarea).
- Lo capturado solo llega a los agentes si una persona lo promueve y lo
  versiona.
- La documentación del proyecto objetivo no se usa como fuente de
  contexto.

## 4. La persona interviene solo en riesgo alto

La factory avanza sola; la persona decide solo lo que tiene riesgo alto.

### Reglas

1. Todo bloqueo corregible se corrige automáticamente (`RETRY`) dentro del
   presupuesto de `policies/remediation.json`.
2. Lo que no se puede corregir pero tampoco es un fallo técnico llega a
   RISK_ASSESSOR como decisión (`ESCALATE`): presupuesto agotado,
   conflictos con el plan, verificaciones manuales pendientes.
3. Solo los motivos técnicos detienen la tarea (`STOP`): integridad,
   entorno, auditoría incompleta.
4. La autocorrección tiene que converger: si un problema reaparece tras
   una corrección, se detiene en vez de gastar presupuesto.
5. La persona interviene en un único lugar: `RISK_ASSESSOR:awaiting_approval`,
   con `decision-request.md` que explica qué decidir y por qué.
6. Solo una persona aprueba, devuelve o rechaza. Ningún script ni agente
   puede hacerlo por ella; `DEVOLVER` no consume el presupuesto
   automático.
8. Lo que la persona decide tiene que poder cumplirse: si sus indicaciones
   exigen tocar un archivo existente que la tarea no modificó, lo autoriza
   con `DEVOLVER --permitir` (B-106).
7. Riesgo bajo integra sin intervención.

### Por qué

Una factory que se detiene a preguntar en cada bloqueo no es autónoma; una
que aprueba sola el riesgo alto no es segura.

### Al modificar algo, preguntarse

- ¿Este cambio agrega un punto donde la persona tiene que intervenir fuera
  de RISK_ASSESSOR?
- ¿Un bloqueo nuevo es corregible, escalable o técnico? ¿Está clasificado
  en el adaptador de `remediation.mjs`?
- ¿Puede generar correcciones que no convergen?
- ¿Un reintento puede resolver el problema con los archivos que autoriza?
  Si no, tiene que escalar.
- ¿Algún camino permite que un modelo apruebe un riesgo alto?

### Dónde se cumple hoy

`remediation.mjs` y `lib/remediation.mjs` (adaptadores, `problemSignature`),
`policies/remediation.json`, `risk-assessor.mjs`, `decide.mjs`,
`skills/decidir`, `hooks/guard-decision.mjs`.

### Huecos conocidos

- [B-104](bugs/open/B-104-decide-no-verifica-persona.md): la decisión
  humana depende de hooks y de la skill, no de una verificación del
  script.
- Un `timeout` de la suite de navegador no es corregible por CODE y
  escala, aunque a veces lo cause el código de la tarea.
- Que el orquestador no le pregunte a la persona fuera de RISK_ASSESSOR
  es una regla de la skill, no un control determinista (ver B-106).

## 5. Se integra exactamente lo que se verificó

Lo que llega a `main` es lo que auditaron todas las etapas, ni más ni
menos.

### Reglas

1. Cada etapa posterior a CODE exige que el fingerprint del working tree
   coincida con el de todas las anteriores. Cualquier cambio invalida la
   cadena.
2. Ejecutar pruebas o auditorías no modifica el repo: los artefactos van a
   `.factory/` o a un directorio temporal.
3. MAIN agrega uno por uno los archivos del snapshot auditado, hace commit
   con el trailer `Software-Factory-Task` e integra con `merge --ff-only`.
   Si `main` avanzó, no integra.
4. MAIN nunca hace push, rebase ni reset.
5. La medición la hace la factory, no el código bajo prueba (fixtures de
   `runtime/`).
6. El proyecto puede restringir los controles, nunca relajarlos
   (`factory.config.json`).
7. Todo cambio en la factory va con su test, y la suite queda en verde.

### Por qué

Si lo integrado difiere de lo auditado, las auditorías no valen nada.

### Al modificar algo, preguntarse

- ¿Este cambio escribe en el repo después de CODE?
- ¿Agrega un paso que modifique archivos sin pasar por el snapshot?
- ¿Algo de lo que se mide lo puede alterar el código de la tarea?
- ¿El override del proyecto puede usarse para desactivar un control?
- ¿Tiene su test?

### Dónde se cumple hoy

`lib/integrity.mjs`, checks de `update-task.mjs`, `lib/qa-runner.mjs`
(entorno temporal), `main.mjs`, `runtime/`, `lib/profile.mjs`
(`FACTORY_FORBIDDEN`).

### Huecos conocidos

- [B-101](bugs/open/B-101-registros-del-fixture-falsificables.md): una
  prueba puede falsificar la medición de accesibilidad.
- CI/CD y STAGING no existen: nada verifica lo integrado fuera de la
  máquina local.

## Referencias

- Reparto de responsabilidades: [architecture/overview.md](architecture/overview.md).
- Garantías entre etapas: [architecture/flowchart.md](architecture/flowchart.md).
- Principios por fase (históricos): [F4](task/completed/F4-perfiles-por-stack.md),
  [F5](task/completed/F5-navegador.md),
  [F6](task/completed/F6-risk-assessor-y-main.md).
