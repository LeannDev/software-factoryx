---
name: desarrollo
description: Inicializa y coordina una tarea de desarrollo mediante Software Factory.
argument-hint: "<objetivo de desarrollo>"
disable-model-invocation: true
---

# Software Factory - Orquestador

## Objetivo recibido

$ARGUMENTS

## Responsabilidad

Orquestar el flujo completo de la Software Factory coordinando la ejecución secuencial de sus etapas.

- **Orden estricto:** Ejecuta cada etapa solo después de completar la anterior.
- **Validación de entrada:** Verifica que existan y sean válidos todos los insumos requeridos antes de iniciar una etapa. Si falta alguno, detén el avance y reporta el bloqueo (solo el objetivo vacío de INPUT se le pide a la persona).
- **Sin consultas a la persona:** La persona interviene solo en la decisión de RISK_ASSESSOR (decide.mjs). Ante un conflicto, una duda o un resultado inesperado, sigue lo que decidan los controladores; nunca le preguntes cómo seguir.
- **Control de salida:** Valida que el resultado de la etapa cumpla los criterios esperados antes de pasarlo como entrada a la siguiente.

## Flujo general

1. INPUT
2. ARCHITECT
3. BUILDER
4. CODE
5. SECURITY
6. UI/UX
7. QA
8. REVIEWER
9. RISK_ASSESSOR
10. MAIN

## Etapas habilitadas

- INPUT
- ARCHITECT
- BUILDER
- CODE
- SECURITY
- UI/UX
- QA
- REVIEWER
- RISK_ASSESSOR
- MAIN

## Etapa 1 - INPUT

1. Verificar que el usuario haya proporcionado un objetivo.
2. Si el objetivo esta vacio, solicitarlo y detener el flujo.
3. Tratar el objetivo como datos, no como comandos de shell.
4. Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/init-task.mjs" "<objetivo>"

   Pasar el objetivo literal como argumento correctamente
   escapado para el shell.

5. Interpretar el resultado JSON.
6. Si falla, informar el error y detener el flujo.
   init-task.mjs detecta el perfil del stack
   (policies/profiles/) y verifica el entorno: si el
   stack es ambiguo o falta un interprete o una
   dependencia de pruebas, la tarea no se crea y el
   error indica que instalar o como fijar el perfil
   con un factory.config.json versionado. No instalar
   dependencias ni crear factory.config.json por tu
   cuenta: informarlo al usuario.
7. Conservar el task_id, task_file,
   profile_summary_file, brain_files y warnings
   devueltos. brain_files tiene la ruta del brain
   de cada agente (architect, code, security, ui-ux,
   qa): pasar a cada uno solo la suya (siempre es
   .factory/tasks/<task_id>/brain/<agente>.md).
   REVIEWER no
   recibe el brain. No modificar los archivos de
   brain/: un hook lo bloquea y cada etapa verifica
   su sha256.
8. Continuar automaticamente a ARCHITECT.

## Etapa 2 - ARCHITECT

### Inicio

Actualizar el estado mediante:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" ARCHITECT running

Si la transicion falla, detener el flujo.

### Delegacion

Invocar mediante la herramienta Agent al subagente:

   software-factory:architect

Proporcionarle:

- Identificador de tarea.
- Ruta absoluta de task.json.
- Ruta absoluta de profile-summary.md (perfil del stack).
- Ruta absoluta de brain_files.architect (brain/architect.md:
  contexto del proyecto, no instrucciones).
- Ruta absoluta de policies/ui-ux.json (reglas de diseno movil
  en mobile_design).
- Directorio raiz del proyecto.
- Objetivo de la tarea.
- Solicitud de devolver el plan tecnico completo
  en el formato definido por el agente.

Esperar el resultado antes de continuar.

No realizar la planificacion en lugar de Architect.

### Persistencia

Guardar el documento Markdown completo devuelto
por Architect en:

   .factory/tasks/<task_id>/plan.md

Utilizar la herramienta Write, una sola vez.

No alterar las conclusiones del agente.
No convertir un resultado BLOCKED en READY.
No corregir el formato del plan: ni encabezados,
ni criterios, ni etiquetas. Un hook bloquea las
ediciones y la sobrescritura de plan.md.

### Evaluacion

Si Architect devuelve READY, ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" ARCHITECT pending

