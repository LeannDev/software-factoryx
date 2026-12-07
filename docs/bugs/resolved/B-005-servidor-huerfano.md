# B-005 - El servidor de Playwright quedaba huérfano tras un corte

Estado: resuelto en F5 (`ab6b44d`).

## Síntoma

Después de un corte por tiempo, `python3 -m http.server 4173` seguía
corriendo y ocupaba el puerto. La corrida siguiente fallaba sin ejecutar
ninguna prueba y se interpretaba como un error del código.

## Causa

La factory mataba al runner de Playwright con `SIGKILL`, pero Playwright
lanza el `webServer` en otra sesión, y tampoco lo cierra con `SIGTERM`.

## Arreglo

- La suite corre a través de `scripts/lib/run-tree.mjs`, que al agotarse el
  tiempo toma la lista de descendientes y los termina a todos.
- Un servidor que no arranca o un puerto ocupado es `environment_error`
  (STOP), no un fallo corregible por CODE.

Tests en `tests/browser.test.mjs` (`run-tree`).
