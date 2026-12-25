import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseEnv, workspaceRoot } from '../../src/config/env.js';

const ROOT = workspaceRoot(process.cwd());

function ok(source: Record<string, string | undefined>, cwd?: string) {
  const parsed = parseEnv(source, cwd);
  if (!parsed.ok) throw new Error(parsed.problems.join('\n'));
  return parsed.env;
}

function problems(source: Record<string, string | undefined>): string[] {
  const parsed = parseEnv(source);
  if (parsed.ok) throw new Error('expected problems');
  return parsed.problems;
}

describe('the environment', () => {
  it('has defaults for everything outside production', () => {
    const env = ok({});
    expect(env).toMatchObject({
      nodeEnv: 'development',
      production: false,
      port: 2567,
      dataDir: join(ROOT, 'data'),
      dbFile: join(ROOT, 'data', 'river.sqlite'),
      publicUrl: null,
      configDir: join(ROOT, 'config'),
      clientDir: join(ROOT, 'apps', 'client', 'dist'),
      gcsBucket: null,
      gcsPrefix: '',
      backupMinutes: 30,
      drainSeconds: 360,
      apiRatePerMinute: 600,
      trustProxy: 'loopback, linklocal, uniquelocal',
      backupKeep: 48,
      adminTokenGenerated: true,
    });
    expect(env.adminToken.length).toBeGreaterThanOrEqual(32);
  });

  it('finds the repository folders from a workspace folder too', () => {
    const env = ok({}, join(ROOT, 'apps', 'server'));
    expect(env.configDir).toBe(join(ROOT, 'config'));
    expect(env.clientDir).toBe(join(ROOT, 'apps', 'client', 'dist'));
  });

  it('makes a new admin token for each run unless one is set', () => {
    expect(ok({}).adminToken).not.toBe(ok({}).adminToken);
    const env = ok({ ADMIN_TOKEN: 'a-long-enough-admin-token' });
    expect(env).toMatchObject({ adminToken: 'a-long-enough-admin-token', adminTokenGenerated: false });
  });

  it('requires ADMIN_TOKEN in production', () => {
    expect(problems({ NODE_ENV: 'production' })).toEqual(['ADMIN_TOKEN: is required when NODE_ENV is production (at least 16 characters)']);
    expect(ok({ NODE_ENV: 'production', ADMIN_TOKEN: 'x'.repeat(16) }).production).toBe(true);
  });

  it('reads every variable', () => {
    const env = ok(
      {
        NODE_ENV: 'test',
        PORT: '2569',
        DATA_DIR: 'here/data',
        ADMIN_TOKEN: 'x'.repeat(20),
        PUBLIC_URL: 'https://game.example.org/',
        CONFIG_DIR: '/etc/river',
        CLIENT_DIR: 'client',
        GCS_BUCKET: 'river-archive',
        GCS_PREFIX: 'pilot/',
        BACKUP_MINUTES: '0',
        DRAIN_SECONDS: '30',
        API_RATE_PER_MINUTE: '1200',
        TRUST_PROXY: 'loopback',
        BACKUP_KEEP: '12',
      },
      '/srv/app',
    );
    expect(env).toMatchObject({
      nodeEnv: 'test',
      port: 2569,
      dataDir: '/srv/app/here/data',
      dbFile: '/srv/app/here/data/river.sqlite',
      publicUrl: 'https://game.example.org',
      configDir: '/etc/river',
      clientDir: '/srv/app/client',
      gcsBucket: 'river-archive',
      gcsPrefix: 'pilot/',
      backupMinutes: 0,
      drainSeconds: 30,
      apiRatePerMinute: 1200,
      trustProxy: 'loopback',
      backupKeep: 12,
    });
  });

  it('refuses an admin token that a browser could never send, and takes a hex one', () => {
    // A bearer token may hold only these characters, so this one would start the server but never sign in.
    expect(problems({ ADMIN_TOKEN: 'correct horse battery staple!' })).toEqual([
      'ADMIN_TOKEN: use only letters, digits and . _ ~ + / = - (for example the output of openssl rand -hex 24)',
    ]);
    expect(ok({ ADMIN_TOKEN: '3f9a1c0b7e2d4a6f8b1c3e5d7f9a0b2c4d6e8f1a3b5c7d9e' }).adminToken).toHaveLength(48);
    expect(ok({ ADMIN_TOKEN: 'base64-like+token/with=signs~and.dots_' }).adminTokenGenerated).toBe(false);
  });

  it('reads TRUST_PROXY as Express takes it', () => {
    expect(ok({ TRUST_PROXY: 'false' }).trustProxy).toBe(false);
    expect(ok({ TRUST_PROXY: '1' }).trustProxy).toBe(1);
    expect(ok({ TRUST_PROXY: 'loopback,10.0.0.0/8 , 2001:db8::/32' }).trustProxy).toBe('loopback, 10.0.0.0/8, 2001:db8::/32');
    const wrong = 'TRUST_PROXY: must be false, a number of proxies, or addresses, ranges and the names loopback, linklocal and uniquelocal separated by commas';
    expect(problems({ TRUST_PROXY: 'caddy' })).toEqual([wrong]);
    expect(problems({ TRUST_PROXY: '10.0.0.0/40' })).toEqual([wrong]);
    expect(problems({ BACKUP_KEEP: '0' })).toEqual(['BACKUP_KEEP: must be 1 or more']);
  });

  it('treats empty values as unset', () => {
    expect(ok({ PORT: '', PUBLIC_URL: '  ', GCS_BUCKET: '' })).toMatchObject({ port: 2567, publicUrl: null, gcsBucket: null });
  });

  it('says plainly which variable is wrong', () => {
    expect(problems({ PORT: 'abc', NODE_ENV: 'staging', PUBLIC_URL: 'game.example.org', BACKUP_MINUTES: '-1', ADMIN_TOKEN: 'short' })).toEqual([
      'NODE_ENV: must be development, production or test',
      'PORT: must be a whole number of the port',
      'ADMIN_TOKEN: must be at least 16 characters long',
      'PUBLIC_URL: must be a full web address such as https://game.example.org',
      'BACKUP_MINUTES: must be 0 or more',
    ]);
    expect(problems({ PORT: '70000' })).toEqual(['PORT: must be 65535 or less']);
    expect(problems({ DRAIN_SECONDS: '1.5' })).toEqual(['DRAIN_SECONDS: must be a whole number of seconds']);
    expect(problems({ GCS_BUCKET: 'Not A Bucket' })).toEqual(['GCS_BUCKET: must be a bucket name: small letters, digits, dots, - and _']);
    expect(problems({ API_RATE_PER_MINUTE: '0' })).toEqual(['API_RATE_PER_MINUTE: must be 1 or more']);
    expect(problems({ API_RATE_PER_MINUTE: 'lots' })).toEqual(['API_RATE_PER_MINUTE: must be a whole number of requests']);
  });
});