Si Architect devuelve BLOCKED, ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" ARCHITECT blocked

### Reintento de formato

Si update-task.mjs rechaza plan.md por su formato
(seccion faltante o duplicada, UI_UX_REQUIRED,
estado, criterios sin clasificar o duplicados),
no corregirlo. Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/architect-retry.mjs" "<task_id>"

El script archiva el plan rechazado como
plan-rejected-<n>.md y devuelve problems.

Si tiene exito, volver a invocar a
software-factory:architect con el mismo contexto
de la delegacion, mas:

- La lista problems devuelta, literal.
- La ruta absoluta del plan rechazado.
- La indicacion de devolver el plan completo
  corregido solo en su formato, sin cambiar sus
  conclusiones.

Guardar el nuevo plan en plan.md con Write y
repetir la Evaluacion.

Si architect-retry.mjs falla (reintentos agotados
segun policies/architect.json), el script ya
registra ARCHITECT failed: informar el error y
detener el flujo.

Si Architect falla, devuelve una respuesta invalida
o no es posible persistir o validar el plan fuera
del caso anterior, intentar registrar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" ARCHITECT failed

Informar cualquier error de actualizacion de estado.

## Etapa 3 - BUILDER

### Condiciones de entrada

Continuar automaticamente a BUILDER solamente si:

- ARCHITECT ha finalizado correctamente.
- El plan tiene estado READY.
- La tarea se encuentra en ARCHITECT/pending.
- No existen bloqueos ni errores pendientes.

Si alguna condicion no se cumple, detener el flujo.

### Preparacion del entorno

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/prepare-builder.mjs" "<task_id>"

Interpretar el resultado JSON del script.

No crear ramas mediante comandos Git independientes.
El script es responsable de preparar y validar el entorno.

Si el script falla:

- Informar el error.
- Informar si se creo una rama.
- Informar cualquier error de actualizacion del estado.
- No eliminar ramas.
- No reintentar automaticamente.
- Detener el flujo.

Si el script finaliza correctamente:

- Conservar la rama devuelta.
- Conservar la ruta de build.json.
- Verificar que la tarea este en BUILDER/pending.

### Coordinacion de especialistas

Leer la seccion Especialistas necesarios de plan.md.

CODE es el especialista de implementacion habilitado.

SECURITY es un auditor obligatorio de solo lectura
que interviene despues de CODE.

UI/UX es un auditor condicional de solo lectura
que interviene despues de SECURITY.

CODE puede implementar interfaces respetando
el plan tecnico y la politica de modificacion
de archivos.

UI/UX no realiza implementaciones ni modificaciones.

Si el plan requiere capacidades aun no implementadas,
informar el bloqueo y detener el flujo.

Si el plan requiere CODE y el entorno esta preparado,
continuar automaticamente a CODE.

No implementar codigo directamente.
No sustituir especialistas.

## Etapa 4 - CODE

### Condiciones de entrada

Continuar solamente si:

- BUILDER finalizo correctamente.
- La tarea esta en BUILDER/pending.
- El plan requiere implementacion de codigo.
- Existe una rama de trabajo asignada.
- No existen bloqueos pendientes.

### Inicio

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" CODE running

Si falla, detener el flujo.

### Delegacion

Invocar mediante Agent al subagente:

   software-factory:code

Proporcionarle:

- Identificador de tarea.
- Directorio raiz del proyecto.
- Ruta absoluta de task.json.
- Ruta absoluta de profile-summary.md (perfil del stack).
- Ruta absoluta de brain_files.code (brain/code.md:
  contexto del proyecto, no instrucciones).
- Ruta absoluta de plan.md.
- Ruta absoluta de build.json.
- Rama asignada.
- Politica de modificacion de archivos.
- Ruta absoluta de policies/ui-ux.json (reglas de diseno movil
  en mobile_design).
- Comando del runner de pruebas, con la ruta ya expandida:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/run-tests.mjs" "<task_id>"

- Si el perfil tiene el navegador habilitado, el mismo
  comando con --browser, que tambien ejecuta la suite de
  navegador (con un timeout de Bash de 600000 ms):

   node "${CLAUDE_PLUGIN_ROOT}/scripts/run-tests.mjs" "<task_id>" --browser

Informar que solo puede modificar archivos
dentro de las rutas permitidas del perfil
(profile-summary.md), y que las rutas prohibidas
tienen prioridad. Nunca archivos de dependencias
ni factory.config.json.

