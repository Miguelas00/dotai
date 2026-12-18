# Filtro por destino, skills en Copilot y Antigravity en `.agents/` — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que reglas y skills puedan limitarse a ciertos destinos, que Copilot reciba skills y que Antigravity use `.agents/` migrando sin riesgo desde `.agent/`.

**Architecture:** El parser de frontmatter expone `targets`/`exclude`; el loader los valida con Zod. `generateFilesForTargets` filtra el bundle por destino antes de llamar a cada adaptador (los adaptadores no cambian salvo Copilot y Antigravity). La limpieza de `sync` recorre también directorios legados y solo borra archivos con banner.

**Tech Stack:** TypeScript estricto (ESM, `.js` en imports), Zod v4, Vitest, Node ≥ 20.

**Spec:** `docs/superpowers/specs/2026-12-18-filtro-por-destino-y-skills-design.md`

## Global Constraints

- Sin dependencias nuevas.
- Imports ESM con extensión `.js` explícita.
- Toda entrada externa validada con Zod; finales de línea LF.
- Nunca borrar ni sobrescribir un archivo sin el banner `GENERATED_MD_BANNER`.
- Sin `targets`/`exclude`, la salida es idéntica a v0.9.5 salvo rutas de antigravity y skills de copilot.
- Cada cambio de adaptador u opción con tests Vitest en `tests/`.
- Versión final: `0.10.0`.

## Review Focus

1. Regla con `targets` en la que todos sus destinos están desactivados en `config.json` → no se genera en ningún sitio y `audit` lo avisa (info), sin error. Test en Task 5.
2. `.agent/` con archivos del usuario mezclados con generados → `sync --clean` solo borra los de banner y conserva `.agent/mcp.json` y el directorio si no queda vacío. Test en Task 4.
3. Frontmatter con `targets` en mayúsculas o con espacios (`Targets: [ Claude ]`) → los nombres de destino se normalizan a minúsculas y sin espacios (la clave sigue siendo sensible a mayúsculas, como `globs`). Test en Task 1.
4. `sync --target claude` con una regla `targets: [cursor]` → la regla no aparece y no hay error. Test en Task 2.
5. Proyecto con skills en `.agent/skills` y `.agents/skills` iguales al importar → se importa una sola vez sin pedir conflicto. Test en Task 4.

---

### Task 1: Parsear y validar `targets` / `exclude`

**Files:**
- Modify: `src/core/frontmatter.ts` (`ParsedRuleFrontmatter`, `parseRuleMarkdown`)
- Modify: `src/types.ts` (`RuleDocument`, `SkillDocument`, nuevas utilidades)
- Modify: `src/core/loader.ts` (reglas y skills)
- Test: `tests/target-filter.test.ts` (nuevo)

**Interfaces:**
- Produces:
  - `ParsedRuleFrontmatter.targets?: string[]` y `.exclude?: string[]` (presentes solo si la clave aparece; `[]` si aparece vacía). Mismas tres sintaxis que `globs`; valores en minúsculas y `trim`.
  - `export interface TargetFilter { targets?: TargetName[]; exclude?: TargetName[] }` en `src/types.ts`.
  - `export function resolveTargetFilter(raw: { targets?: string[]; exclude?: string[] }, sourceLabel: string): TargetFilter` — valida con `TargetNameSchema`; lanza `Error` en los tres casos del spec.
  - `export function appliesToTarget(filter: TargetFilter, target: TargetName): boolean`.
  - `RuleDocument` y `SkillDocument` extienden `TargetFilter`.

