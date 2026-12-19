# GitHub Action — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Action compuesta `Miguelas00/dotai` que comprueba sincronización y auditoría en la CI de otros proyectos, con anotaciones en la PR.

**Architecture:** Lógica de formato en `src/core/github.ts` (funciones puras), expuesta como `dotai audit --github`; `action.yml` en la raíz solo orquesta pasos de shell con entradas en variables de entorno.

**Tech Stack:** TypeScript 7, Vitest, GitHub Actions compuestas. Sin dependencias nuevas.

**Spec:** `docs/superpowers/specs/2026-12-19-github-action-design.md`

## Global Constraints

- Ninguna `${{ inputs.* }}` dentro de un bloque `run:`.
- Node ≥ 22.12; la Action no cambia el Node del runner si ya vale.
- Versión final `0.13.0`.

## Review Focus

1. Mensaje con `%`, saltos de línea, `:` o `,` → anotación bien escapada (Task 1).
2. `working-directory` en subcarpeta → la ruta de la anotación es relativa a `GITHUB_WORKSPACE` (Task 1).
3. Falla `sync --check` → el audit se ejecuta igualmente y la Action falla (Task 2, CI).
4. Entrada `targets`/`version` con metacaracteres de shell → rechazada (Task 2).
5. `--github` sin `GITHUB_STEP_SUMMARY` → no intenta escribir el resumen (Task 1).

---

### Task 1: `dotai audit --github`

**Files:** Create `src/core/github.ts`; Modify `src/cli.ts` (opción `--github`); Test `tests/github-action.test.ts`.

**Interfaces:** `escapeAnnotationData(s: string): string`, `escapeAnnotationProperty(s: string): string`, `formatGithubAnnotations(findings: AuditFinding[], opts: { rootDir: string; workspace?: string }): string[]`, `renderAuditSummaryMarkdown(result: AuditResult): string`.

- [ ] Tests que fallan: severidad `error|warn|info` → `::error|::warning|::notice`; `%`→`%25`, `\r`→`%0D`, `\n`→`%0A` en mensaje, y además `:`→`%3A`, `,`→`%2C` en propiedades; ruta relativa a `workspace` con `rootDir` en subcarpeta y separadores `/`; resumen con puntuación y fila por hallazgo (sin romper la tabla con `|`); CLI `--github` en proyecto con secreto escribe la anotación y añade el resumen a `GITHUB_STEP_SUMMARY`.
- [ ] Implementar; suite y `tsc` en verde; commit `feat(audit): add --github annotations and step summary`.

### Task 2: `action.yml` y CI

**Files:** Create `action.yml`; Modify `.github/workflows/ci.yml` (trabajo `action`); Test `tests/github-action.test.ts` (regla de seguridad, entradas documentadas).

- [ ] Test que falla: `action.yml` existe, declara las entradas del diseño, y ninguna línea dentro de un `run:` contiene `${{ inputs.`.
- [ ] Implementar `action.yml` (validación de entradas, Node condicional, `sync --check --clean`, `audit --github`, fallo agregado) y el trabajo de CI (tarball con `npm pack`; caso que pasa y caso con secreto que debe fallar).
- [ ] Suite en verde; commit `feat: add official GitHub Action`.

### Task 3: Documentación y versión

**Files:** `README.md`, `README.es.md` (sección «GitHub Action» y opción `--github` en la tabla de comandos), versión `0.13.0` (package.json, lock líneas 3 y 9, `src/cli.ts` ×2, `?v=` del README, insignia del hero).

- [ ] Actualizar, `npm test`, `npm run build`, `sync --check --clean`, commit `docs: document GitHub Action and release v0.13.0`.

### Cierre

- [ ] Revisión de Codex en solo lectura; contrastar. PR, CI verde (incluido el trabajo `action`).