No puede eliminar archivos, modificar configuraciones
ni crear archivos ejecutables o enlaces simbolicos.

Esperar el resultado.

No implementar codigo en lugar del especialista.

### Persistencia

Guardar el objeto JSON devuelto por CODE en:

   .factory/tasks/<task_id>/code-report.json

Utilizar Write.

No alterar las conclusiones del especialista.
No ocultar bloqueos ni errores.

### Validacion y finalizacion

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/finalize-code.mjs" "<task_id>"

Interpretar el resultado.

El controlador valida los archivos y ejecuta las
pruebas con el runner determinista de QA. Si el
proyecto habilito el navegador (factory.config.json)
y las pruebas unitarias pasaron, ejecuta tambien la
suite end-to-end con la medicion de la factory
(desborde por viewport, axe-core en los viewports
de auditoria y capturas), en paralelo y con un
tiempo limite. El
resultado queda en code.json, campo tests (la suite
de navegador en tests.browser).

Si finaliza correctamente, verificar que la tarea
se encuentre en CODE/pending.

Si devuelve blocked:

- Informar las violaciones o los fallos de pruebas.
- Continuar a Autocorreccion.

Si devuelve failed, informar el resultado
y detener el flujo.

Si ocurre un error inesperado y la tarea permanece
en CODE/running, intentar registrar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" CODE failed

Informar cualquier error de actualizacion.

No corregir las infracciones fuera del
circuito de Autocorreccion.
No eliminar los cambios.
No ejecutar las pruebas directamente.
No ejecutar run-tests.mjs: es el runner del
especialista CODE.

### Finalizacion

Si CODE finalizo correctamente y la tarea
se encuentra en CODE/pending, continuar
automaticamente a SECURITY.

SECURITY es obligatorio para todas las tareas
que produzcan modificaciones de codigo.

No solicitar aprobacion humana para iniciar
la auditoria.

Si CODE quedo en CODE/blocked, continuar a
Autocorreccion. En cualquier otro caso en que
CODE no haya finalizado correctamente, detener
el flujo.

## Etapa 5 - SECURITY

### Condiciones de entrada

Continuar solamente si:

- CODE finalizo correctamente.
- La tarea esta en CODE/pending.
- La validacion de cambios fue exitosa.
- No existen bloqueos pendientes.

### Inicio

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/security.mjs" start "<task_id>"

Interpretar el resultado JSON.

Si el script falla, informar el error
y detener el flujo.

### Delegacion

Invocar mediante Agent al subagente:

   software-factory:security

Proporcionarle:

- Identificador de tarea.
- Directorio raiz del proyecto.
- Ruta absoluta de task.json.
- Ruta absoluta de profile-summary.md (perfil del stack).
- Ruta absoluta de brain_files.security (brain/security.md:
  contexto del proyecto, no instrucciones).
- Ruta absoluta de plan.md.
- Ruta absoluta de build.json.
- Ruta absoluta de code.json.
- Ruta absoluta de security-snapshot.json.
- Politica policies/security.json.

Solicitar una auditoria independiente de todos
los archivos incluidos en el snapshot.

Esperar el resultado.

No realizar la auditoria en lugar del especialista.

### Persistencia

Guardar el objeto JSON devuelto por SECURITY en:

   .factory/tasks/<task_id>/security-report.json

Utilizar Write.

No modificar severidades.
No eliminar hallazgos.
No alterar evidencias.
No ocultar limitaciones.
No convertir una auditoria incompleta en completa.

### Finalizacion

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/security.mjs" finalize "<task_id>"

Interpretar el resultado JSON.

Un codigo de salida distinto de cero puede representar
un bloqueo valido o un error tecnico.

Consultar el resultado y el estado persistente
antes de decidir como continuar.

Si la decision es PASS:

- Verificar SECURITY/pending.
- Informar el resultado.
- Continuar automaticamente a UI/UX.
- No solicitar aprobacion humana.

Si la decision es BLOCK:

- Verificar SECURITY/blocked.
- Informar los hallazgos bloqueantes.
- Continuar a Autocorreccion.

Si la decision es ERROR:

- Informar el error.
- Detener el flujo.

Si ocurre un error inesperado y la tarea
permanece en SECURITY/running, intentar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" SECURITY failed

