---
description: "TypeScript & Node.js conventions for dotai"
globs: "src/**/*.ts, tests/**/*.ts"
alwaysApply: true
---

# TypeScript Conventions

- Use ESM imports with explicit `.js` extensions (required by `moduleResolution: "NodeNext"`).
- Keep strict TypeScript enabled and validate all external JSON/config inputs with Zod schemas.
- Always normalize line endings to LF (`\n`) when reading or writing generated files so Windows and Unix outputs stay identical.
- Keep runtime dependencies minimal and prefer Node.js built-in modules (`node:fs/promises`, `node:path`).
