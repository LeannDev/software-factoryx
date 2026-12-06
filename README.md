# Software Factory

Software Factory multiagente orientada a la automatización
del ciclo de desarrollo de software mediante inteligencia artificial.

## Objetivo

Automatizar la planificación, implementación, seguridad,
control de calidad, revisión de código y evaluación de riesgos,
reduciendo progresivamente la intervención humana.

## Arquitectura

- Claude Code: orquestador principal.
- Codex: agente complementario y revisor independiente.
- Git: control de versiones y aislamiento de cambios.
- Skills: definición de flujos de trabajo.
- Agents: especialistas por dominio.
- Hooks: controles y validaciones automáticas.
- Policies: reglas operativas y clasificación de riesgos.
- Scripts: ejecución de operaciones deterministas.

## Etapa 1

Implementación del flujo desde INPUT hasta MAIN.

Los cambios de bajo riesgo podrán integrarse automáticamente
después de superar las validaciones obligatorias.
Los cambios de alto riesgo requerirán aprobación humana.

## Requisitos

- Claude Code
- Codex CLI
- codex-plugin-cc
- Git
- Node.js

## Uso local

Desde el proyecto de desarrollo:

    claude --plugin-dir /ruta/software-factory

## Comandos disponibles

    /software-factory:status

## Estado

Versión: 0.1.0
Fase: Desarrollo experimental.
