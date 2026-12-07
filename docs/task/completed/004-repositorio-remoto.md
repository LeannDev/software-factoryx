# 004 - Repositorio remoto y publicación

Estado: completada.

## Resultado

- Repositorio público: https://github.com/LeannDev/software-factoryx
- Historial limpiado antes de publicar: email de autor reemplazado por el
  noreply de GitHub y metadatos de Canva quitados de la imagen del
  diagrama, en todas las versiones.
- CI con GitHub Actions (`.github/workflows/tests.yml`): sintaxis de los
  scripts y suite completa con Node 22 y 24.
- Licencia MIT (`LICENSE`).

## Pendiente fuera del repositorio

Proteger `main` con un ruleset (Settings → Rules → Rulesets): restringir
borrados, bloquear force push, exigir pull request, historial lineal y,
con la CI ya activa, exigir que pasen los checks `node 22` y `node 24`.
