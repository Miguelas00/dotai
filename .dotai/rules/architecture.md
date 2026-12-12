---
description: "Adapter and CLI architecture rules"
alwaysApply: true
---

# Architecture Guidelines

- Every target tool lives in its own adapter module under `src/adapters/<tool>.ts` and implements `TargetAdapter`.
- Never overwrite or delete user-authored files unless explicitly requested; `--clean` must only remove files carrying the `dotai` generated banner.
- Every new adapter or CLI option must include automated Vitest coverage under `tests/`.
