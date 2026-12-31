'use strict';

// Runs the inline github-script blocks of .github/workflows/ci-handback.yml
// with the argument signature actions/github-script v9.0.0 injects, so the
// YAML-to-script glue is tested and not only decide()/post() with mocks.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const WORKFLOW = path.join(ROOT, '.github/workflows/ci-handback.yml');
const SHA = 'a'.repeat(40);
const REPO = 'spudossity/agent-framework';

// Parameter names, in order, that github-script v9.0.0 passes to the script.
// Source: actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3
// src/main.ts lines 74-86 (the object passed to callAsyncFunction), and
// src/async-function.ts line 26 (new AsyncFunction(...Object.keys(args), source)).
const GITHUB_SCRIPT_V9_ARGS = [
  'require',
  '__original_require__',
  'github',
  'octokit',
  'getOctokit',
  'context',
  'core',
  'exec',
  'glob',
  'io',
];

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

// Extract each step's script block (a literal block scalar) with its step name.
function inlineScripts(yamlText) {
  const lines = yamlText.split('\n');
  const out = [];
  let stepName = null;
  for (let i = 0; i < lines.length; i++) {
    const name = lines[i].match(/^\s*- name: (.+)$/);
    if (name) stepName = name[1].trim();
    const m = lines[i].match(/^(\s*)script: \|\s*$/);
    if (!m) continue;
    const indent = m[1].length;
    const body = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      if (lines[j].trim() !== '' && lines[j].search(/\S/) <= indent) break;
      body.push(lines[j]);
    }
    const nonEmpty = body.filter((l) => l.trim() !== '');
    const cut = Math.min(...nonEmpty.map((l) => l.search(/\S/)));
    out.push({ step: stepName, source: body.map((l) => l.slice(cut)).join('\n') });
    i = j - 1;
  }
  return out;
}

function fakeApi(state) {
  const calls = [];
  return {
    calls,
    async request(route, params = {}) {
      calls.push({ route, params, token: this.token });
      const page = params.page || 1;
      const slice = (arr) => arr.slice((page - 1) * 100, page * 100);
      switch (route) {
        case 'GET /repos/{owner}/{repo}/actions/runs/{run_id}':
          return { data: state.runs.find((x) => x.id === params.run_id) };
        case 'GET /repos/{owner}/{repo}/pulls':
          return { data: slice(state.prs) };
        case 'GET /repos/{owner}/{repo}/actions/runs':
          return { data: { workflow_runs: slice(state.runs) } };
        case 'GET /repos/{owner}/{repo}/issues/{issue_number}/comments':
          return { data: slice(state.comments) };
        case 'GET /repos/{owner}/{repo}/actions/runs/{run_id}/attempts/{attempt_number}/jobs':
        case 'GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs':
          return { data: { jobs: slice(state.jobs) } };
        case 'GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs':
          return { data: 'error: boom\n' };
        case 'POST /repos/{owner}/{repo}/issues/{issue_number}/comments':
          state.posted.push({ params, token: this.token });
          return { data: { id: 1 } };
        default:
          throw new Error('unexpected route ' + route);
      }
    },
  };
}

function client(token, state) {
  const api = fakeApi(state);
  api.token = token;
  // The real injected client has no getOctokit method.
  assert.equal(api.getOctokit, undefined);
  return api;
}

function scenario(conclusion) {
  return {
    runs: [{
      id: 1, name: 'ci', event: 'pull_request', status: 'completed', conclusion,
      head_branch: 'claude/issue-1', head_sha: SHA, run_attempt: 1,
      head_repository: { full_name: REPO },
    }],
    prs: [{ number: 7, state: 'open', head: { ref: 'claude/issue-1', sha: SHA, repo: { full_name: REPO } } }],
    comments: [],
    jobs: [{
      id: 11, name: 'check', conclusion: 'failure', started_at: '2026-12-31T16:39:00Z',
      html_url: 'https://github.com/x/jobs/11',
      steps: [{ number: 1, name: 'Run tests', conclusion: 'failure' }],
    }],
    posted: [],
  };
}

async function runGlue(state) {
  const scripts = inlineScripts(fs.readFileSync(WORKFLOW, 'utf8'));
  assert.equal(scripts.length, 2, 'expected two inline github-script steps');
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-handback-glue-'));
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-handback-temp-'));
  fs.cpSync(path.join(ROOT, 'scripts'), path.join(workspace, '.ci-handback', 'scripts'), { recursive: true });
  const keys = ['GITHUB_WORKSPACE', 'RUNNER_TEMP', 'RUN_ID', 'WATCHED_WORKFLOWS', 'APP_TOKEN'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { GITHUB_WORKSPACE: workspace, RUNNER_TEMP: runnerTemp, RUN_ID: '1', WATCHED_WORKFLOWS: '["ci"]', APP_TOKEN: 'app-token-value' });
  const outputs = {};
  const logs = [];
  const core = { info: (m) => logs.push(m), warning: (m) => logs.push(m), setOutput: (k, v) => { outputs[k] = v; } };
  const context = { repo: { owner: 'spudossity', repo: 'agent-framework' } };
  const github = client('github-token', state);
  const minted = [];
  const getOctokit = (token) => { minted.push(token); return client(token, state); };
  const run = async (source) => {
    const fn = new AsyncFunction(...GITHUB_SCRIPT_V9_ARGS, source);
    return fn(require, require, github, github, getOctokit, context, core, {}, {}, {});
  };
  try {
    await run(scripts[0].source);
    const action = outputs.action;
    // Mirror the workflow condition on the post step: action != 'noop'.
    if (action !== 'noop') await run(scripts[1].source);
    return { action, minted, logs };
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(runnerTemp, { recursive: true, force: true });
  }
}

test('inline github-script glue posts the handback with the injected getOctokit', async () => {
  const state = scenario('failure');
  const res = await runGlue(state);
  assert.equal(res.action, 'handback');
  assert.deepEqual(res.minted, ['app-token-value']);
  assert.equal(state.posted.length, 1);
  assert.equal(state.posted[0].token, 'app-token-value');
  assert.equal(state.posted[0].params.issue_number, 7);
  assert.ok(state.posted[0].params.body.startsWith('<!-- ci-handback sha=' + SHA + ' n=1 -->'));
});

test('inline github-script glue skips posting when the decision is a no-op', async () => {
  const state = scenario('success');
  const res = await runGlue(state);
  assert.equal(res.action, 'noop');
  assert.deepEqual(res.minted, []);
  assert.equal(state.posted.length, 0);
});
