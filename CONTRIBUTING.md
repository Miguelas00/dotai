# Contributing to dotai

Thanks for helping! Bug reports, ideas and pull requests are welcome.

## Setup

```bash
git clone https://github.com/Miguelas00/dotai.git
cd dotai
npm ci            # Node.js >= 22.12
npm test          # Vitest
npm run typecheck
npm run build && node dist/cli.js --help
```

## Rules for changes

- Each target tool lives in its own adapter under `src/adapters/<tool>.ts` and implements `TargetAdapter`.
- Never overwrite or delete files a user wrote: `--clean` only removes files that carry the dotai banner.
- Every new adapter, CLI option or bug fix comes with a Vitest test under `tests/` (for a bug, write the failing test first).
- TypeScript stays strict; validate external JSON and config with Zod; use ESM imports with explicit `.js` extensions.
- Generated files always use LF line endings.
- Keep runtime dependencies minimal (currently `commander`, `picocolors`, `zod`) and prefer Node.js built-ins.
- The project's own rules live in `.dotai/`: after changing them run `node dist/cli.js sync` and commit the generated files.

## Pull requests

`main` is protected: open a pull request and wait for CI (Linux and Windows, Node 22 and 24, plus the GitHub Action) to pass. Keep each pull request focused on one change.

Security problems: please follow [SECURITY.md](./SECURITY.md) instead of opening an issue.
