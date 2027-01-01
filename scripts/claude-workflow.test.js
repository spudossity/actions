'use strict';

// Renders the Claude step's expressions from .github/workflows/claude.yml.
const test = require('node:test');
const os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');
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
  const tokens = expr.match(/'(?:[^']|'')*'|inputs\.[a-z_]+|steps\.fork\.outputs\.fork|[A-Za-z_][A-Za-z0-9_]*|!=|&&|\|\||[(),]|\S/g);
  let pos = 0;
  const fork = currentFork;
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
    if (t === 'steps.fork.outputs.fork') return () => fork;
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

let currentFork = 'false';

function render(overrides = {}, forkState = 'false') {
  currentFork = forkState;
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
  assert.equal(condition, "inputs.npm_ignore_scripts && steps.fork.outputs.fork != 'true'");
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

function validationStep() {
  const nl = String.fromCharCode(10);
  const start = text.indexOf('      - name: Validate extra allowed tools' + nl);
  assert.ok(start >= 0, 'missing validation step');
  assert.ok(start < text.indexOf(claudeStep()), 'validation must run before Claude');
  const end = text.indexOf(nl + '      - name: ', start + 1);
  assert.ok(end > start);
  const block = text.slice(start, end);
  const lines = block.split(nl);
  assert.ok(lines.includes('        shell: bash'));
  assert.ok(lines.includes("        if: steps.fork.outputs.fork != 'true'"));
  const envLines = lines.filter((l) => l.startsWith('          EXTRA_ALLOWED_TOOLS: '));
  assert.deepEqual(envLines, ['          EXTRA_ALLOWED_TOOLS: ' + '$' + '{{ inputs.extra_allowed_tools }}']);
  const runIndex = lines.indexOf('        run: |');
  assert.ok(runIndex >= 0);
  const body = [];
  for (const l of lines.slice(runIndex + 1)) {
    if (l.trim() === '') { body.push(''); continue; }
    assert.ok(l.startsWith('          '), l);
    body.push(l.slice(10));
  }
  const script = body.join(nl);
  assert.ok(!script.includes('$' + '{{'), 'run script must not interpolate expressions');
  return script;
}

function validate(value) {
  const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', validationStep()], {
    env: { PATH: process.env.PATH, EXTRA_ALLOWED_TOOLS: value },
    encoding: 'utf8',
  });
  assert.ifError(r.error);
  return r;
}

// Prefer shell-quote, the parser used by claude-code-action. CI installs it.
// Local runs without it fall back to Python's POSIX shlex.
function parseClaudeArgs(args) {
  const modulePath = process.env.SHELL_QUOTE_MODULE;
  if (modulePath) {
    const { parse } = require(modulePath);
    // Match escapeShellMeta in claude-code-action base-action/src/parse-sdk-options.ts.
    const meta = '()|&;<>';
    const escaped = [...args].map((c) => {
      const i = meta.indexOf(c);
      return i < 0 ? c : String.fromCharCode(0xe000 + i);
    }).join('');
    const restore = (s) => [...s].map((c) => {
      const i = c.charCodeAt(0) - 0xe000;
      return i >= 0 && i < meta.length ? meta[i] : c;
    }).join('');
    return parse(escaped).flatMap((arg) => {
      if (typeof arg === 'string') return [restore(arg)];
      if (arg && typeof arg === 'object' && 'pattern' in arg) return [restore(arg.pattern)];
      return [arg];
    });
  }
  const code = 'import json, shlex, sys; print(json.dumps(shlex.split(sys.stdin.read(), posix=True)))';
  return JSON.parse(execFileSync('python3', ['-c', code], { input: args, encoding: 'utf8' }));
}

function validatedArgs(overrides = {}) {
  const value = Object.hasOwn(overrides, 'extra_allowed_tools')
    ? overrides.extra_allowed_tools
    : declared('extra_allowed_tools').default;
  if (validate(value).status !== 0) return null;
  return render(overrides).rendered;
}

