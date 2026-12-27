import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { plan, stamp } from './version.mjs';
import { metadata, publishAll } from './npm/publish.mjs';

function sandbox(t) {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'blood-publish-'));
  process.chdir(dir);
  t.after(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('choose a patch, resume the same commit, reject stale runs and occupied tags', t => {
  sandbox(t);
  const git = (...args) => execFileSync('git', args);
  const commit = () => git('-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    'commit', '--allow-empty', '--no-gpg-sign', '-qm', 'release');
  git('init', '-q');
  commit();
  git('tag', 'v0.1.9');
  assert.deepEqual(plan('v0.1.9'), { version: '0.1.9', resume: true });
  commit();
  assert.deepEqual(plan('v0.1.9'), { version: '0.1.10', resume: false });
  assert.throws(() => plan('v0.1.9-beta'));
  git('tag', 'v0.1.10');
  assert.throws(() => plan('v0.1.9'), /already exists/);
  git('checkout', '-q', '--detach', 'v0.1.9');
  assert.throws(() => plan('v0.1.10'));
});

test('stamp the CLI, package and embedded MCP version in a disposable checkout', t => {
  sandbox(t);
  mkdirSync('pkg/app', { recursive: true });
  for (const file of ['main', 'package', 'mcp']) {
    const path = 'pkg/app/' + file + '.blood';
    copyFileSync(new URL('../' + path, import.meta.url), path);
  }
  assert.throws(() => stamp('0.1.2\nversion=bad'));
  stamp('1.20.34');
  const read = name => readFileSync('pkg/app/' + name + '.blood', 'utf8');
  assert.ok(read('main').includes('pub const VERSION: str = "1.20.34"'));
  assert.ok(read('package').includes('version: "1.20.34"'));
  const info = read('mcp').match(/^priv const MCP_INFO: str = (.+)$/m)[1];
  assert.deepEqual(JSON.parse(JSON.parse(info)), { name: 'blood-browser', version: '1.20.34' });
  writeFileSync('pkg/app/mcp.blood', '');
  assert.throws(() => stamp('1.20.35'), /Missing/);
});

test('stop on partial failure, resume in platform-first order, and never overwrite a version', async t => {
  sandbox(t);
  mkdirSync('npm');
  const files = ['-win32-x64', '-linux-x64', '-linux-arm64', '-darwin-arm64', ''].map(suffix =>
    'npm/context-dot-dev-blood-browser' + suffix + '-0.1.2.tgz');
  for (const file of files) writeFileSync(file, file);
  const uploaded = [];
  const read = async name => {
    const file = 'npm/' + name.slice(1).replaceAll('/', '-') + '-0.1.2.tgz';
    const integrity = 'sha512-' + createHash('sha512').update(file).digest('base64');
    return { versions: uploaded.includes(file) ? { '0.1.2': { dist: { integrity } } } : {} };
  };
  await assert.rejects(publishAll('0.1.2', read, file => {
    assert.equal(file, files[0]);
    throw new Error('Windows publisher unavailable');
  }), /Windows publisher unavailable/);
  assert.deepEqual(uploaded, []);
  await assert.rejects(publishAll('0.1.2', read, file => {
    if (file === files[1]) throw new Error('registry unavailable');
    uploaded.push(file);
  }), /registry unavailable/);
  assert.deepEqual(uploaded, [files[0]]);
  const push = file => uploaded.push(file);
  await publishAll('0.1.2', read, push);
  await publishAll('0.1.2', read, push);
  assert.deepEqual(uploaded, files);
  writeFileSync(files[0], 'different contents');
  await assert.rejects(publishAll('0.1.2', read, push), /different contents/);
  assert.deepEqual(uploaded, files);
});

test('the real publish command treats npm/<file>.tgz as a local tarball', async t => {
  // publishAll passes paths relative to the checkout. Run the real npm CLI with the exact publish() arguments
  // against a local registry and --dry-run, so nothing leaves this machine.
  const dir = sandbox(t);
  mkdirSync('npm');
  mkdirSync('probe');
  writeFileSync('probe/package.json', JSON.stringify({
    name: '@context-dot-dev/blood-browser-probe', version: '0.1.2', license: 'MIT',
    repository: { type: 'git', url: 'git+https://github.com/context-dot-dev/blood-browser.git' },
  }));
  writeFileSync('npmrc', '');
  const env = { ...process.env, npm_config_userconfig: join(dir, 'npmrc'), GIT_SSH_COMMAND: 'false', GIT_TERMINAL_PROMPT: '0' };
  execFileSync('npm', ['pack', '--pack-destination', '../npm'], { cwd: 'probe', env, stdio: 'ignore' });
  // Some npm versions ask the registry whether the version exists during a dry run; answer that it does not.
  const server = createServer((req, res) => res.writeHead(404, { 'content-type': 'application/json' }).end('{}'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const to = 'http://127.0.0.1:' + server.address().port + '/';
  // A child process, because publish() blocks this event loop while npm talks to the server.
  const script = 'const { publish } = await import(' + JSON.stringify(new URL('./npm/publish.mjs', import.meta.url).href) +
    '); publish("npm/context-dot-dev-blood-browser-probe-0.1.2.tgz", { to: ' + JSON.stringify(to) + ', extra: ["--dry-run"] });';
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env, timeout: 60000 });
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  const status = await new Promise(resolve => child.on('close', resolve));
  assert.equal(status, 0, output);
  assert.doesNotMatch(output, /ls-remote|Permission denied/);
  assert.match(output, /\+ @context-dot-dev\/blood-browser-probe@0\.1\.2/);
});

test('registry reads bypass the CDN cache and allow only a new Windows package to be missing', async t => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    if (req.url.startsWith('/@context-dot-dev%2fblood-browser-linux-x64?')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"versions":{"0.1.2":{}}}');
    } else res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const from = 'http://127.0.0.1:' + server.address().port + '/';
  assert.deepEqual(await metadata('@context-dot-dev/blood-browser-linux-x64', from), { versions: { '0.1.2': {} } });
  assert.deepEqual(await metadata('@context-dot-dev/blood-browser-linux-x64', from), { versions: { '0.1.2': {} } });
  assert.deepEqual(await metadata('@context-dot-dev/blood-browser-win32-x64', from), { versions: {} });
  await assert.rejects(metadata('@context-dot-dev/blood-browser', from), /registry returned 404/);
  // Every read has its own query, so a cached copy from before the upload is never reused.
  assert.equal(new Set(seen).size, seen.length);
  assert.ok(seen.every(url => /^\/@context-dot-dev%2fblood-browser[-a-z0-9]*\?fresh=/.test(url)), seen.join('\n'));
});

