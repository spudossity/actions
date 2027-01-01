'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const hb = require('./ci-handback.js');

const ROOT = path.join(__dirname, '..');
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const REPO = 'spudossity/agent-framework';
const BT = '\x60';

function core() {
  const logs = [];
  return { logs, info: (m) => logs.push(m), warning: (m) => logs.push('WARN ' + m) };
}

function botComment(body) {
  return { body, user: { login: 'spudossity-release[bot]', type: 'Bot' } };
}
function handbackMarker(sha, n) {
  return botComment('<!-- ci-handback sha=' + sha + ' n=' + n + ' -->\nbody');
}

// Minimal fake of the GitHub API surface the module uses.
function fakeGitHub(state) {
  const calls = [];
  return {
    calls,
    async request(route, params = {}) {
      calls.push(route);
      const page = params.page || 1;
      const slice = (arr) => arr.slice((page - 1) * 100, page * 100);
      switch (route) {
        case 'GET /repos/{owner}/{repo}/actions/runs/{run_id}': {
          const r = state.runs.find((x) => x.id === params.run_id);
          if (!r) throw new Error('no run ' + params.run_id);
          return { data: r };
        }
        case 'GET /repos/{owner}/{repo}/pulls':
          return { data: slice(state.prs) };
        case 'GET /repos/{owner}/{repo}/actions/runs':
          if (state.listRunsFails) throw new Error('list runs failed');
          return { data: { workflow_runs: slice(state.runs.filter((r) => r.head_sha === params.head_sha)) } };
        case 'GET /repos/{owner}/{repo}/issues/{issue_number}/comments':
          return { data: slice(state.comments) };
        case 'GET /repos/{owner}/{repo}/actions/runs/{run_id}/attempts/{attempt_number}/jobs':
        case 'GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs':
          return { data: { jobs: slice(state.jobs[params.run_id] || []) } };
        case 'GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs': {
          const l = state.logs[params.job_id];
          if (l === undefined) { const e = new Error('gone'); e.status = 410; throw e; }
          return { data: l };
        }
        default:
          throw new Error('unexpected route ' + route);
      }
    },
  };
}

function run(over = {}) {
  return {
    id: 1, name: 'ci', event: 'pull_request', status: 'completed', conclusion: 'failure',
    head_branch: 'claude/issue-1', head_sha: SHA_A, run_attempt: 1,
    head_repository: { full_name: REPO }, ...over,
  };
}
function pr(over = {}) {
  return { number: 7, state: 'open', head: { ref: 'claude/issue-1', sha: SHA_A, repo: { full_name: REPO } }, ...over };
}
function baseState(over = {}) {
  return { runs: [run()], prs: [pr()], comments: [], jobs: {}, logs: {}, ...over };
}
const ctx = { repo: { owner: 'spudossity', repo: 'agent-framework' } };

async function decide(state, opts = {}) {
  const github = fakeGitHub(state);
  const c = core();
  const d = await hb.decide({ github, context: ctx, core: c, runId: opts.runId || 1, workflows: opts.workflows || '["ci","build-push"]' });
  return { d, github, c };
}

// ---------- eligibility ----------

test('eligible failed run on claude/* same-repo PR at current head decides handback 1', async () => {
  const { d } = await decide(baseState());
  assert.equal(d.action, 'handback');
  assert.equal(d.n, 1);
  assert.equal(d.prNumber, 7);
});

test('non-claude branch is a no-op', async () => {
  const { d } = await decide(baseState({ runs: [run({ head_branch: 'feat/x' })] }));
  assert.equal(d.action, 'noop');
  assert.match(d.reason, /not claude/);
});

test('branch merely containing claude/ but not starting with it is a no-op', async () => {
  const { d } = await decide(baseState({ runs: [run({ head_branch: 'feat/claude/x' })] }));
  assert.equal(d.action, 'noop');
});

test('non-pull_request event is a no-op', async () => {
  const { d } = await decide(baseState({ runs: [run({ event: 'push' })] }));
  assert.equal(d.action, 'noop');
});

test('fork run (head repository differs) is a no-op', async () => {
  const { d } = await decide(baseState({ runs: [run({ head_repository: { full_name: 'someone/agent-framework' } })] }));
  assert.equal(d.action, 'noop');
  assert.match(d.reason, /fork/);
});

