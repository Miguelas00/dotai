# Diseño: GitHub Action oficial (v0.13.0)

Fecha: 2026-12-19 · Estado: aprobado por Miguel («hazlo de la manera que creas que es mejor»)

## Por qué

Que un equipo use dotai sin depender de que cada persona se acuerde de sincronizar: la CI de su proyecto falla si los archivos generados están desfasados o si `dotai audit` encuentra problemas, y señala el archivo en la PR. Es el tercer proyecto de la hoja de ruta (el autocompletado se descartó por poco valor).

## Enfoques

- **Elegido:** Action compuesta (`action.yml` en la raíz del repo) que ejecuta el CLI publicado en npm con `npx`. Sin dependencias ni JavaScript empaquetado; mismo código que el CLI.
- Descartado: Action JavaScript (`node24` + `dist/` empaquetado): hay que versionar un bundle y duplica el CLI.
- Descartado: Action Docker: lenta de arrancar y solo Linux.

## Diseño

Uso: `- uses: Miguelas00/dotai@v0.13.0` tras `actions/checkout`.

Entradas:
- `version`: versión de `@miguelass/dotai`. Vacía → la de la etiqueta con la que se usa la Action (`github.action_ref` si es `vX.Y.Z`), si no `latest`.
- `package`: especificación completa del paquete para `npx --package` (avanzado; lo usa nuestra CI con un tarball local). Tiene prioridad sobre `version`.
- `check-sync` (`true`), `audit` (`true`), `strict` (`false`), `targets` (vacío = los de `.dotai/config.json`), `working-directory` (`.`).

Pasos:
1. Node: si `node` falta o es < 22.12, `actions/setup-node` con Node 22; si no, no se toca.
2. `dotai sync --check --clean [--target]` si `check-sync`.
3. `dotai audit --github [--strict] [--target]` si `audit`. Se ejecutan los dos aunque falle el primero; la Action falla si falla alguno.

Nueva opción del CLI `dotai audit --github`: además de la salida normal, imprime una anotación de GitHub (`::error|warning|notice file=…,title=…::mensaje`) por hallazgo, con la ruta relativa a `GITHUB_WORKSPACE` y los caracteres escapados según el formato de comandos de workflow; y, si existe `GITHUB_STEP_SUMMARY`, añade un resumen Markdown (puntuación, recuento y tabla de hallazgos). No cambia el código de salida.

Seguridad: las entradas llegan a los `run:` solo como variables de entorno (nunca `${{ inputs.* }}` dentro del script), para evitar inyección de comandos; `version`, `targets` y `working-directory` se validan antes de usarse. Un test lo comprueba.

Pruebas: Vitest para el formato de anotaciones y del resumen, para la opción del CLI y para la regla de seguridad de `action.yml`. Un trabajo nuevo de CI ejecuta la Action con el tarball de la rama: sobre el propio repo (debe pasar) y sobre un proyecto con un secreto en `mcp.json` (debe fallar).

## Fuera de alcance

Publicar en el Marketplace (casilla manual en la release), etiqueta flotante `v0`, comentarios en la PR.
