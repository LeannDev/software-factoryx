# 004 - Repositorio remoto y publicación

Estado: pendiente.

## Contexto

El repositorio es solo local: no tiene remoto configurado, así que la rama
`feat/reviewer-y-base-de-tests` no se puede publicar.

## Qué hacer

1. Crear el repositorio remoto (por ejemplo, privado en GitHub).
2. `git remote add origin <url>` y
   `git push -u origin feat/reviewer-y-base-de-tests`.
3. Abrir el pull request hacia `main`.
4. Definir la licencia del proyecto.

## Criterio de cierre

La rama publicada y el pull request abierto.