test('fork PR head repo is a no-op', async () => {
  const { d } = await decide(baseState({ prs: [pr({ head: { ref: 'claude/issue-1', sha: SHA_A, repo: { full_name: 'someone/agent-framework' } } })] }));
  assert.equal(d.action, 'noop');
});

test('stale run for an older SHA than the PR head is a no-op', async () => {
  const { d } = await decide(baseState({ prs: [pr({ head: { ref: 'claude/issue-1', sha: SHA_B, repo: { full_name: REPO } } })] }));
  assert.equal(d.action, 'noop');
  assert.match(d.reason, /stale/);
});

test('no open PR, or more than one open PR for the branch, is a no-op', async () => {
  assert.equal((await decide(baseState({ prs: [] }))).d.action, 'noop');
  assert.equal((await decide(baseState({ prs: [pr(), pr({ number: 8 })] }))).d.action, 'noop');
});

// ---------- last watched run finishes ----------

test('exits while another watched run on the SHA is still in progress', async () => {
  const { d } = await decide(baseState({ runs: [run(), run({ id: 2, name: 'build-push', status: 'in_progress', conclusion: null })] }));
  assert.equal(d.action, 'noop');
  assert.match(d.reason, /in_progress/);
});

test('unwatched runs still in progress do not block', async () => {
  const { d } = await decide(baseState({ runs: [run(), run({ id: 3, name: 'OTel Export', status: 'in_progress', conclusion: null })] }));
  assert.equal(d.action, 'handback');
});

test('triggering run succeeded, but an earlier watched run failed: last finisher posts and lists the failed run', async () => {
  const state = baseState({ runs: [run({ id: 2, name: 'build-push', conclusion: 'success' }), run({ id: 1, name: 'ci', conclusion: 'failure' })] });
  const { d } = await decide(state, { runId: 2 });
  assert.equal(d.action, 'handback');
  assert.deepEqual(d.failedRuns.map((r) => r.name), ['ci']);
});

test('all watched runs succeeded: no-op, and comments are never read', async () => {
  const { d, github } = await decide(baseState({ runs: [run({ conclusion: 'success' })] }));
  assert.equal(d.action, 'noop');
  assert.ok(!github.calls.includes('GET /repos/{owner}/{repo}/issues/{issue_number}/comments'));
});

test('cancelled, timed_out and skipped conclusions do not count as failures', async () => {
  for (const conclusion of ['cancelled', 'timed_out', 'skipped']) {
    const { d } = await decide(baseState({ runs: [run({ conclusion })] }));
    assert.equal(d.action, 'noop', conclusion);
  }
});

test('latest attempt still running (re-run started) is a no-op', async () => {
  const state = baseState();
  const github = fakeGitHub(state);
  const orig = github.request;
  let seen = 0;
  github.request = async (route, params) => {
    const res = await orig(route, params);
    if (route === 'GET /repos/{owner}/{repo}/actions/runs/{run_id}' && ++seen === 2) {
      return { data: { ...res.data, status: 'in_progress', run_attempt: 2 } };
    }
    return res;
  };
  const d = await hb.decide({ github, context: ctx, core: core(), runId: 1, workflows: '["ci"]' });
  assert.equal(d.action, 'noop');
  assert.match(d.reason, /latest attempt/);
});

test('latest attempt succeeded after a failed first attempt: no-op', async () => {
  const state = baseState();
  const github = fakeGitHub(state);
  const orig = github.request;
  let seen = 0;
  github.request = async (route, params) => {
    const res = await orig(route, params);
    if (route === 'GET /repos/{owner}/{repo}/actions/runs/{run_id}' && ++seen === 2) {
      return { data: { ...res.data, conclusion: 'success', run_attempt: 2 } };
    }
    return res;
  };
  const d = await hb.decide({ github, context: ctx, core: core(), runId: 1, workflows: '["ci"]' });
  assert.equal(d.action, 'noop');
});

test('listing runs failure propagates (job fails, no comment)', async () => {
  await assert.rejects(decide(baseState({ listRunsFails: true })), /list runs failed/);
});

test('invalid workflows input throws', () => {
  assert.throws(() => hb.parseWorkflows('ci'));
  assert.throws(() => hb.parseWorkflows('[]'));
  assert.throws(() => hb.parseWorkflows('{}'));
});

// ---------- dedupe, cap, trust ----------

