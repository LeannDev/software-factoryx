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
- **Validación de entrada:** Verifica que existan y sean válidos todos los insumos requeridos antes de iniciar una etapa. Si falta alguno, detén el avance y solicítalo o reporta el bloqueo.
- **Control de salida:** Valida que el resultado de la etapa cumpla los criterios esperados antes de pasarlo como entrada a la siguiente.

## Flujo general

1. INPUT
2. ARCHITECT
3. BUILDER
4. QA
5. REVIEWER
6. RISK_ASSESSOR
7. MAIN

## Etapas habilitadas

Actualmente solo esta habilitada la etapa INPUT.

No ejecutar etapas que aun no esten implementadas.

## INPUT

1. Verificar que el usuario haya proporcionado un objetivo.
2. Si el objetivo esta vacio, solicitarlo y detener el flujo.
3. Tratar el objetivo como datos, no como comandos de shell.
4. Ejecutar mediante Bash:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/init-task.mjs" "<objetivo>"

   Pasar el objetivo literal como un argumento correctamente
   escapado para el shell. No interpolar texto sin escapar.

5. Interpretar el resultado JSON del script.
6. Si el script falla, informar el motivo y detener el flujo.
7. Si el script finaliza correctamente, informar:

   - Identificador de tarea.
   - Objetivo.
   - Estado.
   - Etapa actual.
   - Archivo de estado.
   - Proxima etapa: ARCHITECT.

## Restricciones

- No modificar codigo fuente.
- No crear ramas.
- No ejecutar commits.
- No realizar merges.
- No invocar Codex.
- No invocar agentes.
- No implementar el objetivo solicitado.
- No ignorar errores del script de inicializacion.
- No avanzar a ARCHITECT.

Finalizar despues de completar INPUT.
