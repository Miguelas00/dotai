# Security Policy

## Supported versions

Only the latest release of `@miguelass/dotai` (and the matching `Miguelas00/dotai@vX.Y.Z` GitHub Action) receives security fixes. Please upgrade before reporting.

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report them privately through GitHub: **Security → Report a vulnerability** on <https://github.com/Miguelas00/dotai/security/advisories/new>.

Include, if you can:

- the dotai version (`dotai --version`) and your OS;
- the command you ran and a minimal `.dotai/` (or repository) that reproduces it;
- what happened and what you expected.

You will get an answer as soon as possible. Once a fix is released, the advisory is published with credit to you unless you prefer otherwise.

## What dotai protects against

dotai writes AI-tool configuration files, so it treats the content it handles as untrusted:

- it never overwrites or deletes files it did not generate (only files with its banner, or with `--force` / `--clean` where documented);
- it refuses to write through symbolic links inside a project, and to read links that leave the project's repository or point to its `.git/` or `.env` files;
- `dotai sync` blocks hardcoded secrets, hidden Unicode and unapproved `lock.json` changes;
- `dotai add` only reads from `api.github.com`, pins a commit, verifies every file against its git hash and never runs downloaded content;
- `dotai ui` listens on `127.0.0.1` only, checks the `Host` header, requires a per-session token for every change and cannot be framed by other sites;
- the GitHub Action installs dotai outside the checkout, so the audited repository cannot replace it.

Known limit: `dotai ui` does not separate users of the same computer. Anyone who can open connections to your `127.0.0.1` can use the dashboard while it runs, so do not leave it running on a shared machine.

If you find a way around any of these, that is a vulnerability: please report it as above.
