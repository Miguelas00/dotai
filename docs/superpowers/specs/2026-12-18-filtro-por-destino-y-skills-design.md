# Diseño: filtro por destino, skills en Copilot y rutas nuevas de Antigravity (v0.10.0)

Fecha: 2026-12-18 · Estado: pendiente de aprobación

## Por qué

Miguel quiere que dotai sirva para más cosas, que sea fácil de entender y que siga
siendo seguro. Al investigar los «comandos personalizados» vimos que las
herramientas están convergiendo en las **Agent Skills** como mecanismo único
(una skill también se invoca como `/nombre`):

- Claude Code ha integrado los comandos dentro de las skills; `.claude/commands/` es legado.
- Antigravity ha dejado de recomendar los workflows en favor de las skills y ha pasado de `.agent/` a `.agents/` (sigue leyendo `.agent/`).
- GitHub Copilot ya lee skills en `.github/skills/<nombre>/SKILL.md` y las invoca con `/`.

Así que, en lugar de añadir un concepto nuevo, ampliamos lo que dotai ya tiene.

## Objetivos

1. **Filtro por destino**: una regla o una skill puede indicar a qué herramientas va
   (`targets`) o de cuáles se excluye (`exclude`).
2. **Skills en Copilot**: generar `.github/skills/<slug>/…` (solo ámbito proyecto).
3. **Antigravity al día**: generar reglas y skills en `.agents/` en vez de `.agent/`,
   sin dejar basura ni perder nada del usuario.
4. **Documentación**: explicar en README (inglés y español) que una skill funciona como
   comando `/`, y el nuevo filtro, con ejemplos cortos.

## No objetivos

- Carpeta `.dotai/commands/` o traducción a comandos TOML de Gemini / Markdown de Cursor
  (posible «opción C» futura: `command: true` en una skill).
- Subagentes, hooks o permisos.
- Skills globales de Copilot (`~/.copilot/skills`): Copilot sigue sin soporte `--global`.
- Mover la configuración MCP de Antigravity (`.agent/mcp.json`): no está verificado su nuevo sitio.
- Cambios visuales en la UI más allá de que siga funcionando y muestre los nuevos estados.

## Anti-objetivos (sería un fracaso aunque funcione)

- Que un `sync` borre o sobrescriba un archivo que no lleva el banner de dotai.
- Que un error tipográfico en `targets` haga que una regla desaparezca en silencio.
- Que dos destinos que comparten archivo reciban contenido distinto y uno «gane» sin avisar.
- Romper proyectos existentes: sin `targets`/`exclude`, la salida es idéntica a v0.9.5
  (salvo el cambio de ruta de Antigravity, que es intencionado).

## Enfoques considerados

- **A. «Todo es una skill»** (elegido): filtro por destino + skills en Copilot + rutas de
  Antigravity. Sin conceptos nuevos, en la misma dirección que las herramientas, poca superficie nueva.
- **B. Carpeta `.dotai/commands/`** traducida a 5 formatos: más alcance, pero apuesta por
  un mecanismo que las herramientas abandonan y la traducción de argumentos
  (`$ARGUMENTS`, `{{args}}`, nada) es propensa a errores.
- **C. A + `command: true`** que genere además TOML de Gemini y `.md` de Cursor: se pospone
  hasta que alguien lo pida.

Miguel delegó la elección («haz lo que veas más recomendado»); A es decisión de Claude.

## Diseño

### 1. Filtro por destino

**Sintaxis** (frontmatter de una regla `.dotai/rules/*.md` o de `.dotai/skills/<x>/SKILL.md`):

```yaml
targets: [claude, cursor]     # solo estos
# o
exclude: [copilot]            # todos menos estos
```

Se aceptan las mismas formas que `globs`: lista en línea, lista YAML con guiones o
cadena separada por comas.

**Validación** (con Zod, sobre `TargetNameSchema`), error claro que nombra el archivo:
- nombre de destino desconocido → error (ej.: `Unknown target "claud" in rules/x.md. Supported: …`);
- `targets` y `exclude` a la vez → error;
- `targets: []` → error (casi seguro un descuido).
Los errores hacen fallar `sync`, `diff`, `status` y `audit` igual que un `config.json` inválido.

**Modelo**: `RuleDocument` y `SkillDocument` ganan `targets?: TargetName[]` y
`exclude?: TargetName[]`. `ParsedRuleFrontmatter` los expone. Para skills se reutiliza
el mismo parser leyendo solo el frontmatter de `SKILL.md`.

**Aplicación**: en un único sitio, `generateFilesForTargets` (`src/adapters/index.ts`),
se construye para cada destino un `bundle` filtrado (`rules` y `skills` que aplican a ese
destino) antes de llamar a `adapter.generate`. Los adaptadores no cambian.

**Salida**: `targets`/`exclude` no aparecen en las reglas generadas (el frontmatter de
salida ya se regenera solo con `description/globs/alwaysApply`). En las skills, el
`SKILL.md` se copia tal cual, con esas claves dentro: las herramientas ignoran claves
desconocidas y no reescribir el frontmatter evita errores de escapado y mantiene el
hash del lockfile. *(Decisión de Claude.)*