test('extra_allowed_tools validation rejects double quotes and stops flag injection', () => {
  const cases = [
    [String.fromCharCode(34) + ' --dangerously-skip-permissions ' + String.fromCharCode(34), '--dangerously-skip-permissions'],
    ['Bash(npm ci)" --permission-mode bypassPermissions "', '--permission-mode'],
  ];
  for (const [value, flag] of cases) {
    // Without the validation step, the action-style parser sees the injected flag.
    assert.ok(parseClaudeArgs(render({ extra_allowed_tools: value }).rendered).includes(flag));
    const result = validate(value);
    assert.notEqual(result.status, 0, value);
    assert.match(result.stdout, /::error::extra_allowed_tools/);
    assert.equal(validatedArgs({ extra_allowed_tools: value }), null);
  }
});

test('extra_allowed_tools validation rejects the exact quote-breakout input from review', () => {
  const value = String.fromCharCode(34) + ' --dangerously-skip-permissions';
  assert.notEqual(validate(value).status, 0);
  assert.equal(validatedArgs({ extra_allowed_tools: value }), null);
  if (process.env.SHELL_QUOTE_MODULE) {
    assert.ok(parseClaudeArgs(render({ extra_allowed_tools: value }).rendered).includes('--dangerously-skip-permissions'));
  }
});

test('extra_allowed_tools validation rejects consecutive hyphens', () => {
  for (const value of ['--dangerously-skip-permissions', 'Bash(npm ci),--permission-mode bypassPermissions', 'a--b']) {
    const result = validate(value);
    assert.notEqual(result.status, 0, value);
    assert.match(result.stdout, /consecutive hyphens/);
    assert.equal(validatedArgs({ extra_allowed_tools: value }), null);
  }
});

test('extra_allowed_tools validation rejects newlines and other disallowed characters', () => {
  const nl = String.fromCharCode(10);
  const values = [
    'Bash(npm ci)' + nl,
    'Bash(npm ci)' + nl + 'Bash(npm run:*)',
    'Bash(npm ci)' + String.fromCharCode(13),
    'Bash(npm ci)' + String.fromCharCode(9),
    "Bash('npm ci')",
    'Bash(npm ci)' + String.fromCharCode(92),
    '$HOME',
    String.fromCharCode(96) + 'id' + String.fromCharCode(96),
    'Bash(npm ci);id',
    'Bash(npm ci)#comment',
  ];
  for (const value of values) {
    assert.notEqual(validate(value).status, 0, JSON.stringify(value));
    assert.equal(validatedArgs({ extra_allowed_tools: value }), null);
  }
});

test('extra_allowed_tools validation accepts the games tool list as one allowedTools value', () => {
  const games = 'Bash(npm ci),Bash(npm install:*),Bash(npm run:*),Bash(npx tsc:*),Bash(npx vitest:*),Bash(npx tsx:*),Bash(npx vite:*),Bash(npx playwright install chromium),Bash(npx playwright test:*)';
  const result = validate(games);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const args = validatedArgs({ extra_allowed_tools: games });
  assert.deepEqual(parseClaudeArgs(args), ['--allowedTools', BASE + ',' + games]);
});

test('extra_allowed_tools validation accepts empty input without changing claude_args', () => {
  const original = '--allowedTools "' + BASE + '"';
  assert.equal(validate('').status, 0);
  for (const overrides of [{}, { extra_allowed_tools: '' }]) {
    const args = validatedArgs(overrides);
    assert.ok(Buffer.from(args).equals(Buffer.from(original)));
    assert.deepEqual(parseClaudeArgs(args), ['--allowedTools', BASE]);
  }
});

test('npm ignore-scripts step is skipped for fork pull requests', () => {
  assert.deepEqual(render({ npm_ignore_scripts: true }, 'true').env, {});
  assert.deepEqual(render({ npm_ignore_scripts: true }, 'false').env, { npm_config_ignore_scripts: 'true' });
});

