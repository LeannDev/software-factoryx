# B-003 - Un archivo de pruebas vacío contaba como prueba exitosa

Estado: resuelto en F4 (`3852454`).

## Síntoma

`minimum_passed_tests: 1` no protegía: un `tests/x.test.mjs` sin pruebas
pasaba la etapa.

## Causa

Node 24 informa un archivo sin pruebas en TAP como `ok 1 - tests/x.test.mjs`
y lo suma a `# pass`.

## Arreglo

`qa-runner.mjs` detecta las pruebas de nivel superior cuyo nombre es un
archivo ejecutado, no las cuenta y produce `empty_test_file`. Tests en
`tests/profile.test.mjs`.