- [ ] **Step 1: Tests que fallan** en `tests/target-filter.test.ts`:
  - `parseRuleMarkdown('---\ntargets: [claude, cursor]\n---\nx', 's').targets` → `['claude','cursor']`; igual con `targets: claude, cursor` y con lista YAML `targets:\n  - claude\n  - cursor`.
  - `exclude: [Copilot ]` → `['copilot']`.
  - Sin la clave → `targets` y `exclude` son `undefined`.
  - `resolveTargetFilter({targets:['claud']}, 'rules/x.md')` lanza un error que contiene `Unknown target "claud"` y `rules/x.md`.
  - `resolveTargetFilter({targets:['claude'], exclude:['cursor']}, …)` lanza error que contiene `both "targets" and "exclude"`.
  - `resolveTargetFilter({targets:[]}, …)` lanza error que contiene `"targets" is empty`.
  - `appliesToTarget({}, 'zed')` → `true`; `({targets:['claude']}, 'cursor')` → `false`; `({exclude:['cursor']}, 'cursor')` → `false`.
  - Loader (directorio temporal): regla con `targets: [claude]` → `bundle.rules[0].targets` = `['claude']`; skill cuyo `SKILL.md` tiene `exclude: [copilot]` → `bundle.skills[0].exclude` = `['copilot']`; regla con `targets: [claud]` → `loadSourceBundle` rechaza con `Unknown target`.
- [ ] **Step 2:** `npx vitest run tests/target-filter.test.ts` → FAIL.
- [ ] **Step 3: Implementar.** En el parser, `targets`/`exclude` siguen el mismo patrón que `globs` (incluido el modo lista con guiones; generalizar `readingGlobList` a «clave de lista actual»). En el loader, `sourceLabel` es la ruta relativa a `.dotai/` (`rules/x.md`, `skills/foo/SKILL.md`); para skills se pasa el contenido de `SKILL.md` (si existe) a `parseRuleMarkdown` y solo se usan sus `targets`/`exclude`.
- [ ] **Step 4:** `npx vitest run` → todo PASS (72 anteriores + nuevos); `npx tsc --noEmit` sin errores.
- [ ] **Step 5: Commit** `feat: parse and validate per-target filters in rules and skills`.

### Task 2: Aplicar el filtro al generar y detectar choques en archivos compartidos

**Files:**
- Modify: `src/adapters/index.ts` (`generateFilesForTargets`)
- Test: `tests/target-filter.test.ts`

**Interfaces:**
- Consumes: `appliesToTarget`, `TargetFilter` (Task 1).
- Produces: `generateFilesForTargets` sin cambio de firma; lanza `Error` si dos destinos generan la misma ruta con contenido distinto.

- [ ] **Step 1: Tests que fallan** (bundle en memoria como en `tests/adapters.test.ts`):
  - Regla A sin filtro + regla B `targets:['claude']` → `CLAUDE.md` contiene ambas descripciones; `GEMINI.md` y `AGENTS.md` solo A.
  - Regla `exclude:['cursor']` → no existe `.cursor/rules/<slug>.mdc`; sí `.windsurf/rules/<slug>.md`.
  - Skill `targets:['claude']` → archivos solo bajo `.claude/skills/`.
  - `generateFilesForTargets(bundle, ['claude'])` con una única regla `targets:['cursor']` → no lanza y no genera `CLAUDE.md`.
  - Global (`scope 'global'`, destinos `gemini` y `antigravity`) con regla `targets:['gemini']` → lanza error que contiene `.gemini/GEMINI.md`, `gemini` y `antigravity`.
  - Global sin filtros → no lanza y `.gemini/GEMINI.md` tiene `sharedTargets` `['antigravity']` (comportamiento actual).
- [ ] **Step 2:** ejecutar → FAIL.
- [ ] **Step 3: Implementar.** Para cada destino, `adapter.generate({ ...bundle, rules: bundle.rules.filter(r => appliesToTarget(r, t)), skills: bundle.skills.filter(...) }, scope)`. En la deduplicación por ruta, comparar `content` (y `binaryContent` con `Buffer.equals`) y lanzar: `Targets "<a>" and "<b>" both write <ruta> but with different content because of targets/exclude filters. Give the affected rules or skills the same filter for both targets.`
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5: Commit** `feat: apply per-target filters when generating outputs`.

