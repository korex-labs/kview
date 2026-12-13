import { execFileSync, spawnSync } from 'node:child_process';
import { posix as path } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = 'ui/src/';
const selectorTest = 'scripts/affected-tests.test.mjs';
const consumers = ['internal/kube', 'internal/dataplane', 'internal/server'];

export function paths(output) {
  if (!output) return [];
  if (!output.endsWith('\0')) throw new Error('Incomplete Git path list');
  return output.slice(0, -1).split('\0');
}

// Match named scenarios (Foo.*.test.tsx), then the nearest feature directory.
// Shared contracts have explicit integration targets, not a wildcard suite.
function scenarios(file, mounted) {
  if (file.endsWith('.test.tsx') && mounted.includes(file)) return [file];
  const stem = file.replace(/(?:\.test)?\.tsx?$/, '');
  const named = mounted.filter(test => test.startsWith(`${stem}.`));
  if (named.length) return named;
  for (let dir = path.dirname(file); dir.startsWith(source); dir = path.dirname(dir)) {
    if (['ui/src/components', 'ui/src/components/resources'].includes(dir)) break;
    const local = mounted.filter(test => test.startsWith(`${dir}/`));
    if (local.length) return local;
  }
  return mounted.filter(test => test.startsWith('ui/src/App.'));
}

export function selectTests(changed, files) {
  const tree = new Set(files);
  const mounted = files.filter(f => f.startsWith(source) && f.endsWith('.test.tsx'));
  const packages = new Set(files.filter(f => f.endsWith('.go')).map(f => path.dirname(f)));
  const go = new Set(), ui = new Set(), node = new Set(), reasons = new Set();
  const addPackage = dir => {
    if (!packages.has(dir) || dir.includes('...') || dir.startsWith('internal/vendor/')) {
      reasons.add(`Missing or unsupported Go package: ${dir}`);
    } else go.add(dir === '.' ? '.' : `./${dir}`);
  };
  const addUI = file => {
    const matches = scenarios(file, mounted);
    if (!matches.length) reasons.add(`No mounted scenario: ${file}`);
    for (const test of matches) ui.add(test.slice(3));
  };

  if (!changed.length) reasons.add('Empty diff');
  for (const file of changed) {
    if (file.startsWith('docs/user/')) {
      addUI('ui/src/components/help/HelpView.tsx');
    } else if (file.endsWith('.go')) {
      addPackage(path.dirname(file));
      if (file.startsWith('internal/kube/dto/') && !file.endsWith('_test.go')) {
        consumers.forEach(addPackage);
        addUI('ui/src/App.tsx');
      }
    } else if (file.startsWith(source)) {
      if (file.endsWith('.test.ts') && tree.has(file)) ui.add(file.slice(3));
      else addUI(file);
      if (file === 'ui/src/types/api.ts' || file === 'ui/src/api.ts') {
        addPackage('internal/kube/dto');
        addPackage('internal/server');
      }
    } else if (file === selectorTest || file === 'scripts/affected-tests.mjs') {
      if (tree.has(selectorTest)) node.add(selectorTest);
      else reasons.add(`Missing ${selectorTest}`);
    } else if (!file.endsWith('.md') && !file.startsWith('docs/')) {
      reasons.add(`Unmapped change: ${file}`);
    }
  }
  if (go.size && !files.some(file => file.endsWith('_test.go') &&
      go.has(path.dirname(file) === '.' ? '.' : `./${path.dirname(file)}`))) {
    reasons.add('Selected Go packages contain no test files');
  }
  const sorted = set => [...set].sort();
  const kind = reasons.size ? 'fallback' : go.size || ui.size || node.size ? 'targeted' : 'docs-only';
  return { kind, go: sorted(go), ui: sorted(ui), node: sorted(node), reasons: sorted(reasons) };
}

// Only after make check and test-selector. Never silently take the first N.
export function ciPlan(plan, baseline) {
  if (plan.kind !== 'targeted') return plan;
  const go = plan.go.filter(pkg => !baseline.includes(pkg));
  const ui = plan.ui.filter(file => file.endsWith('.test.tsx'));
  const reasons = [];
  if (go.length > 3 || ui.length > 10) reasons.push(`Over budget: ${go.length}/3 Go packages, ${ui.length}/10 mounted files`);
  const kind = reasons.length ? 'fallback' : go.length || ui.length ? 'targeted' : 'baseline';
  return { kind, go, ui, node: [], reasons };
}

export function commands(plan, base, head) {
  if (plan.kind === 'fallback') return [];
  if (plan.kind === 'docs-only') return [['git', 'diff', '--check', base, head, '--']];
  const result = [];
  if (plan.node.length) result.push(['node', '--test', ...plan.node]);
  if (plan.go.length) result.push(['go', 'test', '-p', '2', '-parallel', '2', ...plan.go]);
  if (plan.ui.length) result.push(['node', 'node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1', ...plan.ui]);
  return result;
}

function git(...args) {
  const data = execFileSync('git', args, { maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
}

export function resolve(ref, label, query = git) {
  try {
    return query('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
  } catch {
    throw new Error(`Unknown ${label}: ${JSON.stringify(ref)}. Fetch the commit and retry.`);
  }
}

export function main(args) {
  if (args.length < 2 || args.length > 3 || (args.length === 3 && !['--run', '--ci'].includes(args[2])) ||
      args.slice(0, 2).some(ref => !ref || ref.startsWith('-'))) {
    console.error('Usage: node scripts/affected-tests.mjs BASE HEAD [--run|--ci]');
    return 2;
  }
  const run = args.length === 3;
  const ci = args[2] === '--ci';
  try {
    const head = resolve(args[1], 'head');
    let base;
    try {
      base = resolve(args[0], 'base');
    } catch (error) {
      if (!ci) throw error;
      console.warn('::warning::Unknown base. Baseline only; review changes manually.');
      return 0;
    }
    const changed = paths(git('diff', '--no-renames', '--name-only', '-z', base, head, '--'));
    const selected = selectTests(changed, paths(git('ls-tree', '-r', '-z', '--name-only', head)));
    const plan = ci ? ciPlan(selected, (process.env.GO_CHECK_PACKAGES ?? '').split(/\s+/)) : selected;
    const jobs = commands(plan, base, head).map(argv => ({
      cwd: argv[1] === 'node_modules/vitest/vitest.mjs' ? 'ui' : '.', argv,
    }));
    console.log(JSON.stringify({ mode: ci ? 'ci' : run ? 'run' : 'dry-run', base, head, changed, ...plan, commands: jobs }, null, 2));
    if (ci && plan.kind === 'baseline') return 0;
    if (ci && plan.kind === 'fallback') {
      console.warn('::warning::Affected checks skipped: incomplete or over budget. Review the targets and reasons above manually.');
      return 0;
    }
    if (!jobs.length) throw new Error('No safe complete selection');
    if (!run) return 0;
    if (resolve('HEAD', 'checkout') !== head) throw new Error('Check out the requested head before running');
    for (const { cwd, argv: [program, ...argv] } of jobs) {
      const result = spawnSync(program, argv, { cwd, stdio: 'inherit', shell: false });
      if (result.error) throw result.error;
      if (result.status !== 0) return result.status ?? 1;
    }
    return 0;
  } catch (error) {
    console.error(`Fallback: ${error.message}. Run make check separately and review additional targets manually.`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
