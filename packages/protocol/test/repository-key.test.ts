import { describe, expect, it } from 'vitest';
import { repositoryKey } from '../src/repository-key.js';

/** p23-shared-agent-memory: git remotes reduced to host/path (never a credential). */
describe('repositoryKey (unit)', () => {
  it('maps https, ssh and scp-like remotes of one repository to one key', () => {
    const want = 'github.com/acme/widgets';
    expect(repositoryKey('https://github.com/acme/widgets.git')).toBe(want);
    expect(repositoryKey('https://github.com/Acme/Widgets')).toBe(want);
    expect(repositoryKey('git@github.com:acme/widgets.git')).toBe(want);
    expect(repositoryKey('ssh://git@github.com:22/acme/widgets.git')).toBe(want);
    expect(repositoryKey('ssh://git@GitHub.com/acme/widgets/')).toBe(want);
    expect(repositoryKey('  https://github.com/acme/widgets.git/  ')).toBe(want);
  });

  it('drops user, password and port (a remote may embed a token)', () => {
    const key = repositoryKey('https://x-access-token:ghs_abcdefSECRET@github.com/acme/widgets.git');
    expect(key).toBe('github.com/acme/widgets');
    expect(key).not.toContain('SECRET');
    expect(repositoryKey('https://user@gitlab.example.test:8443/group/sub/project.git')).toBe(
      'gitlab.example.test/group/sub/project',
    );
  });

  it('refuses what is not a git remote', () => {
    for (const bad of [
      '',
      'not a url',
      '/local/path/repo',
      'file:///tmp/repo.git',
      'https://github.com/',
      'git@github.com:a/../b',
      'git@github.com:',
      `https://github.com/${'a'.repeat(600)}`,
      'https://github.com/acme/wid\ngets',
    ]) {
      expect(repositoryKey(bad), bad).toBeNull();
    }
  });
});