### Task 3: Skills para Copilot

**Files:**
- Modify: `src/adapters/copilot.ts`, `src/adapters/index.ts` (`SKILL_TARGET_DIRS`), `src/core/detect.ts` (`copilot.skillDirs`), `src/commands/import.ts` (lista `skillRootEntries` de proyecto)
- Test: `tests/skills.test.ts`

**Interfaces:**
- Produces: `SKILL_TARGET_DIRS.copilot = '.github/skills'`.

- [ ] **Step 1: Tests que fallan:**
  - `runSync` en proyecto con `.dotai/skills/review/SKILL.md` → existe `.github/skills/review/SKILL.md` con `GENERATED_MD_BANNER`.
  - Global: Copilot sigue sin generar nada.
  - Tras borrar la skill de `.dotai/`, `runSync({clean:true})` borra `.github/skills/review/`; una `.github/skills/manual/SKILL.md` sin banner sobrevive.
  - `runImport` con `.github/skills/foo/SKILL.md` (sin banner) → crea `.dotai/skills/foo/SKILL.md`.
- [ ] **Step 2:** ejecutar → FAIL.
- [ ] **Step 3: Implementar** con `generateSkillFiles(bundle.skills, bundle.config.skillsDir, 'copilot', '.github/skills')` solo en ámbito proyecto.
- [ ] **Step 4:** `npx vitest run` → PASS (ajustar los recuentos de archivos de tests existentes si cuentan salidas de Copilot con skills; no cambiar ningún otro expected).
- [ ] **Step 5: Commit** `feat(copilot): sync skills to .github/skills`.

### Task 4: Antigravity en `.agents/` con migración segura

**Files:**
- Modify: `src/adapters/antigravity.ts` (rutas de proyecto de reglas y skills; `.agent/mcp.json` no cambia)
- Modify: `src/adapters/index.ts` (`MULTI_RULE_DIRS`, `SKILL_TARGET_DIRS`, nuevo `LEGACY_PROJECT_DIRS`)
- Modify: `src/core/detect.ts` (`antigravity.ruleDirs: ['.agents/rules', '.agent/rules']`, `skillDirs: ['.agents/skills', '.agent/skills']`)
- Modify: `src/commands/import.ts` (leer `.agents/rules` y `.agent/rules`; `.agents/skills` y `.agent/skills`)
- Modify: `src/commands/sync.ts` (limpieza de legados, `SyncResult.legacyOrphans`), `src/cli.ts` (aviso en `sync` y `status`), `src/index.ts` (exportar `LEGACY_PROJECT_DIRS`)
- Test: `tests/antigravity-migration.test.ts` (nuevo)

**Interfaces:**
- Produces:
  - `export const LEGACY_PROJECT_DIRS: Partial<Record<TargetName, { rules?: string; skills?: string }>> = { antigravity: { rules: '.agent/rules', skills: '.agent/skills' } }`.
  - `SyncResult.legacyOrphans: string[]` — rutas relativas en directorios legados con banner; se rellena en ámbito proyecto cuando **no** se pasa `clean` (con `clean` se reportan como `deleted` y la lista queda vacía).

- [ ] **Step 1: Tests que fallan:**
  - `runSync` → reglas en `.agents/rules/<slug>.md`, skills en `.agents/skills/<slug>/`; no se crea nada nuevo en `.agent/rules` ni `.agent/skills`.
  - Con `.agent/rules/old.md` (banner), `.agent/rules/mine.md` (sin banner), `.agent/skills/old/SKILL.md` (banner) y `.agent/mcp.json`: `runSync({dryRun:true})` → `legacyOrphans` contiene `.agent/rules/old.md` y `.agent/skills/old/SKILL.md`, y nada se borra.
  - Mismo escenario con `runSync({clean:true})` → se borran los dos con banner y desaparece `.agent/skills/old/`; sobreviven `mine.md`, `.agent/rules/` y `.agent/mcp.json`.
  - Solo archivos con banner en `.agent/rules/` → tras `clean`, `.agent/rules/` ya no existe.
  - `runImport` lee `.agent/rules/x.md` y `.agents/skills/y/SKILL.md`; una skill idéntica en `.agent/skills/z` y `.agents/skills/z` se importa una vez sin conflicto.
  - Global de antigravity sin cambios (`.gemini/config/skills`).