test('the npm entry point rejects forks, PRs and other refs before reading tarballs', () => {
  const env = {
    GITHUB_REPOSITORY: 'context-dot-dev/blood-browser',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_NAME: 'push',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://example.invalid',
  };
  for (const change of [
    { GITHUB_REPOSITORY: 'fork/blood-browser' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_REF: 'refs/heads/feature' },
    { ACTIONS_ID_TOKEN_REQUEST_URL: '' },
  ]) {
    const result = spawnSync(process.execPath, ['packaging/npm/publish.mjs', '0.1.2'], {
      encoding: 'utf8', env: { ...env, ...change },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /requires the main branch GitHub Actions OIDC job/);
  }
});

test('waits up to fifteen minutes with injected time, tolerates transient reads, and resumes processing uploads', async t => {
  sandbox(t);
  mkdirSync('npm');
  const names = ['-win32-x64', '-linux-x64', '-linux-arm64', '-darwin-arm64', ''];
  for (const suffix of names) {
    const file = 'npm/context-dot-dev-blood-browser' + suffix + '-0.1.2.tgz';
    writeFileSync(file, file);
  }
  const uploaded = [];
  const reads = new Map();
  let clock = 0;
  const read = async name => {
    const count = (reads.get(name) || 0) + 1;
    reads.set(name, count);
    if (name.endsWith('win32-x64') && count <= 2) throw new Error('registry returned 503');
    const file = 'npm/' + name.slice(1).replaceAll('/', '-') + '-0.1.2.tgz';
    const integrity = 'sha512-' + createHash('sha512').update(file).digest('base64');
    // Windows is deliberately slower than the old 120-second bound.
    const required = name.endsWith('win32-x64') ? 27 : 1;
    return { versions: uploaded.includes(file) && count >= required ? { '0.1.2': { dist: { integrity } } } : {} };
  };
  const wait = async ms => { clock += ms; };
  await publishAll('0.1.2', read, file => uploaded.push(file), { now: () => clock, wait });
  assert.equal(uploaded.length, 5);

  // An npm duplicate error from an upload accepted by an earlier run must be followed by visibility checks, not fail.
  const resumed = new Set();
  const resumeRead = async name => {
    const file = 'npm/' + name.slice(1).replaceAll('/', '-') + '-0.1.2.tgz';
    const integrity = 'sha512-' + createHash('sha512').update(file).digest('base64');
    return { versions: resumed.has(name) ? { '0.1.2': { dist: { integrity } } } : {} };
  };
  await publishAll('0.1.2', resumeRead, file => {
    const name = '@' + file.slice('npm/'.length).replace(/-0\.1\.2\.tgz$/, '').replace('context-dot-dev-', 'context-dot-dev/');
    resumed.add(name);
    throw new Error('cannot publish over previously published version');
  }, { now: () => clock, wait });
});