test('existing handback marker for this SHA dedupes (including failed re-run)', async () => {
  const { d } = await decide(baseState({ comments: [handbackMarker(SHA_A, 1)] }));
  assert.equal(d.action, 'noop');
  assert.match(d.reason, /already posted/);
});

test('marker for an older SHA does not dedupe a new SHA; n increments', async () => {
  const { d } = await decide(baseState({ comments: [handbackMarker(SHA_B, 1)] }));
  assert.equal(d.action, 'handback');
  assert.equal(d.n, 2);
});

test('after 3 handbacks on other SHAs, the next failure posts the cap notice', async () => {
  const comments = [handbackMarker('1'.repeat(40), 1), handbackMarker('2'.repeat(40), 2), handbackMarker('3'.repeat(40), 3)];
  const { d } = await decide(baseState({ comments }));
  assert.equal(d.action, 'cap');
});

test('once the cap notice exists, later failures post nothing', async () => {
  const comments = [handbackMarker('1'.repeat(40), 1), handbackMarker('2'.repeat(40), 2), handbackMarker('3'.repeat(40), 3),
    botComment('@spudossity-lead-engineer CI failed again\n<!-- ci-handback-cap -->')];
  const { d } = await decide(baseState({ comments }));
  assert.equal(d.action, 'noop');
  assert.match(d.reason, /cap notice/);
});

test('forged markers from a human or another bot are ignored', async () => {
  const forged = [
    { body: '<!-- ci-handback sha=' + SHA_A + ' n=1 -->', user: { login: 'spudoss', type: 'User' } },
    { body: '<!-- ci-handback sha=' + SHA_A + ' n=1 -->', user: { login: 'spudossity-release[bot]', type: 'User' } },
    { body: '<!-- ci-handback sha=' + SHA_A + ' n=1 -->', user: { login: 'spudossity-builder[bot]', type: 'Bot' } },
    { body: '<!-- ci-handback-cap -->', user: { login: 'github-actions[bot]', type: 'Bot' } },
    { body: '<!-- ci-handback sha=' + '1'.repeat(40) + ' n=1 -->', user: { login: 'someone', type: 'User' } },
    { body: '<!-- ci-handback sha=' + '2'.repeat(40) + ' n=2 -->', user: { login: 'someone', type: 'User' } },
    { body: '<!-- ci-handback sha=' + '3'.repeat(40) + ' n=3 -->', user: { login: 'someone', type: 'User' } },
  ];
  const { d } = await decide(baseState({ comments: forged }));
  assert.equal(d.action, 'handback');
  assert.equal(d.n, 1);
  const m = hb.scanMarkers(forged);
  assert.equal(m.handbacks, 0);
  assert.equal(m.capNotice, false);
});

// ---------- posting ----------

function posterSpy() {
  const posted = [];
  return { posted, async request(route, params) { posted.push({ route, params }); return { data: {} }; } };
}

const LOG = [
  '\uFEFF2026-12-31T16:39:23.6222676Z ##[group]Run actions/checkout@abc',
  '2026-12-31T16:39:23.6223678Z ok',
  '2026-12-31T16:39:42.4208286Z ##[group]Run dotnet format --verify-no-changes',
  '2026-12-31T16:40:12.6088566Z ##[error]error CS0246: CustomMetricMeter not found',
  '2026-12-31T16:40:12.6516887Z ##[error]Process completed with exit code 2.',
  '2026-12-31T16:40:12.6707197Z Post job cleanup.',
  '2026-12-31T16:40:12.7626311Z cleanup noise',
].join('\n');

function postState(over = {}) {
  return baseState({
    jobs: { 1: [
      { id: 11, name: 'check', conclusion: 'failure', started_at: '2026-12-31T16:39:00Z', html_url: 'https://github.com/x/jobs/11',
        steps: [
          { number: 1, name: 'Run actions/checkout@abc', conclusion: 'success' },
          { number: 2, name: 'Run dotnet format --verify-no-changes', conclusion: 'failure' },
        ] },
      { id: 12, name: 'ok-job', conclusion: 'success', started_at: '2026-12-31T16:38:00Z', html_url: 'u', steps: [] },
    ] },
    logs: { 11: LOG },
    ...over,
  });
}