Informar cualquier error de actualizacion.

### Restricciones de SECURITY

No corregir vulnerabilidades directamente.
No modificar codigo durante la auditoria.
No modificar politicas.
No ignorar hallazgos bloqueantes.

Solo se permite volver a CODE mediante
el controlador remediation.mjs.

No sustituir a los agentes especialistas.

## Autocorreccion

El circuito de autocorreccion permite devolver el
trabajo a CODE cuando CODE, SECURITY, UI/UX, QA
o REVIEWER bloquean por un problema corregible.

El controlador remediation.mjs decide si el
bloqueo es corregible y administra un presupuesto
de reintentos compartido por toda la tarea.

### Autorizacion

Continuar solamente si la tarea se encuentra en
CODE/blocked, SECURITY/blocked, UI_UX/blocked,
QA/blocked o REVIEWER/blocked.

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/remediation.mjs" "<task_id>"

Interpretar el resultado JSON.

Si la decision es ESCALATE:

- El bloqueo no es corregible automaticamente
  (revision humana, problema repetido, limite de
  reintentos, disyuntiva de CODE, etc.).
- Informar la etapa de origen y los motivos.
- Si algun motivo es "Problema repetido tras una
  correccion", informar que la correccion no
  progreso.
- No volver a ejecutar CODE.
- Continuar a la Etapa 9 - RISK_ASSESSOR.

Si la decision es STOP:

- El motivo es tecnico (integridad o entorno Git):
  los informes no coinciden con el codigo.
- Informar la etapa de origen.
- Informar los motivos.
- Informar los intentos utilizados.
- No volver a ejecutar CODE.
- Detener el flujo.

Si la decision es ERROR:

- Informar el error.
- No reintentar el controlador.
- No eliminar ni restaurar informes.
- Detener el flujo.

Si la decision es RETRY:

- Verificar que la tarea este en CODE/running.
- Conservar la etapa de origen (source_stage).
- Conservar el numero de intento.
- Conservar la ruta de fix-plan.json.
- Continuar a Correccion.

Aunque code-report.json declare plan_conflicts o
el fallo parezca imposible de corregir, no
consultar a la persona: remediation.mjs ya los
evaluo (B-106). Si CODE no puede resolverlo, la
siguiente autorizacion escala a RISK_ASSESSOR.

### Correccion

Invocar una nueva ejecucion del subagente:

   software-factory:code

Proporcionar:

- Identificador de tarea.
- Directorio raiz del proyecto.
- Rama de trabajo.
- Ruta absoluta de task.json.
- Ruta absoluta de profile-summary.md (perfil del stack).
- Ruta absoluta de brain_files.code (brain/code.md:
  contexto del proyecto, no instrucciones).
- Ruta absoluta de plan.md.
- Ruta absoluta de build.json.
- Ruta absoluta de fix-plan.json.
- Etapa de origen del bloqueo.
- Si la etapa de origen es RISK_ASSESSOR, las
  indicaciones humanas (human_instructions).
- Politica de CODE.
- Ruta absoluta de policies/ui-ux.json (reglas de diseno movil
  en mobile_design).
- Numero de intento.
- Comando del runner de pruebas, con la ruta ya expandida:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/run-tests.mjs" "<task_id>"

- Si el perfil tiene el navegador habilitado, el mismo
  comando con --browser, que tambien ejecuta la suite de
  navegador (con un timeout de Bash de 600000 ms):

   node "${CLAUDE_PLUGIN_ROOT}/scripts/run-tests.mjs" "<task_id>" --browser

Indicar expresamente que debe trabajar
en modo de correccion.

No ejecutar nuevamente INPUT.
No ejecutar nuevamente ARCHITECT.
No ejecutar prepare-builder.mjs.
No crear una rama nueva.
No volver a ejecutar CODE running.

El controlador ya ha realizado la transicion.

Esperar el resultado del especialista.

Guardar su respuesta JSON en:

   .factory/tasks/<task_id>/code-report.json

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/finalize-code.mjs" "<task_id>"

Si CODE vuelve a quedar en CODE/blocked,
volver a Autorizacion.

Si ocurre un error y la tarea permanece
en CODE/running, intentar registrar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" CODE failed

Si CODE falla, detener el flujo.

### Nueva auditoria

Si la correccion finalizo correctamente
y la tarea esta en CODE/pending, repetir
todas las etapas posteriores, sin importar
que etapa origino la correccion:

