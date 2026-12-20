import { createHash } from 'node:crypto';
import { z } from 'zod';

/** A GitHub location to add rules or skills from. */
export interface AddSource {
  owner: string;
  repo: string;
  /** POSIX path inside the repository ('' = repository root) */
  path: string;
  ref?: string;
}

export interface GitTreeEntry {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number;
}

export interface GitHubClient {
  resolveCommit(owner: string, repo: string, ref?: string): Promise<{ sha: string; ref: string }>;
  listTree(owner: string, repo: string, commitSha: string): Promise<GitTreeEntry[]>;
  getBlob(owner: string, repo: string, blobSha: string): Promise<Buffer>;
}

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const REF_RE = /^[A-Za-z0-9._/-]{1,255}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const MAX_BLOB_BYTES = 1024 * 1024;

function validatePathSegments(segments: string[], input: string): void {
  for (const segment of segments) {
    if (
      segment === '' ||
      segment === '.' ||
      segment === '..' ||
      segment.includes('\\') ||
      /[\u0000-\u001f\u007f]/.test(segment)
    ) {
      throw new Error(`Invalid source "${input}": the path must not contain empty, "." or ".." parts.`);
    }
  }
}

function validateRef(ref: string): string {
  if (!REF_RE.test(ref) || ref.startsWith('-') || ref.includes('..') || ref.endsWith('/')) {
    throw new Error(`Invalid --ref "${ref}". Use a branch, tag or commit name.`);
  }
  return ref;
}

function buildSource(
  input: string,
  owner: string | undefined,
  repo: string | undefined,
  pathSegments: string[],
  ref: string | undefined,
): AddSource {
  const cleanRepo = repo?.replace(/\.git$/, '');
  if (!owner || !cleanRepo || !OWNER_RE.test(owner) || !REPO_RE.test(cleanRepo) || cleanRepo === '.' || cleanRepo === '..') {
    throw new Error(
      `Invalid source "${input}". Use owner/repo[/path], github:owner/repo[/path] or a https://github.com/... URL.`,
    );
  }
  validatePathSegments(pathSegments, input);
  const source: AddSource = { owner, repo: cleanRepo, path: pathSegments.join('/') };
  if (ref !== undefined) source.ref = validateRef(ref);
  return source;
}

/**
 * Parses `owner/repo[/path]`, `github:owner/repo[/path]` or
 * `https://github.com/owner/repo[/tree|blob/<ref>/<path>]`. `ref` (from --ref) wins.
 */
export function parseAddSource(input: string, ref?: string): AddSource {
  const trimmed = input.trim();
  if (/^[a-z]+:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error(`Invalid source URL "${input}".`);
    }
    if (url.protocol !== 'https:' || url.hostname !== 'github.com') {
      throw new Error(`Only https://github.com sources are supported (got "${input}").`);
    }
    const parts = url.pathname
      .split('/')
      .filter((p, i, all) => !(p === '' && (i === 0 || i === all.length - 1)))
      .map((segment) => {
        // Browsers percent-encode spaces and other characters in GitHub links.
        let decoded: string;
        try {
          decoded = decodeURIComponent(segment);
        } catch {
          throw new Error(`Invalid source URL "${input}".`);
        }
        if (decoded.includes('/') || decoded.includes('\\')) {
          throw new Error(`Invalid source "${input}": encoded slashes are not allowed in the path.`);
        }
        return decoded;
      });
    const [owner, repo, kind, urlRef, ...rest] = parts;
    if (kind === undefined) return buildSource(input, owner, repo, [], ref);
    if ((kind !== 'tree' && kind !== 'blob') || !urlRef) {
      throw new Error(`Unsupported GitHub URL "${input}". Use a /tree/<ref>/<path> or /blob/<ref>/<path> link.`);
    }
    return buildSource(input, owner, repo, rest, ref ?? urlRef);
  }

  const withoutPrefix = trimmed.replace(/^github:/, '');
  const parts = withoutPrefix.replace(/\/+$/, '').split('/');
  const [owner, repo, ...rest] = parts;
  return buildSource(input, owner, repo, rest, ref);
}

/** Git's blob object id: sha1("blob <size>\0" + content). */
export function gitBlobSha(content: Buffer): string {
  return createHash('sha1')
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest('hex');
}

const RepoSchema = z.object({ default_branch: z.string().min(1) });
const TreeSchema = z.object({
  truncated: z.boolean().optional(),
  tree: z.array(
    z.object({
      path: z.string(),
      mode: z.string(),
      type: z.enum(['blob', 'tree', 'commit']),
      sha: z.string().regex(SHA_RE),
      size: z.number().optional(),
    }),
  ),
});

export function createGitHubClient(
  options: { token?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): GitHubClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const api = 'https://api.github.com';

  async function request(path: string, accept: string): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: accept,
      'User-Agent': 'dotai',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    let res: Response;
    try {
      res = await fetchImpl(`${api}${path}`, {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if ((err as Error).name === 'TimeoutError') {
        throw new Error(`GitHub did not answer: the request timed out after ${Math.round(timeoutMs / 1000)} s.`);
      }
      throw new Error(`Could not reach GitHub: ${(err as Error).message}`);
    }
    if (res.ok) return res;
    if (res.status === 404) {
      throw new Error(
        'GitHub returned "not found". Check the owner, repository, ref and path; for a private repository set GITHUB_TOKEN.',
      );
    }
    if ((res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0') {
      throw new Error('GitHub API rate limit reached. Wait a bit or set GITHUB_TOKEN to raise the limit.');
    }
    if (res.status === 401) {
      throw new Error('GitHub rejected the token in GITHUB_TOKEN/GH_TOKEN (401).');
    }
    throw new Error(`GitHub API error ${res.status} for ${path.split('?')[0]}.`);
  }

  return {
    async resolveCommit(owner, repo, ref) {
      const base = `/repos/${owner}/${repo}`;
      let resolvedRef = ref;
      if (!resolvedRef) {
        const info = RepoSchema.safeParse(await (await request(base, 'application/vnd.github+json')).json());
        if (!info.success) throw new Error('Unexpected repository response from GitHub.');
        resolvedRef = info.data.default_branch;
      }
      const res = await request(`${base}/commits/${encodeURIComponent(resolvedRef)}`, 'application/vnd.github.sha');
      const sha = (await res.text()).trim();
      if (!SHA_RE.test(sha)) throw new Error(`GitHub did not return a commit for "${resolvedRef}".`);
      return { sha, ref: resolvedRef };
    },

    async listTree(owner, repo, commitSha) {
      const res = await request(
        `/repos/${owner}/${repo}/git/trees/${commitSha}?recursive=1`,
        'application/vnd.github+json',
      );
      const parsed = TreeSchema.safeParse(await res.json());
      if (!parsed.success) throw new Error('Unexpected tree response from GitHub.');
      if (parsed.data.truncated) {
        throw new Error('The repository is too large to list in one request. Point dotai add at a smaller repository.');
      }
      return parsed.data.tree.map((e) => ({ ...e }));
    },

    async getBlob(owner, repo, blobSha) {
      if (!SHA_RE.test(blobSha)) throw new Error('Invalid blob id.');
      const res = await request(`/repos/${owner}/${repo}/git/blobs/${blobSha}`, 'application/vnd.github.raw+json');
      // dotai add accepts at most 512 KiB per file: never buffer much more than that.
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > MAX_BLOB_BYTES) {
            await reader.cancel();
            throw new Error('A file in the source is too large to download (over 1 MiB).');
          }
          chunks.push(value);
        }
      }
      return Buffer.concat(chunks);
    },
  };
}