test('post writes one handback comment with the template, table and failed-step excerpt', async () => {
  const state = postState();
  const { d } = await decide(state);
  const poster = posterSpy();
  const res = await hb.post({ github: fakeGitHub(state), poster, context: ctx, core: core(), decision: d });
  assert.equal(res.posted, true);
  assert.equal(poster.posted.length, 1);
  const body = poster.posted[0].params.body;
  const lines = body.split('\n');
  assert.equal(lines[0], '<!-- ci-handback sha=' + SHA_A + ' n=1 -->');
  assert.equal(lines[1], '@' + 'claude Persona: builder. See [claude/personas/builder.md](https://github.com/spudossity/.github/blob/main/claude/personas/builder.md).');
  assert.ok(body.includes('CI failed on aaaaaaa. Automatic handback 1 of 3.'));
  assert.ok(body.includes('| ci | check | Run dotnet format --verify-no-changes | [job](https://github.com/x/jobs/11) |'));
  assert.ok(!body.includes('ok-job'));
  assert.ok(body.includes('error CS0246'));
  assert.ok(!body.includes('cleanup noise'));
  assert.ok(!body.includes('##[group]Run actions/checkout'));
  assert.ok(body.includes(BT.repeat(3) + 'text\n'));
  assert.ok(body.endsWith('Please fix this on this branch. In your final comment, map each acceptance criterion to a named test. Ask Lead Engineer if you get stuck.'));
  assert.equal(poster.posted[0].params.issue_number, 7);
});

test('post caps at 3 jobs and reports log unavailable when logs cannot be read', async () => {
  const jobs = [1, 2, 3, 4].map((i) => ({ id: 20 + i, name: 'build ' + i, conclusion: 'failure', started_at: '2026-12-31T16:4' + i + ':00Z', html_url: 'u' + i, steps: [] }));
  const state = postState({ jobs: { 1: jobs }, logs: { 21: 'x', 22: 'y' } });
  const { d } = await decide(state);
  const poster = posterSpy();
  await hb.post({ github: fakeGitHub(state), poster, context: ctx, core: core(), decision: d });
  const body = poster.posted[0].params.body;
  assert.equal((body.match(/<details>/g) || []).length, 3);
  assert.ok(!body.includes('build 4'));
  assert.ok(body.includes('log unavailable'));
});

test('post re-checks markers: if a handback for this SHA appeared, nothing is posted', async () => {
  const state = postState();
  const { d } = await decide(state);
  state.comments = [handbackMarker(SHA_A, 1)];
  const poster = posterSpy();
  const res = await hb.post({ github: fakeGitHub(state), poster, context: ctx, core: core(), decision: d });
  assert.equal(res.posted, false);
  assert.equal(poster.posted.length, 0);
});

test('cap notice is posted once, tags Lead Engineer, and has no Claude mention', async () => {
  const comments = [handbackMarker('1'.repeat(40), 1), handbackMarker('2'.repeat(40), 2), handbackMarker('3'.repeat(40), 3)];
  const state = postState({ comments });
  const { d } = await decide(state);
  assert.equal(d.action, 'cap');
  const poster = posterSpy();
  await hb.post({ github: fakeGitHub(state), poster, context: ctx, core: core(), decision: d });
  const body = poster.posted[0].params.body;
  assert.equal(body, '@spudossity-lead-engineer CI failed again on aaaaaaa after 3 automatic handbacks. Automatic handback is stopped for this PR.\n<!-- ci-handback-cap -->');
  assert.ok(!body.includes('@' + 'claude'));
  // Later failure: nothing more.
  state.comments = [...comments, botComment(body)];
  const again = await decide(state);
  assert.equal(again.d.action, 'noop');
});

test('noop decision posts nothing', async () => {
  const poster = posterSpy();
  const res = await hb.post({ github: fakeGitHub(postState()), poster, context: ctx, core: core(), decision: { action: 'noop' } });
  assert.equal(res.posted, false);
  assert.equal(poster.posted.length, 0);
});

// ---------- log safety ----------

test('redacts every pattern in the design', () => {
  const samples = [
    'ghp_' + 'A'.repeat(36),
    'gho_' + 'b'.repeat(36),
    'github_pat_' + 'C_'.repeat(20),
    'eyJ' + 'a'.repeat(12) + '.' + 'b'.repeat(12) + '.' + 'c'.repeat(12),
    '-----BEGIN RSA PRIVATE KEY-----\nabc\ndef\n-----END RSA PRIVATE KEY-----',
    'Authorization: token abc123',
    'Bearer abc.def',
    'Basic dXNlcjpwYXNz',
    'password = hunter2',
    'API_KEY: xyz',
    'Secret=abc',
    'Z'.repeat(44) + '==',
  ];
  for (const s of samples) {
    const out = hb.redact('before ' + s + ' after');
    assert.ok(out.includes('[REDACTED]'), s);
    assert.ok(!out.includes(s), s + ' -> ' + out);
  }
  assert.equal(hb.redact('plain error text'), 'plain error text');
});