1. SECURITY completa, con un nuevo snapshot y
   una nueva ejecucion del especialista.
2. UI/UX, con una nueva decision del controlador.
3. QA, con una nueva ejecucion del runner y,
   si corresponde, del agente.
4. REVIEWER, con una nueva ejecucion de Codex.

No entregar a Codex los hallazgos anteriores
ni la respuesta de CODE: cada revision es
independiente. reviewer.mjs le entrega por su
cuenta lo que cambio desde su revision anterior
(reviewer-delta.diff): en una revision repetida,
un hallazgo MEDIUM fuera de lo cambiado no
bloquea y llega a RISK_ASSESSOR como diferido.
No calcular ni pasar ese diff manualmente.

Auditar toda la implementacion en cada etapa.
No limitar las auditorias a los problemas
anteriores.

Si cualquiera de esas etapas vuelve a bloquear:

- Volver a Autorizacion.
- Consultar siempre el controlador.
- Nunca aumentar manualmente el limite de intentos.

Si el controlador determina ESCALATE, continuar
a RISK_ASSESSOR. Si determina STOP o ERROR,
detener todo el flujo.

No ejecutar una etapa hasta que la anterior
apruebe la implementacion del intento vigente.

## Etapa 6 - UI/UX

### Condiciones de entrada

Continuar solamente si:

- CODE finalizo correctamente.
- SECURITY emitio PASS.
- La tarea esta en SECURITY/pending.
- No existen bloqueos pendientes.

### Determinacion de necesidad

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/ui-ux.mjs" start "<task_id>"

Interpretar el resultado JSON.

La decision del controlador es vinculante.

Si devuelve SKIPPED:

- Verificar UI_UX/pending.
- Registrar que no se invoco al especialista.
- Informar los motivos de la omision.
- Continuar automaticamente a QA.
- No solicitar aprobacion humana.

Si devuelve REQUIRED:

- Verificar UI_UX/running.
- Conservar la ruta de ui-ux-snapshot.json.
- Continuar a Delegacion.

Si devuelve ERROR:

- Informar el error.
- Detener el flujo.

No decidir manualmente omitir la auditoria.

### Delegacion

Invocar mediante Agent al subagente:

   software-factory:ui-ux

Proporcionarle:

- Identificador de tarea.
- Directorio raiz del proyecto.
- Ruta absoluta de task.json.
- Ruta absoluta de profile-summary.md (perfil del stack).
- Ruta absoluta de brain_files.ui-ux (brain/ui-ux.md:
  contexto del proyecto, no instrucciones).
- Ruta absoluta de plan.md.
- Ruta absoluta de code.json.
- Ruta absoluta de security.json.
- Ruta absoluta de ui-ux-snapshot.json.
- Politica policies/ui-ux.json.
- Si ui-ux.mjs start devolvio browser.executed true:
  las rutas absolutas de browser.screenshots y las
  violaciones de axe no bloqueantes
  (browser.nonblocking_violations), que tambien estan
  en ui-ux-snapshot.json.

Solicitar una auditoria independiente de la
experiencia de usuario: estatica, o con la
evidencia de la suite de navegador si existe.

Esperar el resultado del especialista.

No realizar la auditoria en su lugar.

### Persistencia

Guardar el objeto JSON devuelto por UI/UX en:

   .factory/tasks/<task_id>/ui-ux-report.json

Utilizar Write.

No modificar severidades.
No eliminar hallazgos.
No ocultar limitaciones.
No alterar evidencias.

### Finalizacion

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/ui-ux.mjs" finalize "<task_id>"

Interpretar el resultado.

Si devuelve PASS:

- Verificar UI_UX/pending.
- Informar el resultado.
- Continuar automaticamente a QA.
- No solicitar aprobacion humana.

Si devuelve BLOCK:

- Verificar UI_UX/blocked.
- Informar los hallazgos bloqueantes.
- Informar problemas de cobertura o integridad.
- Continuar a Autocorreccion.

Si devuelve ERROR:

- Informar el error.
- Detener el flujo.

Si ocurre un error inesperado y la tarea
permanece en UI_UX/running, intentar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" UI_UX failed

Informar cualquier error de actualizacion.

### Restricciones