**Archivos compartidos**: si dos destinos generan la misma ruta (hoy: `.gemini/GEMINI.md`
en global para `gemini` y `antigravity`) con contenido **distinto** por culpa del filtro,
`generateFilesForTargets` lanza un error que nombra la ruta y los destinos, y sugiere
usar el mismo filtro en ambos. Si el contenido es igual, se comparte como ahora.

**Huérfanos**: una skill o regla multi-archivo que deja de aplicar a un destino queda
como huérfana; `status` la marca `orphan` y `sync --clean` la borra solo si lleva banner
(comportamiento actual, que ya cubre este caso).

**Audit**: aviso `info` si `targets`/`exclude` nombra un destino que no está activado en
`config.json` (no hace nada, probablemente es un despiste).

### 2. Skills en Copilot

- `copilotAdapter` llama a `generateSkillFiles(..., 'copilot', '.github/skills')` en ámbito proyecto.
- `SKILL_TARGET_DIRS.copilot = '.github/skills'` para que `status`, la gestión de
  conflictos y `--clean` funcionen igual que en el resto.
- `detect.ts` e `import.ts` leen `.github/skills/` como origen de Copilot.
- La tabla del README pasa de «—» a `.github/skills/<name>/`.

### 3. Antigravity en `.agents/`

- Reglas: `.agents/rules/<slug>.md`; skills: `.agents/skills/<slug>/`.
  `MULTI_RULE_DIRS` y `SKILL_TARGET_DIRS` se actualizan.
- **Lectura legada**: `detect.ts` e `import.ts` leen `.agents/` y también `.agent/`
  (si la misma skill está en ambas con contenido distinto, se usa el flujo de conflicto de import ya existente).
- **Migración segura**: nueva lista `LEGACY_TARGET_DIRS` (`antigravity: { rules: '.agent/rules', skills: '.agent/skills' }`).
  - `status` y `sync` informan de los archivos generados por dotai que quedan en `.agent/`
    como `orphan` (con banner) y dicen «run `dotai sync --clean` to remove legacy files».
  - `sync --clean` los borra **solo si llevan el banner**; los archivos del usuario en
    `.agent/` no se tocan nunca. Si `.agent/rules` o `.agent/skills/<slug>` quedan
    vacíos tras borrar, se elimina el directorio vacío (no `.agent/` si contiene otras cosas, como `mcp.json`).
- Global no cambia (`~/.gemini/config/skills` ya es la ruta actual).

### 4. Documentación y versión

- README.md y README.es.md: sección corta «Skills = slash commands», sección «Per-target
  rules and skills» con los dos ejemplos de arriba, tabla de destinos actualizada y nota
  de migración de Antigravity.
- Versión `0.10.0` en `package.json` (y en los `?v=` de las imágenes del README si procede).

## Pruebas (Vitest, en `tests/`)

- Parser: `targets`/`exclude` en las tres sintaxis; errores por destino desconocido,
  ambos a la vez y lista vacía.
- Generación: regla con `targets: [claude]` aparece en `CLAUDE.md` y no en `GEMINI.md`;
  `exclude` igual; skill con `targets` solo genera en esos destinos.
- Archivo compartido global con contenido distinto → error; con el mismo → compartido.
- Copilot genera `.github/skills/…` con banner; `--clean` borra una skill huérfana con banner y respeta una sin banner.
- Antigravity: salida en `.agents/`; archivos con banner en `.agent/` se marcan y se borran con `--clean`; uno sin banner en `.agent/` sobrevive; `.agent/mcp.json` sobrevive.
- Import desde `.agent/` (legado), `.agents/` y `.github/skills/`.
- Regresión: un proyecto sin `targets`/`exclude` produce exactamente la misma salida que v0.9.5 para todos los destinos menos antigravity y copilot.
- Audit: aviso `info` por destino no activado.

## Seguridad

- No se añaden dependencias.
- Los nuevos campos se validan con Zod; los nombres de destino vienen de una enum cerrada,
  así que no pueden inyectar rutas.
- Las skills en `.github/skills/` pasan por las mismas defensas actuales (Unicode oculto,
  lockfile, banner). Copilot advierte que las skills pueden traer inyecciones: el
  escáner de Unicode ya cubre `SKILL.md` y no cambia.
- Todo borrado sigue exigiendo el banner de dotai.
- Tras implementarlo, segunda opinión de Codex en solo lectura (cambio delicado: borrados y muchos archivos).

## Lo que queda a criterio de quien lo implemente

- Nombres internos de funciones y tipos, y en qué archivo de tests va cada caso.
- Texto exacto de mensajes y del README, siempre que sea corto y en el tono actual.
- Si la UI muestra los filtros como etiquetas: opcional, no bloquea la versión.

## Riesgos abiertos

- Copilot también descubre skills en `.agents/skills/`. Si `antigravity` y `copilot` están
  activos, Copilot podría ver la misma skill dos veces (`.github/skills` y `.agents/skills`).
  Las herramientas suelen deduplicar por nombre, pero no está verificado; se documenta en
  el README y, si da problemas, se puede excluir con el nuevo filtro.
