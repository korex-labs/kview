import assert from 'node:assert/strict';
import test from 'node:test';
import { ciPlan, commands, paths, resolve, selectTests } from './affected-tests.mjs';

const files = [
  'internal/server/http_test.go', 'internal/kube/dto/pod_test.go',
  'internal/kube/dto/pod.go', 'internal/kube/client.go', 'internal/server/http.go',
  'internal/dataplane/store.go', 'ui/src/App.test.tsx', 'ui/src/App.bootstrap.test.tsx',
  'ui/src/components/pods/Table.test.tsx', 'ui/src/components/pods/Table.live.test.tsx',
  'ui/src/components/nodes/Drawer.test.tsx', 'ui/src/components/help/HelpView.test.tsx',
  'scripts/affected-tests.test.mjs',
];
const select = (...changed) => selectTests(changed, files);

test('CI applies limits after subtracting baseline and never truncates the plan', () => {
  const ui = Array.from({ length: 10 }, (_, i) => `src/View${i}.test.tsx`);
  const go = ['./a', './b', './c'];
  const plan = { kind: 'targeted', go: [...go, './base'], ui: [...ui, 'src/unit.test.ts'], node: ['scripts/affected-tests.test.mjs'], reasons: [] };
  const exact = ciPlan(plan, ['./base']);
  assert.deepEqual(exact.go, go);
  assert.deepEqual(exact.ui, ui);
  assert.equal(commands(exact).length, 2);
  for (const over of [ciPlan(plan, []), ciPlan({ ...plan, go, ui: [...ui, 'src/Extra.test.tsx'] }, [])]) {
    assert.equal(over.kind, 'fallback');
    assert.ok(over.reasons.length);
    assert.deepEqual(commands(over), []);
  }
  assert.equal(ciPlan(select('internal/server/http.go'), ['./internal/server']).kind, 'baseline');
  assert.equal(ciPlan(select('Makefile'), []).kind, 'fallback');
  assert.equal(ciPlan(select('README.md'), []).kind, 'docs-only');
});

test('unknown base is explicit and never silently replaced by another ref', () => {
  const calls = [];
  assert.throws(() => resolve('missing', 'base', (...args) => {
    calls.push(args);
    throw new Error('not found');
  }), /Unknown base/);
  assert.deepEqual(calls, [['rev-parse', '--verify', '--end-of-options', 'missing^{commit}']]);
});

test('NUL paths retain spaces and newlines; a partial record cannot pass', () => {
  assert.deepEqual(paths('a b\0c\nd\0'), ['a b', 'c\nd']);
  assert.throws(() => paths('partial'));
});

test('deleted and added files select both surviving packages once', () => {
  const plan = select('internal/server/old.go', 'internal/kube/new.go', 'internal/kube/new_test.go');
  assert.deepEqual(plan.go, ['./internal/kube', './internal/server']);
  assert.deepEqual(plan.ui, []);
  assert.equal(commands(plan).length, 1);
});

test('renamed UI feature covers old and new scenarios, never deleted paths', () => {
  const plan = select('ui/src/components/pods/Old.test.tsx', 'ui/src/components/nodes/Drawer.tsx');
  assert.deepEqual(plan.ui, ['src/components/nodes/Drawer.test.tsx',
    'src/components/pods/Table.live.test.tsx', 'src/components/pods/Table.test.tsx']);
  assert.deepEqual(select('ui/src/components/pods/Table.test.tsx').ui, ['src/components/pods/Table.test.tsx']);
});

test('shared DTOs include consumers on both sides; a DTO test alone stays local', () => {
  const plan = select('internal/kube/dto/pod.go');
  assert.deepEqual(plan.go, ['./internal/dataplane', './internal/kube', './internal/kube/dto', './internal/server']);
  assert.deepEqual(plan.ui, ['src/App.bootstrap.test.tsx', 'src/App.test.tsx']);
  assert.deepEqual(select('ui/src/types/api.ts').go, ['./internal/kube/dto', './internal/server']);
  assert.deepEqual(select('internal/kube/dto/pod_test.go').go, ['./internal/kube/dto']);
});

test('docs baseline is explicit; in-app help has a mounted consumer', () => {
  const docs = select('README.md', 'docs/guide.md');
  assert.equal(docs.kind, 'docs-only');
  assert.deepEqual(commands(docs, 'a', 'b'), [['git', 'diff', '--check', 'a', 'b', '--']]);
  assert.deepEqual(select('docs/user/page.md').ui, ['src/components/help/HelpView.test.tsx']);
});

test('empty, missing or partially unmapped selections cannot run a partial or full suite', () => {
  for (const plan of [select(), select('gone/file.go'), select('Makefile', 'internal/server/http.go'),
    select('internal/dataplane/store.go'), selectTests(['ui/src/App.tsx'], [])]) {
    assert.equal(plan.kind, 'fallback');
    assert.ok(plan.reasons.length);
    assert.deepEqual(commands(plan), []);
  }
});

test('standalone selector test is explicit and UI filters stay single arguments', () => {
  assert.deepEqual(commands(select('scripts/affected-tests.mjs')), [['node', '--test', 'scripts/affected-tests.test.mjs']]);
  const file = 'ui/src/a b;$(id).test.tsx';
  const [job] = commands(selectTests([file], [file]));
  assert.equal(job.at(-1), file.slice(3));
});