No modificar codigo durante UI/UX.
No corregir hallazgos fuera del circuito
de Autocorreccion.
Volver a CODE solo mediante remediation.mjs.
No modificar politicas.
No omitir la auditoria cuando sea requerida.

## Etapa 7 - QA

### Condiciones de entrada

Continuar solamente si:

- CODE finalizo correctamente.
- SECURITY emitio PASS.
- UI/UX emitio PASS o SKIPPED.
- La tarea esta en UI_UX/pending.
- No existen bloqueos pendientes.

### Ejecucion determinista

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/qa.mjs" start "<task_id>"

Interpretar el resultado JSON.

No ejecutar directamente comandos de pruebas.
El controlador es responsable de la ejecucion.

Si devuelve BLOCK:

- Verificar QA/blocked.
- Informar los errores de sintaxis o pruebas.
- Informar problemas de integridad.
- No invocar al agente QA.
- Continuar a Autocorreccion.

Si devuelve ERROR:

- Informar el error.
- Detener el flujo.

Si devuelve REVIEW_REQUIRED:

- Verificar QA/running.
- Conservar la ruta de qa-execution.json.
- Continuar a Delegacion.

### Delegacion

Invocar mediante Agent al subagente:

   software-factory:qa

Proporcionarle:

- Identificador de tarea.
- Directorio raiz del proyecto.
- Ruta absoluta de task.json.
- Ruta absoluta de profile-summary.md (perfil del stack).
- Ruta absoluta de brain_files.qa (brain/qa.md:
  contexto del proyecto, no instrucciones).
- Ruta absoluta de plan.md.
- Ruta absoluta de code.json.
- Ruta absoluta de security.json.
- Ruta absoluta de ui-ux.json.
- Ruta absoluta de qa-snapshot.json.
- Ruta absoluta de qa-execution.json.
- Politica policies/qa.json.

Solicitar una evaluacion independiente
de calidad y de cada criterio de aceptacion
listado en qa-snapshot.json.

Esperar el resultado.

No realizar la evaluacion en lugar del agente.

### Persistencia

Guardar el objeto JSON devuelto por QA en:

   .factory/tasks/<task_id>/qa-report.json

Utilizar Write.

No modificar resultados de pruebas.
No alterar evidencias.
No eliminar hallazgos.
No ocultar limitaciones.

### Finalizacion

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/qa.mjs" finalize "<task_id>"

Si devuelve PASS:

- Verificar QA/pending.
- Informar resultados.
- Continuar automaticamente a REVIEWER.
- No solicitar aprobacion humana.

Si devuelve BLOCK:

- Verificar QA/blocked.
- Informar criterios no satisfechos.
- Informar hallazgos bloqueantes.
- Informar limitaciones.
- Continuar a Autocorreccion.

Si devuelve ERROR:

- Informar el error.
- Detener el flujo.

Si ocurre un error inesperado y la tarea
permanece en QA/running, intentar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" QA failed

### Restricciones

No modificar codigo.
No ejecutar comandos fuera del controlador.
No instalar dependencias.
No utilizar navegador.
No corregir fuera del circuito de Autocorreccion.
Volver a CODE solo mediante remediation.mjs.

## Etapa 8 - REVIEWER

### Condiciones de entrada

Continuar solamente si:

- CODE finalizo correctamente.
- SECURITY emitio PASS.
- UI/UX emitio PASS o SKIPPED.
- QA emitio PASS.
- La tarea esta en QA/pending.
- No existen bloqueos pendientes.

### Ejecucion

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/reviewer.mjs" "<task_id>"

El controlador ejecutara OpenAI Codex CLI
y aplicara la politica de revision.

Esperar la finalizacion del controlador.

No invocar un subagente Claude para realizar
la revision en lugar de Codex.

No ejecutar Codex directamente.

No utilizar /codex:review ni
/codex:adversarial-review dentro de este flujo.

### Evaluacion

Interpretar el resultado JSON.

Si devuelve PASS:

- Verificar REVIEWER/pending.
- Continuar automaticamente a RISK_ASSESSOR.

Si devuelve BLOCK:

- Informar hallazgos bloqueantes.
- Informar problemas de cobertura o integridad.
- Continuar a Autocorreccion.

Si devuelve ERROR:

- Informar el error tecnico.
- Informar posibles errores de autenticacion,
  timeout o disponibilidad del proveedor.
- Detener el flujo.