function trustStep() {
  const nl = String.fromCharCode(10);
  const start = text.indexOf('      - name: Determine pull request trust' + nl);
  assert.ok(start >= 0, 'missing pull request trust step');
  const end = text.indexOf(nl + '      - name: ', start + 1);
  assert.ok(end > start);
  assert.ok(start < text.indexOf(claudeStep()), 'trust step must run before Claude');
  const lines = text.slice(start, end).split(nl);
  const envIndex = lines.indexOf('        env:');
  const runIndex = lines.indexOf('        run: |');
  assert.ok(envIndex >= 0 && runIndex > envIndex);
  const env = {};
  for (const l of lines.slice(envIndex + 1, runIndex)) {
    const m = l.match(/^          (\w+): (.*)$/);
    assert.ok(m, l);
    const expr = '$' + '{{ ';
    assert.ok(m[2].startsWith(expr) && m[2].endsWith(' }}'), l);
    env[m[1]] = m[2].slice(expr.length, -3);
  }
  const script = lines.slice(runIndex + 1).map((l) => {
    assert.ok(l === '' || l.startsWith('          '), l);
    return l.slice(10);
  }).join(nl);
  assert.ok(!script.includes('$' + '{{'), 'run script must not interpolate expressions');
  return { env, script };
}

const BOT = 'spudossity-lead-engineer[bot]';
const REPO = 'spudossity/games';
const NL = String.fromCharCode(10);
const sharedBots = () => text.match(/^    env:\n      CLAUDE_ALLOWED_BOTS: "(.*)"$/m)[1];

function prData(author = BOT, head = REPO, base = REPO) {
  return {
    user: { login: author },
    head: { repo: head === null ? null : { full_name: head } },
    base: { repo: base === null ? null : { full_name: base } },
  };
}

function commentEvent(isPR = true) {
  const issue = { number: 16, user: { login: BOT } };
  if (isPR) issue.pull_request = { url: 'https://api.github.com/repos/spudossity/games/pulls/16' };
  return { issue };
}