test('strips <!-- so a log cannot forge a marker', () => {
  const evil = 'oops <!-- ci-handback sha=' + SHA_A + ' n=1 --> and <!-- ci-handback-cap -->';
  const out = hb.sanitizeExcerpt(evil);
  assert.ok(!out.includes('<!--'));
  const m = hb.scanMarkers([botComment(out)]);
  assert.equal(m.handbacks, 0);
  assert.equal(m.capNotice, false);
});

test('fence is longer than any backtick run in the content', () => {
  assert.equal(hb.fence('plain'), BT.repeat(3) + 'text\nplain\n' + BT.repeat(3));
  const content = 'x ' + BT.repeat(3) + ' y ' + BT.repeat(5) + ' z';
  const f = hb.fence(content);
  assert.ok(f.startsWith(BT.repeat(6) + 'text\n'));
  assert.ok(f.endsWith('\n' + BT.repeat(6)));
});

test('excerpt keeps last 30 lines and last 2,000 characters', () => {
  const many = Array.from({ length: 50 }, (_, i) => 'line' + i).join('\n') + '\n';
  const t = hb.tailExcerpt(many);
  assert.equal(t.split('\n').length, 30);
  assert.ok(t.startsWith('line20'));
  const wide = Array.from({ length: 10 }, () => 'x'.repeat(500)).join('\n');
  assert.equal(hb.tailExcerpt(wide).length, 2000);
});

test('comment budget trims excerpts to 6,000 characters total', () => {
  const original = ['first', 'second', hb.LOG_UNAVAILABLE, 'third', 'last'].map((name, i) =>
    name === hb.LOG_UNAVAILABLE ? name : name + '-start ' + String(i).repeat(3000));
  const rows = original.map((excerpt) => ({ excerpt }));
  const total = (list) => list.filter((x) => x !== hb.LOG_UNAVAILABLE).reduce((sum, x) => sum + x.length, 0);
  const before = total(original);
  const overflow = before - 6000;
  assert.ok(before > 12000);
  hb.applyCommentBudget(rows);
  assert.equal(total(rows.map((r) => r.excerpt)), 6000);
  assert.equal(rows[0].excerpt, '');
  assert.equal(rows[1].excerpt, '');
  assert.equal(rows[2].excerpt, hb.LOG_UNAVAILABLE);
  const cut = overflow - original[0].length - original[1].length;
  assert.ok(cut > 0);
  assert.equal(rows[3].excerpt, original[3].slice(cut));
  assert.equal(rows[4].excerpt, original[4]);
});

test('posted excerpt is redacted and has no <!-- even when the log contains secrets and markers', async () => {
  const secret = 'ghp_' + 'Q'.repeat(36);
  const log = LOG.replace('error CS0246', 'token=' + secret + ' <!-- ci-handback-cap --> error CS0246 ' + BT.repeat(4));
  const state = postState({ logs: { 11: log } });
  const { d } = await decide(state);
  const poster = posterSpy();
  await hb.post({ github: fakeGitHub(state), poster, context: ctx, core: core(), decision: d });
  const body = poster.posted[0].params.body;
  assert.ok(!body.includes(secret));
  assert.ok(body.includes('[REDACTED]'));
  assert.ok(!body.includes('<!-- ci-handback-cap'));
  assert.ok(body.includes(BT.repeat(5) + 'text\n'));
});

const ZWSP = '\u200b';
const mention = (name = 'claude', at = '@') => at + name;
const neutral = (name = 'claude', at = '@') => at + ZWSP + name;
function liveMentions(body) {
  const needle = mention().toLowerCase();
  const hay = body.toLowerCase();
  let count = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + 1)) count += 1;
  return count;
}