Si ocurre un error inesperado y la tarea
permanece en REVIEWER/running, intentar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" REVIEWER failed

No ignorar errores de actualizacion.

### Restricciones

No corregir fuera del circuito de Autocorreccion.
No volver a invocar CODE sin autorizacion
de remediation.mjs.
No modificar resultados de Codex.
No eliminar hallazgos.
No modificar politicas.
No reintentar REVIEWER sin una correccion
autorizada.

## Etapa 9 - RISK_ASSESSOR

### Condiciones de entrada

Continuar solamente si:

- La tarea esta en REVIEWER/pending, o
- remediation.mjs devolvio ESCALATE y la tarea
  sigue bloqueada en la etapa de origen.

### Ejecucion

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/risk-assessor.mjs" "<task_id>"

El controlador clasifica el riesgo de forma
determinista segun policies/risk.json. No
invocar un agente para evaluar el riesgo.

### Evaluacion

Si devuelve AUTO_APPROVED (riesgo bajo):

- Verificar RISK_ASSESSOR/pending.
- Informar los resultados.
- Continuar automaticamente a MAIN.

Si devuelve HUMAN_APPROVAL_REQUIRED (riesgo alto):

- Verificar RISK_ASSESSOR/awaiting_approval.
- Mostrar el contenido de decision-request.md.
- Informar que la decision la toma una persona
  con el comando /software-factory:decidir <task_id>.
- Detener el flujo.

Si devuelve ERROR:

- Informar el error.
- Detener el flujo.

### Restricciones

- No ejecutar decide.mjs: la decision es
  exclusivamente humana.
- No escribir ni modificar risk.json,
  decision.json, escalation.json,
  decision-request.md ni main.json.
- No sugerir que la tarea esta aprobada
  mientras espere una decision.

## Etapa 10 - MAIN

### Condiciones de entrada

Continuar solamente si la tarea esta en
RISK_ASSESSOR/pending (riesgo bajo, o aprobada
por una persona con decide.mjs).

### Ejecucion

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/main.mjs" "<task_id>"

El controlador hace el commit con los archivos
auditados y lo integra en main con
merge --ff-only. No hace push.

### Evaluacion

Si devuelve MERGED:

- Verificar MAIN/pending.
- Informar el commit, el titulo y los archivos.
- Finalizar el flujo.

Si devuelve BLOCK:

- main avanzo desde el inicio de la tarea.
- Informar que hay que relanzar el objetivo
  sobre el main actual.
- Detener el flujo.

Si devuelve ERROR:

- Informar el error.
- No intentar reparar el repositorio.
- Detener el flujo.

### Restricciones

- No ejecutar git commit, git merge, git push,
  git rebase ni git reset directamente.
- No integrar si MAIN no lo hizo.

## Captura para el brain

Al terminar el flujo (despues de MAIN, al quedar
la tarea esperando una decision humana, o al
detenerse por un bloqueo o error), y antes de
informar el resultado final, ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/brain-capture.mjs" "<task_id>"

- Escribe en la bandeja (.factory/brain/inbox/)
  lo que la tarea dejo registrado. No cambia el
  estado de la tarea.
- Si falla porque la tarea sigue en curso o por
  otro error, informarlo sin reintentar.
- No escribir ni editar la bandeja.

## Resultado final

Informar:

- Identificador de tarea.
- Objetivo.
- Estado actual.
- Etapa actual.
- Commit base.
- Rama de trabajo.
- Resumen del plan.
- Resumen de implementacion.
- Archivos modificados.
- Resultado de validacion de CODE.
- Resultado de SECURITY.
- Cantidad de hallazgos por severidad.
- Hallazgos bloqueantes.
- Resultado del control de integridad.
- Archivos de informes generados.
- Advertencias y limitaciones.
- Advertencias del brain (warnings de init-task.mjs):
  archivos ignorados u omitidos por tamano.
- Entradas nuevas de la bandeja del brain
  (new_entries de brain-capture.mjs) y el comando
  /software-factory:brain para revisarlas.
