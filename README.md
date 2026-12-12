# Software Factory

[![Tests](https://github.com/LeannDev/software-factoryx/actions/workflows/tests.yml/badge.svg)](https://github.com/LeannDev/software-factoryx/actions/workflows/tests.yml)
![Versión](https://img.shields.io/badge/versión-0.1.0-blue)
![Claude Code](https://img.shields.io/badge/Claude_Code-plugin-orange)
![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-339933)
[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-yellow)](LICENSE)
![Etapa](https://img.shields.io/badge/etapa_1-INPUT_→_MAIN-success)

Plugin de [Claude Code](https://claude.com/claude-code) que convierte un
objetivo de desarrollo en un cambio integrado en `main`, a través de un
flujo multiagente con planificación, implementación, auditorías de
seguridad, UI/UX y QA, revisión independiente con Codex y clasificación de
riesgo. Una persona interviene **solo** cuando el riesgo es alto.

> **Estado:** desarrollo experimental. La Etapa 1 (INPUT → MAIN) está
> completa; CI/CD y STAGING todavía no existen. Ver el [roadmap](docs/roadmap/roadmap.md).

## Contenido

- [Características](#características)
- [Cómo funciona](#cómo-funciona)
- [Requisitos](#requisitos)
- [Instalación](#instalación)
- [Uso](#uso)
- [Configuración del proyecto objetivo](#configuración-del-proyecto-objetivo)
- [Estructura del repositorio](#estructura-del-repositorio)
- [Desarrollo](#desarrollo)
- [Documentación](#documentación)
- [Roadmap](#roadmap)

## Características

- **Flujo completo de INPUT a MAIN**: plan técnico, rama aislada,
  implementación, auditorías, revisión, riesgo e integración con
  `merge --ff-only`.
- **Scripts deterministas como dueños del estado**: una máquina de estados
  con transiciones explícitas; los agentes solo producen informes.
- **Integridad verificable**: un fingerprint SHA-256 del working tree
  encadena todas las etapas posteriores a CODE.
- **Autocorrección acotada**: los bloqueos corregibles vuelven a CODE con
  un `fix-plan.json`, con presupuesto compartido y detección de problemas
  repetidos.
- **Revisión independiente**: Codex revisa en un sandbox de solo lectura,
  sin ver los hallazgos anteriores.
- **Riesgo determinista**: RISK_ASSESSOR combina los informes con una
  política; el riesgo bajo se integra solo y el alto espera a una persona.
- **Perfiles por stack**: Node (`node:test`), Python (`pytest`) y Django
  (`pytest-django`, chequeo de migraciones).
- **Suite de navegador opcional**: pruebas end-to-end con Playwright,
  medidas por la factory con axe-core, control de desborde y capturas en
  360, 390, 768, 1024 y 1366 px, más reglas de diseño mobile first.
- **Nunca instala dependencias, nunca hace push**: verifica el entorno y
  deja la publicación en manos de la persona.

## Cómo funciona

```mermaid
flowchart LR
    IN([INPUT]) --> AR[ARCHITECT] --> BU[BUILDER] --> CO[CODE]
    CO --> SE[SECURITY] --> UX[UI/UX] --> QA[QA] --> RE[REVIEWER<br/>Codex]
    RE --> RA{RISK_ASSESSOR}
    RA -- bajo --> MA([MAIN])
    RA -- alto --> HU{{Persona}}
    HU -- APROBAR --> MA
    HU -- DEVOLVER --> CO
    CO & SE & UX & QA & RE -. bloqueo corregible .-> CO
    CO & SE & UX & QA & RE -. no corregible .-> RA
```

| Etapa | Quién | Resultado |
|---|---|---|
| INPUT | `init-task.mjs` | Tarea, perfil del stack detectado y entorno verificado. |
| ARCHITECT | agente `architect` | `plan.md` con criterios de aceptación `[auto]`/`[manual]`. |
| BUILDER | `prepare-builder.mjs` | Rama `factory/<task_id>`. |
| CODE | agente `code` + `finalize-code.mjs` | Implementación validada y pruebas ejecutadas (unitarias y de navegador). |
| SECURITY | agente `security` | Auditoría de seguridad. |
| UI/UX | agente `ui-ux` | Auditoría de interfaz (si hay cambios de interfaz), con axe y capturas. |
| QA | runner + agente `qa` | Pruebas y evaluación de cada criterio. |
| REVIEWER | Codex (`reviewer.mjs`) | Revisión independiente. |
| RISK_ASSESSOR | `risk-assessor.mjs` | Riesgo bajo o alto, con sus factores. |
| MAIN | `main.mjs` | Commit y `merge --ff-only` en `main`. |

El diagrama completo, con la máquina de estados, está en
[docs/architecture/flowchart.md](docs/architecture/flowchart.md).

## Requisitos

| Herramienta | Para qué | Verificar |
|---|---|---|
| [Claude Code](https://claude.com/claude-code) | Orquestador y agentes | `claude --version` |
| Node.js 22 o superior (CI con 22 y 24) | Scripts de la factory | `node --version` |
| Git | Estado, ramas e integración | `git --version` |
| [Codex CLI](https://github.com/openai/codex) | REVIEWER | `codex --version` |
| `codex-plugin-cc` | Integración de Codex con Claude Code | `/codex:setup` dentro de Claude |

Según el proyecto objetivo:

- **Python**: `pytest` en el entorno del proyecto; en Django, además
  `pytest-django`.
- **Suite de navegador** (opcional): `@playwright/test` y
  `@axe-core/playwright` (Node) o `pytest-playwright` y
  `axe-playwright-python` (Python), con Chromium instalado.

## Instalación

1. **Clonar el plugin**

   ```bash
   git clone https://github.com/LeannDev/software-factoryx.git ~/software-factory
   ```

2. **Verificar que la suite pase**

   ```bash
   cd ~/software-factory
   node --test "tests/**/*.test.mjs"
   ```

3. **Configurar Codex**: iniciar sesión con `codex login`, instalar
   `codex-plugin-cc` y verificarlo con `/codex:setup` dentro de Claude
   Code.

4. **Preparar el proyecto objetivo**: tiene que ser un repositorio Git en
   `main`, limpio, con `.factory/` ignorado.

   ```bash
   cd ~/mi-proyecto
   echo ".factory/" >> .gitignore
   git add .gitignore && git commit -m "chore: ignorar el estado de Software Factory"
   ```

5. **Abrir Claude Code con el plugin cargado**

   ```bash
   claude --plugin-dir ~/software-factory
   ```

6. **(Opcional) Habilitar la suite de navegador**: instalar Playwright y
   axe en el proyecto, agregar `playwright.config.mjs` y un
   `factory.config.json` con `"browser": {"enabled": true}`. Paso a paso
   en la [guía de configuración](docs/guides/configuracion.md#suite-de-navegador-opcional).

## Uso

Dentro de Claude Code, desde el proyecto objetivo:

```text
/software-factory:desarrollo "Agregar un formulario de contacto con validación y pruebas"
```

| Comando | Qué hace |
|---|---|
| `/software-factory:desarrollo "<objetivo>"` | Crea una tarea y ejecuta el flujo completo. |
| `/software-factory:status` | Muestra el plugin y las tareas que esperan una decisión. |
| `/software-factory:decidir <task_id>` | Muestra la decisión pendiente de una tarea de riesgo alto: APROBAR, DEVOLVER (con indicaciones) o RECHAZAR. |

El estado de cada tarea queda en `.factory/tasks/<task_id>/` del proyecto
objetivo: `task.json`, `plan.md`, los informes de cada etapa, los
artefactos de navegador y, si hace falta, `decision-request.md`.

## Configuración del proyecto objetivo

La factory detecta el stack sola (`package.json` → `node`,
`pyproject.toml`/`requirements.txt` → `python-pytest`, `manage.py` →
`python-django`). Un `factory.config.json` versionado en la raíz permite
fijar el perfil, el intérprete, restringir rutas o habilitar el navegador:

```json
{
  "schema_version": 1,
  "profile": "node",
  "browser": { "enabled": true }
}
```

Referencia completa en
[docs/guides/configuracion.md](docs/guides/configuracion.md).

## Estructura del repositorio

```
software-factory/
├── .claude-plugin/plugin.json   Manifiesto del plugin
├── agents/                      Subagentes: architect, code, security, ui-ux, qa
├── skills/                      desarrollo (orquestador), decidir, status
├── scripts/                     Controladores deterministas por etapa
│   └── lib/                     Integridad, perfiles, runners, riesgo, Codex
├── policies/                    Políticas por etapa
│   └── profiles/                Perfiles por stack: node, python-pytest, python-django
├── runtime/                     Fixtures de navegador (Playwright y pytest)
├── prompts/                     Prompt de REVIEWER (Codex)
├── schemas/                     Esquema del informe de REVIEWER
├── hooks/                       Guardia de la decisión humana
├── tests/                       Suite node:test con repos temporales
└── docs/                        Arquitectura, guías, roadmap, tareas y bugs
```

## Desarrollo

```bash
node --test --test-concurrency=8 "tests/**/*.test.mjs"
```

GitHub Actions ejecuta la suite con Node 22 y 24 en cada pull request
y en cada push a `main` ([tests.yml](.github/workflows/tests.yml)).

Los tests recorren el flujo real con informes de ejemplo y ejecutables
falsos (`codex`, `python`, Playwright). Los fixtures de navegador también
se prueban con herramientas reales si se indica dónde están. Detalles,
convenciones y cómo agregar una etapa o un perfil en
[docs/guides/desarrollo.md](docs/guides/desarrollo.md).

## Documentación

| Documento | Contenido |
|---|---|
| [Flujo y máquina de estados](docs/architecture/flowchart.md) | Diagramas y garantías entre etapas. |
| [Arquitectura](docs/architecture/overview.md) | Componentes, scripts y archivos de una tarea. |
| [Configuración](docs/guides/configuracion.md) | Proyecto objetivo, `factory.config.json` y navegador. |
| [Desarrollo](docs/guides/desarrollo.md) | Tests y extensión del plugin. |
| [Roadmap](docs/roadmap/roadmap.md) | Fases completadas y próximos pasos. |
| [Tareas](docs/task/README.md) | Pendientes y diseños completados. |
| [Bugs](docs/bugs/README.md) | Abiertos, resueltos y limitaciones. |

## Roadmap

- [x] Etapa 1: INPUT → MAIN, autocorrección, riesgo y decisión humana
- [x] Perfiles por stack: Node, Python y Django
- [x] Suite de navegador con Playwright y axe-core
- [x] Corrida real completa con navegador
- [ ] Corrida real completa sobre Python y Django
- [x] Repositorio público, CI y licencia MIT
- [ ] Etapa 2: CI/CD y STAGING

Detalle en [docs/roadmap/roadmap.md](docs/roadmap/roadmap.md).

## Licencia

[MIT](LICENSE).
