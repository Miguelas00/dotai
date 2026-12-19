# Diseño: `dotai add` (v0.14.0)

Fecha: 2026-12-19 · Estado: aprobado por Miguel («Puedes empezar»). Preguntas abiertas resueltas por Claude con la opción prudente: solo GitHub; solo reglas y skills (sin MCP).

## Por qué

Compartir reglas y skills entre proyectos y equipos sin copiar a mano. Es el último proyecto de la hoja de ruta y el más delicado: trae contenido de internet que luego leerán agentes con permisos en el equipo.

## Enfoques

- **Elegido:** API REST de GitHub con el `fetch` de Node (árbol del commit + blobs). Sin dependencias, sin git, y cada blob se verifica con su hash git.
- Descartado: `git clone`: exige git, descarga el repositorio entero y ejecuta hooks/config de git.
- Descartado: tarball de codeload: necesita un lector de tar propio y descarga todo el repositorio.

## Uso

`dotai add <origen> [--ref <rama|etiqueta|commit>] [--as <nombre>] [--yes] [--force] [-g] [-d <dir>]`

Orígenes: `owner/repo/ruta`, `github:owner/repo/ruta`, `https://github.com/owner/repo/tree|blob/<ref>/<ruta>` (en la URL la ref es un solo segmento; para refs con `/` se usa `--ref`). Sin ruta = raíz del repositorio.

Tipo: ruta a un `.md`/`.mdc` → regla en `.dotai/rules/<nombre>.md`; carpeta con `SKILL.md` → skill en `.dotai/skills/<nombre>/`; carpeta con varias skills debajo → error que las lista con el comando exacto para cada una.

## Seguridad

- Solo `https://api.github.com`; owner/repo/ruta validados (sin `..`, `.`, `\`, segmentos vacíos).
- La ref se resuelve a un SHA de commit y todo se descarga de ese commit.
- Límites: 100 archivos, 512 KiB por archivo, 2 MiB en total; error si el árbol viene truncado.
- Se rechazan enlaces simbólicos y submódulos; rutas confinadas al destino.
- Cada blob se comprueba con su SHA-1 git antes de usarlo.
- Bloquean: Unicode oculto en archivos de texto, secretos reconocibles, `SKILL.md` sin `name`/`description`.
- Avisos en la vista previa: scripts (extensiones ejecutables o modo 100755) y `name` distinto del nombre de carpeta.
- Vista previa (origen, commit, archivos, tamaños, scripts) y confirmación; sin terminal interactiva exige `--yes`.
- Nunca ejecuta lo descargado. No sobrescribe sin `--force`.
- `GITHUB_TOKEN`/`GH_TOKEN` se usa si existe (repos privados, límite de peticiones) y nunca se escribe ni se muestra.

## Registro

`.dotai/sources.json` (validado con Zod): por cada destino (`rules/x.md`, `skills/y`) guarda origen, ruta, ref pedida, commit y SHA-256 de cada archivo. Si existe `.dotai/lock.json`, se regenera tras añadir (el usuario ya confirmó el contenido).

## Fuera de alcance

Otros hosts, servidores MCP, `dotai update`, selección interactiva entre varias skills.