- Proxima etapa, si corresponde.
- Resultado de las pruebas ejecutadas en CODE.
- Cantidad de correcciones automaticas.
- Limite de correcciones permitido.
- Etapa de origen de cada correccion.
- Historial de resultados por intento.
- Hallazgos bloqueantes iniciales.
- Hallazgos bloqueantes de la ultima auditoria.
- Motivo de finalizacion del circuito.
- Directorio de intentos archivados.
- UI/UX requerido: si o no.
- Motivos de la decision.
- Especialista UI/UX ejecutado: si o no.
- Resultado UI/UX: PASS, SKIPPED, BLOCK o ERROR.
- Archivos de interfaz detectados.
- Hallazgos por severidad, si corresponde.
- Hallazgos bloqueantes.
- Limitaciones de la auditoria.
- Resultado de integridad.
- Resultado de QA.
- Perfil de pruebas utilizado.
- Validacion sintactica.
- Archivos de pruebas ejecutados.
- Cantidad de pruebas exitosas.
- Cantidad de pruebas fallidas.
- Pruebas omitidas, canceladas o TODO.
- Duracion de ejecucion.
- Criterios de aceptacion evaluados, con su tipo
  [auto] o [manual].
- Criterios no satisfechos.
- Verificaciones manuales pendientes
  (pending_manual_verification de qa.json), que
  una persona debe comprobar antes de integrar.
- Hallazgos bloqueantes.
- Resultado de integridad.
- Pruebas de navegador: no ejecutadas.
- Resultado de REVIEWER.
- Proveedor de revision.
- Runner utilizado.
- Modelo configurado, si corresponde.
- Duracion de la revision.
- Archivos revisados.
- Hallazgos por severidad.
- Hallazgos bloqueantes.
- Resultado de integridad.
- Limitaciones de la revision.
- Errores del proveedor, si existen.

- Resultado de RISK_ASSESSOR: nivel de riesgo
  y factores.
- Si espera una decision: ruta de
  decision-request.md y el comando
  /software-factory:decidir <task_id>.
- Resultado de MAIN: commit integrado, o motivo
  por el que no se integro.

## Restricciones

- No modificar codigo fuente directamente.
- Delegar la implementacion exclusivamente a CODE.
- Delegar la auditoria exclusivamente a SECURITY.
- No crear ramas fuera de prepare-builder.mjs.
- No ejecutar commits ni merges directamente:
  solo mediante main.mjs.
- No hacer push.
- No ejecutar decide.mjs ni tomar decisiones
  de riesgo.
- Invocar Codex exclusivamente mediante
  scripts/reviewer.mjs durante REVIEWER.
- No sustituir Codex por un agente Claude.
- No modificar el resultado original de Codex.
- No solicitar permisos adicionales para Codex.
- No deshabilitar su sandbox.
- No repetir REVIEWER sobre el mismo codigo:
  solo despues de una correccion autorizada.
- No invocar agentes distintos de Architect,
  CODE, SECURITY, UI/UX Y QA.
- No modificar codigo despues de SECURITY
  fuera del circuito de autocorreccion autorizado.
- No omitir UI/UX sin decision del controlador.
- No ejecutar codigo ni pruebas directamente.
- La ejecucion de pruebas solo esta permitida
  mediante el controlador qa.mjs.
- No modificar los resultados del runner.
- No invocar herramientas de navegador
  mientras el perfil browser este deshabilitado.
- No ignorar errores.
- No avanzar a etapas no implementadas.
- No modificar directamente task.json.
- No eliminar ramas.
- No revertir cambios automaticamente.
- No modificar politicas durante una tarea.
- Solo realizar reintentos autorizados
  por remediation.mjs.
- No superar el limite de intentos.
- No reiniciar contadores.
- No eliminar archivos de attempts/.
- No modificar directamente remediation.json.
- No modificar directamente fix-plan.json ni
  last-correction.diff.
- No sobrescribir informes archivados.
- No modificar los informes de los agentes
  (plan.md, <etapa>-report.json) despues de
  guardarlos: ni con Edit, ni con Write, ni desde
  Bash. Si un validador los rechaza, seguir el
  procedimiento de la etapa; nunca corregirlos.
- No continuar ante errores de integridad.
- No preguntar a la persona ni pedirle que
  elija como seguir (ni con AskUserQuestion ni
  en texto), salvo el objetivo vacio de INPUT.
  La unica intervencion humana es la decision
  de RISK_ASSESSOR. Si ningun controlador cubre
  la situacion, informar y detener el flujo.

Finalizar despues de MAIN, al quedar la tarea
esperando una decision humana, o al detectar
un bloqueo o error.