function trust(eventName, event, api = {}) {
  const step = trustStep();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-trust-'));
  try {
    const output = path.join(dir, 'output');
    const calls = path.join(dir, 'calls');
    fs.writeFileSync(output, '');
    fs.writeFileSync(calls, '');
    fs.writeFileSync(path.join(dir, 'gh'), [
      '#!' + process.execPath,
      "const fs = require('node:fs');",
      "fs.appendFileSync(process.env.MOCK_CALLS, JSON.stringify(process.argv.slice(2)) + String.fromCharCode(10));",
      "if (process.env.MOCK_RESPONSE) fs.writeSync(1, process.env.MOCK_RESPONSE);",
      "process.exit(Number(process.env.MOCK_STATUS || 0));",
    ].join(NL), { mode: 0o755 });

    const context = { 'github.token': 'test-token', 'github.event_name': eventName };
    const env = {};
    for (const [name, expr] of Object.entries(step.env)) {
      if (Object.hasOwn(context, expr)) {
        env[name] = context[expr];
      } else {
        assert.ok(expr.startsWith('github.event.'), expr);
        const value = expr.slice('github.event.'.length).split('.').reduce((v, k) => v?.[k], event);
        env[name] = value === undefined || value === null ? '' : String(value);
      }
    }
    const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.script], {
      env: {
        PATH: dir + path.delimiter + process.env.PATH,
        GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: REPO,
        CLAUDE_ALLOWED_BOTS: sharedBots(),
        MOCK_CALLS: calls,
        MOCK_RESPONSE: api.raw !== undefined ? api.raw : api.pr ? JSON.stringify(api.pr) : '',
        MOCK_STATUS: String(api.status || 0),
        ...env,
      },
      encoding: 'utf8',
    });
    assert.ifError(r.error);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const m = fs.readFileSync(output, 'utf8').match(/^restrict_untrusted_prs=(true|false)\n$/);
    assert.ok(m, 'trust step must write a boolean output');
    return {
      value: m[1],
      calls: fs.readFileSync(calls, 'utf8').split(NL).filter(Boolean).map((l) => JSON.parse(l)),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const DIRECT = ['pull_request', 'pull_request_review', 'pull_request_review_comment'];

function assertPR(pr, expected) {
  const comment = trust('issue_comment', commentEvent(), { pr });
  assert.equal(comment.value, expected, JSON.stringify(pr));
  for (const event of DIRECT) {
    const direct = trust(event, { pull_request: pr });
    assert.equal(direct.value, expected, event + ' ' + JSON.stringify(pr));
    assert.deepEqual(direct.calls, []);
  }
}

test('trust: same-repo PR by a listed bot gives false', () => {
  const bots = sharedBots().split(',');
  assert.deepEqual(bots, [
    'spudossity-architect[bot]',
    'spudossity-builder[bot]',
    'spudossity-devops[bot]',
    'spudossity-lead-engineer[bot]',
    'spudossity-qa[bot]',
    'spudossity-reviewer[bot]',
    'spudossity-release[bot]',
  ]);
  const actorLine = text.split(NL).find((l) => l.includes('contains(fromJSON(') && l.includes('github.actor'));
  assert.deepEqual(JSON.parse(actorLine.match(/fromJSON\('(.*)'\)/)[1]), bots);
  for (const bot of bots) assertPR(prData(bot), 'false');
  assert.deepEqual(trust('issue_comment', commentEvent(), { pr: prData() }).calls,
    [['api', 'repos/spudossity/games/pulls/16']]);
});

test('trust: same-repo PR by an unlisted bot or a human gives true', () => {
  for (const author of ['spudossity-dependency-steward[bot]', 'dependabot[bot]', 'spudossity-other[bot]', 'some-user']) {
    assertPR(prData(author), 'true');
  }
});

test('trust: fork PR by a listed bot name gives true', () => {
  for (const head of ['someone/games', null]) assertPR(prData(BOT, head), 'true');
  assertPR(prData(BOT, REPO, 'other/games'), 'true');
});

test('trust: plain issue and non-PR events give true without an API call', () => {
  for (const event of ['issue_comment', 'issues', 'workflow_run', '']) {
    const result = trust(event, commentEvent(false), { pr: prData() });
    assert.equal(result.value, 'true', event);
    assert.deepEqual(result.calls, []);
  }
  assert.equal(trust('issues', { pull_request: prData() }).value, 'true');
});

test('trust: API error gives true', () => {
  assert.equal(trust('issue_comment', commentEvent(), { status: 1 }).value, 'true');
  assert.equal(trust('issue_comment', commentEvent(), { status: 1, pr: prData() }).value, 'true');
  assert.equal(trust('issue_comment', commentEvent(), { raw: 'not json' }).value, 'true');
});

test('trust: missing fields give true', () => {
  for (const event of DIRECT) assert.equal(trust(event, {}).value, 'true');
  for (const pr of [prData(''), prData(BOT, ''), prData(BOT, REPO, '')]) assertPR(pr, 'true');
  const noNumber = commentEvent();
  delete noNumber.issue.number;
  const missing = trust('issue_comment', noNumber, { pr: prData() });
  assert.equal(missing.value, 'true');
  assert.deepEqual(missing.calls, []);
  assert.equal(trust('issue_comment', commentEvent(), { pr: {} }).value, 'true');
});

test('trust: Claude step receives the computed restriction and defaults to restricted', () => {
  const lines = claudeStep().split(NL);
  assert.ok(lines.includes(
    "          restrict_untrusted_prs: " + "$" + "{{ steps.trust.outputs.restrict_untrusted_prs == 'false' && 'false' || 'true' }}"
  ));
  assert.ok(lines.includes('          allowed_bots: ' + '$' + '{{ env.CLAUDE_ALLOWED_BOTS }}'));
});
