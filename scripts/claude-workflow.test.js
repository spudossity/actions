'use strict';

// Renders the Claude step's expressions from .github/workflows/claude.yml.
const test = require('node:test');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const WORKFLOW = path.join(__dirname, '..', '.github/workflows/claude.yml');
const BASE = 'Bash(gh issue view:*),Bash(gh issue list:*),Bash(gh pr view:*),Bash(gh pr diff:*),Bash(gh pr list:*),Bash(gh run view:*),Bash(gh run list:*)';
const EXTRA = 'Bash(npm ci),Bash(npm install:*),Bash(npm run:*),Bash(npx tsc:*),Bash(npx vitest:*),Bash(npx tsx:*),Bash(npx vite:*),Bash(npx playwright install chromium),Bash(npx playwright test:*)';
const text = fs.readFileSync(WORKFLOW, 'utf8');

function declared(name) {
  const lines = text.split('\n');
  const i = lines.indexOf('      ' + name + ':');
  assert.ok(i >= 0, 'missing input ' + name);
  const out = {};
  for (let j = i + 1; j < lines.length && lines[j].startsWith('        '); j++) {
    const m = lines[j].match(/^        (\w+): (.*)$/);
    assert.ok(m, lines[j]);
    const v = m[2];
    out[m[1]] = v === '""' ? '' : v === 'false' ? false : v === 'true' ? true : v;
  }
  return out;
}

function claudeStep() {
  const start = text.indexOf('      - name: Run Claude Code\n');
  assert.ok(start >= 0);
  const next = text.indexOf('\n      - name: ', start + 1);
  return next < 0 ? text.slice(start) : text.slice(start, next);
}

// Evaluate the small subset of GitHub expression syntax used by this step.
function evaluate(expr, inputs) {
  const tokens = expr.match(/'(?:[^']|'')*'|inputs\.[a-z_]+|[A-Za-z_][A-Za-z0-9_]*|!=|&&|\|\||[(),]|\S/g);
  let pos = 0;
  const peek = () => tokens[pos];
  const take = (expected) => {
    const t = tokens[pos++];
    if (expected !== undefined) assert.equal(t, expected, expr);
    return t;
  };
  function primary() {
    const t = take();
    if (t === undefined) throw new Error('unexpected end: ' + expr);
    if (t.startsWith("'")) return () => t.slice(1, -1).replace(/''/g, "'");
    if (t.startsWith('inputs.')) return () => inputs[t.slice(7)];
    if (t === 'format') {
      take('(');
      const fmt = or();
      const args = [];
      while (peek() === ',') { take(','); args.push(or()); }
      take(')');
      return () => fmt().replace(/\{(\d+)\}/g, (_, n) => String(args[Number(n)]()));
    }
    throw new Error('unsupported token ' + t + ' in ' + expr);
  }
  function comparison() {
    const left = primary();
    if (peek() !== '!=') return left;
    take('!=');
    const right = primary();
    return () => left() !== right();
  }
  function and() {
    let left = comparison();
    while (peek() === '&&') {
      take('&&');
      const a = left, b = comparison();
      left = () => { const v = a(); return v ? b() : v; };
    }
    return left;
  }
  function or() {
    let left = and();
    while (peek() === '||') {
      take('||');
      const a = left, b = and();
      left = () => { const v = a(); return v || b(); };
    }
    return left;
  }
  const result = or();
  assert.equal(pos, tokens.length, 'unparsed expression: ' + expr);
  return result();
}

function render(overrides = {}) {
  const inputs = {
    extra_allowed_tools: declared('extra_allowed_tools').default,
    npm_ignore_scripts: declared('npm_ignore_scripts').default,
    ...overrides,
  };
  const step = claudeStep();
  const expand = (s) => s.replace(/\$\{\{(.*?)\}\}/g, (_, e) => String(evaluate(e.trim(), inputs)));
  const args = step.split('\n').filter((l) => l.trim().startsWith('--allowedTools '));
  assert.equal(args.length, 1);
  const rendered = expand(args[0].trim());
  const env = {};
  const envMatch = step.match(/^        env:\n((?:          .*\n)+)/m);
  if (envMatch) {
    for (const l of envMatch[1].trimEnd().split('\n')) {
      const m = l.match(/^          (\w+): (.*)$/);
      assert.ok(m, l);
      env[m[1]] = expand(m[2]);
    }
  }
  // Run the preceding setup step against a temporary GITHUB_ENV file.
  const start = text.indexOf('      - name: Disable npm lifecycle scripts' + String.fromCharCode(10));
  assert.ok(start >= 0, 'missing npm setup step');
  assert.ok(start < text.indexOf(claudeStep()));
  const end = text.indexOf(String.fromCharCode(10) + '      - name: ', start + 1);
  const setup = text.slice(start, end);
  const condition = setup.split(String.fromCharCode(10)).find((l) => l.startsWith('        if: ')).slice('        if: '.length);
  const run = setup.split(String.fromCharCode(10)).find((l) => l.startsWith('        run: ')).slice('        run: '.length);
  assert.equal(condition, 'inputs.npm_ignore_scripts');
  assert.ok(setup.split(String.fromCharCode(10)).includes('        shell: bash'));
  if (evaluate(condition, inputs)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-env-'));
    try {
      const file = path.join(dir, 'github-env');
      fs.writeFileSync(file, '');
      execFileSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', run], {
        env: { PATH: process.env.PATH, GITHUB_ENV: file },
      });
      for (const line of fs.readFileSync(file, 'utf8').split(String.fromCharCode(10)).filter(Boolean)) {
        const i = line.indexOf('=');
        env[line.slice(0, i)] = line.slice(i + 1);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  return { rendered, env };
}

test('Claude caller inputs are optional and declare defaults', () => {
  const extra = declared('extra_allowed_tools');
  assert.equal(extra.required, false);
  assert.equal(extra.type, 'string');
  assert.equal(extra.default, '');
  const npm = declared('npm_ignore_scripts');
  assert.equal(npm.required, false);
  assert.equal(npm.type, 'boolean');
  assert.equal(npm.default, false);
});

test('default and empty Claude inputs keep the original allowedTools byte-identical', () => {
  const original = Buffer.from('--allowedTools "' + BASE + '"');
  for (const overrides of [{}, { extra_allowed_tools: '' }]) {
    assert.ok(Buffer.from(render(overrides).rendered).equals(original));
  }
});

test('non-empty extra_allowed_tools is appended with one comma', () => {
  assert.equal(render({ extra_allowed_tools: EXTRA }).rendered, '--allowedTools "' + BASE + ',' + EXTRA + '"');
  assert.equal(render({ extra_allowed_tools: 'Bash(npm ci)' }).rendered, '--allowedTools "' + BASE + ',Bash(npm ci)"');
});

test('npm_ignore_scripts sets the npm variable only when true', () => {
  for (const overrides of [{}, { npm_ignore_scripts: false }]) {
    const env = render(overrides).env;
    assert.equal(Object.hasOwn(env, 'npm_config_ignore_scripts'), false);
    assert.deepEqual(env, {});
  }
  assert.deepEqual(render({ npm_ignore_scripts: true }).env, { npm_config_ignore_scripts: 'true' });
  assert.equal(text.split('npm_config_ignore_scripts').length - 1, 1);
  assert.ok(!claudeStep().split(String.fromCharCode(10)).includes('        env:'));
});