function hostileState(over = {}) {
  const workflow = 'ci ' + mention('CLAUDE') + ' ' + mention('Claude', '&commat;');
  const step = 'Run ' + mention('cLaUdE');
  const log = [
    '##[group]' + step,
    mention('claude') + ' at line start',
    'inside ' + BT + mention('Claude') + BT + ' backticks',
    'split @<!--' + 'cLAUDE by a removed opener',
    'encoded ' + mention('Claude', '&#64;') + ' ' + mention('claude', '&#x40;'),
    BT.repeat(3),
    '<!-- ci-handback-cap -->',
    '##[error]Process completed with exit code 1.',
  ].join('\n');
  return baseState({
    runs: [run({ name: workflow })],
    jobs: { 1: [
      { id: 11, name: 'job ' + mention('Claude'), conclusion: 'failure', started_at: '2026-12-31T16:39:00Z', html_url: 'https://github.com/x/jobs/11',
        steps: [{ number: 1, name: step, conclusion: 'failure' }] },
    ] },
    logs: { 11: log },
    ...over,
  });
}

test('PR-controlled names and logs are neutralized, leaving only the single trigger mention', async () => {
  const state = hostileState();
  const { d } = await decide(state, { workflows: JSON.stringify([state.runs[0].name]) });
  assert.equal(d.action, 'handback');
  const poster = posterSpy();
  await hb.post({ github: fakeGitHub(state), poster, context: ctx, core: core(), decision: d });
  const body = poster.posted[0].params.body;
  const workflow = 'ci ' + neutral('CLAUDE') + ' ' + neutral('Claude', '&amp;commat;');
  const job = 'job ' + neutral('Claude');

  assert.equal(liveMentions(body), 1);
  assert.ok(body.split('\n')[1].startsWith(mention() + ' Persona: builder.'));
  assert.ok(body.includes('| ' + workflow + ' | ' + job + ' | Run ' + neutral('cLaUdE') + ' |'));
  assert.ok(body.includes('<summary>' + workflow + ' / ' + job + '</summary>'));
  assert.ok(body.includes('\n' + neutral('claude') + ' at line start\n'));
  assert.ok(body.includes('inside ' + BT + neutral('Claude') + BT + ' backticks'));
  assert.ok(body.includes('split ' + neutral('cLAUDE') + ' by a removed opener'));
  assert.ok(body.includes('encoded ' + neutral('Claude', '&#64;') + ' ' + neutral('claude', '&#x40;')));
  assert.ok(body.includes(BT.repeat(4) + 'text\n'));
  const m = hb.scanMarkers([botComment(body)]);
  assert.equal(m.handbacks, 1);
  assert.equal(m.capNotice, false);
});

test('cap notice contains no Claude mention even when the failed run has hostile names and logs', async () => {
  const comments = [handbackMarker('1'.repeat(40), 1), handbackMarker('2'.repeat(40), 2), handbackMarker('3'.repeat(40), 3)];
  const state = hostileState({ comments });
  const { d } = await decide(state, { workflows: JSON.stringify([state.runs[0].name]) });
  assert.equal(d.action, 'cap');
  const poster = posterSpy();
  await hb.post({ github: fakeGitHub(state), poster, context: ctx, core: core(), decision: d });
  const body = poster.posted[0].params.body;
  assert.equal(liveMentions(body), 0);
  assert.ok(body.startsWith('@spudossity-lead-engineer '));
});

test('mentions are neutralized before per-job truncation, including fallback logs', async () => {
  // 2000-character log ending in a mention: inserting U+200B makes it 2001,
  // so exactly one leading character is cut only if neutralization runs first.
  const logs = [
    'a '.repeat(996) + ' ' + mention('Claude'),
    'q' + mention('CLAUDE') + ' '.repeat(1999 - 1),
    'q' + mention('claude') + ' '.repeat(1999),
  ];
  for (const log of logs) {
    const state = postState({
      jobs: { 1: [{ id: 11, name: 'check', conclusion: 'failure', html_url: 'u', steps: [] }] },
      logs: { 11: log },
    });
    const { d } = await decide(state);
    const poster = posterSpy();
    await hb.post({ github: fakeGitHub(state), poster, context: ctx, core: core(), decision: d });
    const body = poster.posted[0].params.body;
    assert.equal(liveMentions(body), 1);
    const excerpt = body.split(BT.repeat(3) + 'text\n')[1].split('\n' + BT.repeat(3))[0];
    assert.ok(excerpt.length <= 2000);
    assert.equal(excerpt, hb.tailExcerpt(hb.neutralizeMentions(log)));
  }
  assert.equal(logs[0].length, 2000);
  const first = hb.tailExcerpt(hb.sanitizeExcerpt(logs[0]));
  assert.equal(first, logs[0].slice(1).replace(mention('Claude'), neutral('Claude')));

  // Budget trimming can cut between the at-sign and U+200B; the remainder is still safe.
  const rows = [
    { excerpt: 'abc' + neutral('claude') + ' tail' },
    { excerpt: 'z'.repeat(6000) },
  ];
  rows[1].excerpt = 'z'.repeat(6004 - rows[0].excerpt.length);
  hb.applyCommentBudget(rows); // cuts 4 characters: 'abc' and the at-sign
  assert.equal(rows[0].excerpt, ZWSP + 'claude tail');
  const built = hb.buildHandbackBody({ sha: SHA_A, n: 1, rows: rows.map((r) => ({ workflow: 'ci', job: 'check', step: 'test', url: 'u', excerpt: r.excerpt })) });
  assert.equal(liveMentions(built), 1);
});

