/**
 * p23-shared-agent-memory (ADR-0070): a git remote reduced to `host/path` — lower-cased, without scheme, user,
 * password, port or a trailing `.git` — so the same repository matches whether it was cloned over https or ssh. Used
 * by the master to find a project by its repository and by `remyral-worker memory-mcp` before it sends anything (a
 * remote URL may carry a credential: `https://user:token@host/…`; the key never does). Null when not a git remote.
 */
export function repositoryKey(url: string): string | null {
  const raw = url.trim();
  // eslint-disable-next-line no-control-regex -- a remote with whitespace or control characters is refused.
  if (raw.length === 0 || raw.length > 512 || /[\s\u0000-\u001f\u007f]/u.test(raw)) return null;
  let host: string;
  let path: string;
  const scp = /^(?:[^@/:]+@)?([A-Za-z0-9.-]+):(?!\/\/)(.+)$/u.exec(raw);
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(raw)) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      return null;
    }
    if (!['https:', 'http:', 'ssh:', 'git:', 'git+ssh:', 'ssh+git:'].includes(u.protocol)) return null;
    host = u.hostname;
    path = decodeURIComponent(u.pathname);
  } else if (scp !== null) {
    host = scp[1] ?? '';
    path = scp[2] ?? '';
  } else {
    return null;
  }
  host = host.toLowerCase().replace(/\.$/u, '');
  path = path
    .replace(/^\/+/u, '')
    .replace(/\/+$/u, '')
    .replace(/\.git$/iu, '')
    .replace(/\/+$/u, '')
    .toLowerCase();
  if (host.length === 0 || !/^[a-z0-9.-]+$/u.test(host)) return null;
  if (path.length === 0 || path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..'))
    return null;
  return `${host}/${path}`;
}
