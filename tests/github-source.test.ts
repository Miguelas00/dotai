import { describe, expect, it } from 'vitest';
import { createGitHubClient, gitBlobSha, parseAddSource } from '../src/core/github-source.js';

describe('parseAddSource', () => {
  it('parses owner/repo/path', () => {
    expect(parseAddSource('acme/skills/skills/pdf')).toEqual({
      owner: 'acme',
      repo: 'skills',
      path: 'skills/pdf',
    });
  });

  it('parses github: prefix, repo root and --ref', () => {
    expect(parseAddSource('github:acme/skills', 'v1.2.0')).toEqual({
      owner: 'acme',
      repo: 'skills',
      path: '',
      ref: 'v1.2.0',
    });
  });

  it('parses GitHub tree and blob URLs', () => {
    expect(parseAddSource('https://github.com/acme/skills/tree/main/skills/pdf')).toEqual({
      owner: 'acme',
      repo: 'skills',
      path: 'skills/pdf',
      ref: 'main',
    });
    expect(parseAddSource('https://github.com/acme/rules/blob/v2/react.md/')).toEqual({
      owner: 'acme',
      repo: 'rules',
      path: 'react.md',
      ref: 'v2',
    });
    expect(parseAddSource('https://github.com/acme/skills.git')).toEqual({
      owner: 'acme',
      repo: 'skills',
      path: '',
    });
  });

  it('lets --ref override the ref in a URL', () => {
    expect(parseAddSource('https://github.com/acme/s/tree/main/x', 'feature/y').ref).toBe('feature/y');
  });

  it('rejects unsafe or malformed sources', () => {
    for (const bad of [
      '',
      'acme',
      'acme/skills/../secrets',
      'acme/skills/./x',
      'acme/skills//x',
      'acme/skills/a\\b',
      'ac me/skills',
      'https://gitlab.com/acme/skills',
      'http://github.com/acme/skills',
      '../acme/skills',
    ]) {
      expect(() => parseAddSource(bad), bad).toThrow();
    }
    expect(() => parseAddSource('acme/skills', '-rf')).toThrow();
  });
});

describe('gitBlobSha', () => {
  it('matches git hash-object', () => {
    expect(gitBlobSha(Buffer.from('hello\n'))).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });
});

type Call = { url: string; headers: Record<string, string> };

function fakeFetch(routes: Record<string, { status?: number; body: unknown; headers?: Record<string, string> }>) {
  const calls: Call[] = [];
  const impl = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const href = String(url);
    calls.push({ url: href, headers: { ...(init?.headers as Record<string, string>) } });
    const route = routes[href];
    if (!route) return new Response('{"message":"Not Found"}', { status: 404 });
    const body = Buffer.isBuffer(route.body)
      ? route.body
      : typeof route.body === 'string'
        ? route.body
        : JSON.stringify(route.body);
    return new Response(body as BodyInit, { status: route.status ?? 200, headers: route.headers });
  };
  return { impl: impl as typeof fetch, calls };
}

const API = 'https://api.github.com/repos/acme/skills';
const SHA = 'a'.repeat(40);

describe('createGitHubClient', () => {
  it('resolves the default branch to a commit and sends auth headers', async () => {
    const { impl, calls } = fakeFetch({
      [API]: { body: { default_branch: 'main' } },
      [`${API}/commits/main`]: { body: SHA },
    });
    const client = createGitHubClient({ token: 'secret-token', fetchImpl: impl });
    expect(await client.resolveCommit('acme', 'skills')).toEqual({ sha: SHA, ref: 'main' });
    expect(calls[0]?.headers.Authorization).toBe('Bearer secret-token');
    expect(calls[0]?.headers['User-Agent']).toBe('dotai');
  });

  it('lists the tree and refuses truncated trees', async () => {
    const { impl } = fakeFetch({
      [`${API}/git/trees/${SHA}?recursive=1`]: {
        body: { truncated: false, tree: [{ path: 'x/SKILL.md', mode: '100644', type: 'blob', sha: 'b'.repeat(40), size: 3 }] },
      },
    });
    const client = createGitHubClient({ fetchImpl: impl });
    expect(await client.listTree('acme', 'skills', SHA)).toEqual([
      { path: 'x/SKILL.md', mode: '100644', type: 'blob', sha: 'b'.repeat(40), size: 3 },
    ]);

    const truncated = fakeFetch({
      [`${API}/git/trees/${SHA}?recursive=1`]: { body: { truncated: true, tree: [] } },
    });
    await expect(
      createGitHubClient({ fetchImpl: truncated.impl }).listTree('acme', 'skills', SHA),
    ).rejects.toThrow(/too large/);
  });

  it('downloads blobs as raw bytes', async () => {
    const blob = 'c'.repeat(40);
    const { impl, calls } = fakeFetch({ [`${API}/git/blobs/${blob}`]: { body: Buffer.from('hi') } });
    const buf = await createGitHubClient({ fetchImpl: impl }).getBlob('acme', 'skills', blob);
    expect(buf.toString()).toBe('hi');
    expect(calls[0]?.headers.Accept).toBe('application/vnd.github.raw+json');
  });

  it('explains 404 and rate limits without leaking the token', async () => {
    const notFound = fakeFetch({});
    const err404 = await createGitHubClient({ token: 'tok123', fetchImpl: notFound.impl })
      .resolveCommit('acme', 'skills', 'main')
      .catch((e: Error) => e);
    expect(String(err404)).toMatch(/not found/i);
    expect(String(err404)).not.toContain('tok123');

    const limited = fakeFetch({
      [`${API}/commits/main`]: {
        status: 403,
        body: { message: 'API rate limit exceeded' },
        headers: { 'x-ratelimit-remaining': '0' },
      },
    });
    const err403 = await createGitHubClient({ fetchImpl: limited.impl })
      .resolveCommit('acme', 'skills', 'main')
      .catch((e: Error) => e);
    expect(String(err403)).toMatch(/rate limit.*GITHUB_TOKEN/i);
  });

  it('rejects a commit response that is not a SHA', async () => {
    const { impl } = fakeFetch({ [`${API}/commits/main`]: { body: '<html>' } });
    await expect(
      createGitHubClient({ fetchImpl: impl }).resolveCommit('acme', 'skills', 'main'),
    ).rejects.toThrow(/commit/);
  });
});

describe('GitHub client limits', () => {
  it('gives up on a request that takes too long', async () => {
    const hanging = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
      })) as typeof fetch;
    const client = createGitHubClient({ fetchImpl: hanging, timeoutMs: 50 });
    await expect(client.resolveCommit('acme', 'skills', 'main')).rejects.toThrow(/timed out/i);
  });

  it('stops reading a blob that is far larger than dotai accepts', async () => {
    const huge = (async () => new Response(Buffer.alloc(3 * 1024 * 1024, 97))) as typeof fetch;
    const client = createGitHubClient({ fetchImpl: huge });
    await expect(client.getBlob('acme', 'skills', 'a'.repeat(40))).rejects.toThrow(/too large/i);
  });
});