test('disagreement between run list and per-run lookup does not post while either shows a run in progress', async () => {
  const cases = [
    { listed: 'in_progress', lookup: 'completed', reason: /^watched run 2 \(build-push\) is in_progress$/ },
    { listed: 'completed', lookup: 'in_progress', reason: /^latest attempt of watched run 2 \(build-push\) is in_progress$/ },
  ];
  for (const c of cases) {
    const state = baseState({
      runs: [
        run({ id: 1, name: 'ci', status: 'completed', conclusion: 'failure' }),
        run({ id: 2, name: 'build-push', status: c.listed, conclusion: c.listed === 'completed' ? 'success' : null }),
      ],
    });
    const github = fakeGitHub(state);
    const orig = github.request;
    github.request = async (route, params) => {
      const res = await orig(route, params);
      if (route === 'GET /repos/{owner}/{repo}/actions/runs/{run_id}' && params.run_id === 2) {
        return { data: { ...res.data, status: c.lookup, conclusion: c.lookup === 'completed' ? 'success' : null } };
      }
      return res;
    };
    const d = await hb.decide({ github, context: ctx, core: core(), runId: 1, workflows: '["ci","build-push"]' });
    assert.equal(d.action, 'noop', c.listed + ' / ' + c.lookup);
    assert.match(d.reason, c.reason);
  }

  // The triggering run is completed; both views of the other run completed -> posts.
  const state = baseState({ runs: [run(), run({ id: 2, name: 'build-push', status: 'completed', conclusion: 'success' })] });
  assert.equal((await decide(state)).d.action, 'handback');
});


const ENTITY_VARIANTS = [
  '&#64', '&#064', '&#0064', '&#64;', '&#064;',
  '&#x40', '&#x40;', '&#X40', '&#X40;', '&#x040',
  '&commat', '&commat;', '&COMMAT', '&COMMAT;',
  '&#X0040', '&#0064;',
];

function entityState(variant, over = {}) {
  const encoded = variant + 'claude';
  return postState({
    runs: [run({ name: 'ci ' + encoded })],
    jobs: { 1: [
      { id: 11, name: 'job ' + encoded, conclusion: 'failure', started_at: '2026-12-31T16:39:00Z', html_url: 'https://github.com/x/jobs/11',
        steps: [{ number: 1, name: 'Run step ' + encoded, conclusion: 'failure' }] },
    ] },
    logs: { 11: '##[group]Run step ' + encoded + '\nerror ' + encoded + '\n' },
    ...over,
  });
}

async function postBody(state) {
  const { d } = await decide(state, { workflows: JSON.stringify([state.runs[0].name]) });
  const poster = posterSpy();
  await hb.post({ github: fakeGitHub(state), poster, context: ctx, core: core(), decision: d });
  return { decision: d, body: poster.posted[0] && poster.posted[0].params.body };
}

test('semicolon-less decimal entity in workflow and job names in the summary leaves no live mention', async () => {
  const encoded = '&#64' + 'claude';
  const { decision, body } = await postBody(entityState('&#64'));
  assert.equal(decision.action, 'handback');
  const summary = body.split('\n').find((l) => l.startsWith('<details><summary>'));
  assert.equal(summary, '<details><summary>ci &amp;#64claude / job &amp;#64claude</summary>');
  assert.ok(!summary.includes(encoded));
  assert.equal(liveMentions(body), 1);
});