- [ ] **Step 2:** ejecutar → FAIL.
- [ ] **Step 3: Implementar.** En el bloque `if (options.clean)` de `runSync`, recorrer para cada destino `[ruleDirs[target], LEGACY_PROJECT_DIRS[target]?.rules]` y `[skillDirs[target], LEGACY_PROJECT_DIRS[target]?.skills]` (legados solo si `scope === 'project'`), extrayendo los bloques actuales a funciones locales en vez de duplicarlos. Tras borrar reglas legadas, eliminar el directorio de reglas legado si queda vacío (nunca `.agent/` en sí). Sin `clean`, recoger `legacyOrphans` con la misma comprobación de banner. En `cli.ts`, si `legacyOrphans.length > 0`: `Found N legacy dotai files in .agent/. Run \`dotai sync --clean\` to remove them.` en amarillo, en `sync` y `status`.
- [ ] **Step 4:** `npx vitest run` → PASS (actualizar las rutas `.agent/rules|skills` → `.agents/...` en tests existentes; `.agent/mcp.json` se mantiene).
- [ ] **Step 5: Commit** `feat(antigravity): move rules and skills to .agents/ with safe legacy cleanup`.

### Task 5: Audit, README y versión

**Files:**
- Modify: `src/commands/audit.ts` (nuevo `AuditFindingCode` `'inactive-target-filter'`)
- Modify: `README.md`, `README.es.md`, `package.json` (`0.10.0`), `package-lock.json` (campo version)
- Test: `tests/audit.test.ts`

**Interfaces:**
- Consumes: `TargetFilter` en `bundle.rules` / `bundle.skills`.

- [ ] **Step 1: Test que falla:** `config.targets = ['claude','cursor']` y regla con `targets: [gemini]` → `runAudit` incluye un hallazgo `{ code: 'inactive-target-filter', severity: 'info' }` con `file` = la regla y mensaje que nombra `gemini`; la puntuación no cambia frente a la misma regla sin filtro y `--strict` no falla por ello. Igual para `exclude` en una skill.
- [ ] **Step 2:** ejecutar → FAIL.
- [ ] **Step 3: Implementar** el hallazgo (un aviso por archivo, listando los destinos inactivos).
- [ ] **Step 4: Documentar.** En ambos README: tabla de destinos (Copilot skills `.github/skills/<name>/`; Antigravity `.agents/rules/<slug>.md` y `.agents/skills/<name>/`), sección «Per-target rules and skills» con los ejemplos `targets: [claude, cursor]` y `exclude: [copilot]`, nota «Skills = slash commands» (una skill se invoca como `/nombre` en Claude Code, Copilot y Antigravity), nota de migración (`dotai sync --clean` elimina lo generado en `.agent/`) y aviso del posible duplicado en Copilot con `antigravity` activo. Mismo tono y longitud que las secciones actuales.
- [ ] **Step 5:** `npx vitest run && npx tsc --noEmit && npm run build && node dist/cli.js --help` → todo OK.
- [ ] **Step 6: Commit** `feat: audit inactive target filters, docs and v0.10.0`.

### Cierre

- [ ] Prueba manual en un directorio temporal: `init`, regla con `targets`, `sync`, `status`, `sync --clean` con un `.agent/` legado.
- [ ] Segunda opinión de Codex en solo lectura sobre el diff completo; contrastar cada punto con el código.
