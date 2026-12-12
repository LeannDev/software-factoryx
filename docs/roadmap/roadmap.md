# Roadmap

Estado de la Etapa 1 (flujo de INPUT a MAIN) y próximos pasos. El detalle
histórico de cada fase, con sus decisiones, está en
[plan-mejoras.md](plan-mejoras.md).

## Etapa 1: cerrada (2026-12-12)

| Fase | Contenido | Estado | Diseño |
|---|---|---|---|
| F0 | Tests propios y lib compartida | Completada | [plan-mejoras.md#f0](plan-mejoras.md#f0-base-tests-propios-y-lib-compartida) |
| F1 | Encabezados del plan y umbral de QA | Completada | [plan-mejoras.md#f1](plan-mejoras.md#f1-arreglos-rápidos) |
| F2 | Criterios `[auto]`/`[manual]` | Completada | [plan-mejoras.md#f2](plan-mejoras.md#f2-criterios-automanual) |
| F3 | Autocorrección en CODE, UI/UX y QA | Completada | [F3-autocorreccion.md](../task/completed/F3-autocorreccion.md) |
| F3.1 | REVIEWER en la autocorrección | Completada | [plan-mejoras.md#f31](plan-mejoras.md#f31-reviewer-en-la-autocorrección) |
| F6 | RISK_ASSESSOR, decisión humana y MAIN | Completada | [F6-risk-assessor-y-main.md](../task/completed/F6-risk-assessor-y-main.md) |
| F4 | Perfiles por stack (Node, Python, Django) | Completada | [F4-perfiles-por-stack.md](../task/completed/F4-perfiles-por-stack.md) |
| F5 | Suite de navegador (Playwright y axe-core) | Completada | [F5-navegador.md](../task/completed/F5-navegador.md) |

Orden de ejecución: F0, F1, F3, F2, F3.1, F6, F4, F5.

## Cierre de la Etapa 1

- Corrida real del flujo completo con la suite de navegador
  ([002](../task/completed/002-corrida-real-navegador.md)): ocho tareas
  de `factory-lab` llegaron a MAIN.
- `// @ts-check` en `scripts/lib/codex-runner.mjs`
  ([003](../task/completed/003-ts-check-codex-runner.md)).
- Repositorio remoto y publicación
  ([004](../task/completed/004-repositorio-remoto.md)).

La corrida real sobre Python y Django
([001](../task/pending/001-corrida-real-django.md)) no bloquea el cierre:
los perfiles están probados con un intérprete falso y con pytest real en
el camino JUnit. Es el siguiente paso.

## Próximo: corrida real sobre Python y Django

- [001](../task/pending/001-corrida-real-django.md): el flujo completo
  con agentes sobre un proyecto `python-pytest` y otro `python-django`.

## Brain del proyecto (F7)

| Parte | Contenido | Estado | Diseño |
|---|---|---|---|
| F7a | Lectura: `docs/brain/` versionado, entregado a cada agente | Completada | [F7-brain-capa-1.md](../task/completed/F7-brain-capa-1.md) |
| F7b | Captura en la bandeja y promoción por la persona | Completada | [F7-brain-capa-1.md](../task/completed/F7-brain-capa-1.md) |

La capa 1 está cerrada: los dos hitos se cumplieron en `factory-lab`
(sección 11 del diseño). Las capas siguientes del brain (bases de
conocimiento, servidores MCP, memoria persistente) todavía no están
diseñadas.

## Mejoras surgidas del laboratorio

- Texto propio al promover una entrada del brain
  ([005](../task/pending/005-texto-propio-al-promover.md)).
- Métricas de riesgo de las tareas
  ([006](../task/pending/006-metricas-de-riesgo.md)).
- Límite de líneas separado para código y pruebas
  ([007](../task/pending/007-limite-de-lineas-codigo-y-pruebas.md)),
  según lo que muestren las métricas.
- Bug [B-107](../bugs/open/B-107-oscilacion-entre-correcciones.md).
  ~~[B-108](../bugs/resolved/B-108-vez-veces-en-decision-request.md)~~:
  resuelto.

## Etapa 2: propuesta

Según el diagrama original ([flowchart](../architecture/flowchart.md)), lo
que sigue a MAIN todavía no está implementado:

- **CI/CD**: ejecutar la suite del proyecto objetivo en un pipeline después
  de MAIN, y devolver los fallos a la factory como una tarea nueva.
- **STAGING**: desplegar en un entorno de prueba y verificar con la suite
  de navegador contra la URL real.
- **Distribución del plugin**: publicarlo en un marketplace de Claude Code
  en lugar de cargarlo con `--plugin-dir`.

## Fuera de alcance por ahora

- Reescribir la factory en otro lenguaje: Node está garantizado donde corre
  Claude Code, no choca con los entornos de los proyectos objetivo y
  permite iterar sin compilar.
- Usar la extensión Claude in Chrome dentro del pipeline: no es
  determinista y opera sobre el navegador real del usuario. Sirve para
  verificar a mano los criterios `[manual]`.