for (const variant of ENTITY_VARIANTS) {
  test('entity variant ' + variant + ' in names and logs leaves only the single trigger mention', async () => {
    const { decision, body } = await postBody(entityState(variant));
    assert.equal(decision.action, 'handback');
    assert.equal(liveMentions(body), 1, variant);
    const outside = body.split('<details>')[1].split('</summary>')[0];
    assert.ok(!outside.includes(variant + 'claude'), variant);
    assert.ok(outside.includes('&amp;' + variant.slice(1)), outside);
  });
}

test('escapeHtml escapes &, < and > once, and quotes only in attributes', () => {
  assert.equal(hb.escapeHtml('a & b < c > d " e'), 'a &amp; b &lt; c &gt; d " e');
  assert.equal(hb.escapeHtml('a & b " c', { attribute: true }), 'a &amp; b &quot; c');
  assert.equal(hb.escapeHtml('&amp;'), '&amp;amp;');
  assert.equal(hb.escapeHtml(null), '');
  assert.equal(hb.cell('x <b> & ' + mention('Claude') + '</b>'), 'x &lt;b&gt; &amp; ' + neutral('Claude') + '&lt;/b&gt;');
  assert.equal(hb.safeJobUrl('https://github.com/x/jobs/11'), 'https://github.com/x/jobs/11');
  assert.equal(hb.safeJobUrl('javascript:alert(1)'), '');
  assert.equal(hb.safeJobUrl('https://x/a)b'), '');
});

test('markup in names is escaped in the table and summary, and a bad job URL is not linked', async () => {
  const state = postState({
    jobs: { 1: [
      { id: 11, name: 'job </summary><b>&', conclusion: 'failure', html_url: 'javascript:alert(1)',
        steps: [{ number: 1, name: 'Run <x> & y', conclusion: 'failure' }] },
    ] },
  });
  const { body } = await postBody(state);
  assert.ok(body.includes('| ci | job &lt;/summary&gt;&lt;b&gt;&amp; | Run &lt;x&gt; &amp; y | job |'), body);
  assert.ok(body.includes('<details><summary>ci / job &lt;/summary&gt;&lt;b&gt;&amp;</summary>'));
  assert.ok(!body.includes('javascript:'));
});
// ---------- workflow and allowlist contract ----------

test('reusable workflow declares only the three read permissions and scoped token', () => {
  const y = fs.readFileSync(path.join(ROOT, '.github/workflows/ci-handback.yml'), 'utf8');
  const perms = [...y.matchAll(/^permissions:\s*(.*)$/gm)].map((m) => m[1].trim());
  assert.deepEqual(perms, ['{}']);
  const jobPerms = y.match(/ {4}permissions:\n((?: {6}.*\n)+)/)[1].trim().split('\n').map((l) => l.trim()).sort();
  assert.deepEqual(jobPerms, ['actions: read', 'contents: read', 'pull-requests: read']);
  const tokenPerms = [...y.matchAll(/^\s+(permission-[a-z-]+):/gm)].map((m) => m[1]);
  assert.deepEqual(tokenPerms, ['permission-pull-requests']);
  assert.match(y, /permission-pull-requests: write/);
  assert.match(y, /uses: actions\/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e # v3\.5\.0/);
  assert.match(y, /uses: actions\/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9\.0\.0/);
  for (const m of y.matchAll(/uses:\s*(\S+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, m[1]);
  assert.ok(!/ref:\s*\$\{\{\s*github\.event/.test(y));
});

test('both claude.yml allowlists contain spudossity-release[bot] and not dependency-steward', () => {
  const lines = fs.readFileSync(path.join(ROOT, '.github/workflows/claude.yml'), 'utf8').split('\n');
  const actors = lines.filter((l) => l.includes('contains(fromJSON(') && l.includes('github.actor'));
  const bots = lines.filter((l) => l.trim().startsWith('allowed_bots:'));
  assert.equal(actors.length, 1);
  assert.equal(bots.length, 1);
  const shared = lines.filter((l) => l.trim().startsWith('CLAUDE_ALLOWED_BOTS:'));
  assert.equal(shared.length, 1);
  assert.equal(bots[0].trim(), 'allowed_bots: ${{ env.CLAUDE_ALLOWED_BOTS }}');
  for (const l of [actors[0], shared[0]]) {
    assert.ok(l.includes('"spudossity-release[bot]"') || l.includes(',spudossity-release[bot]'), l);
    assert.ok(!l.includes('dependency-steward'), l);
  }
});
