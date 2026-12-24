/**
 * `npm run verify`: the full quality gate, run in parallel where the steps are independent.
 *
 * Stage 1 runs at the same time: the three type checks (whole repo, client-only and
 * server-only environments), oxlint, the Prettier check and both production builds.
 * Stage 2 runs the Vitest suites and the journey test once stage 1 has passed, so a type or lint error is reported
 * in seconds instead of after the tests. Every step is the same command the separate npm
 * scripts run; nothing is skipped or weakened. Exit code is non-zero if any step fails.
 *
 * Output of each step is buffered and printed when it finishes (failed steps in full), with
 * its duration, so parallel output never interleaves.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface Step {
  name: string;
  command: string;
}

interface StepResult {
  name: string;
  ok: boolean;
  seconds: number;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const STAGE_1: Step[] = [
  { name: 'typecheck (repo)', command: 'npx tsc --noEmit' },
  { name: 'typecheck (client)', command: 'npx tsc -p tsconfig.client.json --noEmit' },
  { name: 'typecheck (server)', command: 'npx tsc -p tsconfig.server.json --noEmit' },
  { name: 'lint:code', command: 'npm run -s lint:code' },
  { name: 'format:check', command: 'npm run -s format:check' },
  { name: 'build:client', command: 'npm run -s build:client' },
  { name: 'build:server', command: 'npm run -s build:server' }
];

const STAGE_2: Step[] = [
  { name: 'vitest', command: 'npx vitest run --testTimeout=30000' },
  // UP-7: the journey through the app just built by stage 1.
  { name: 'e2e', command: 'npx vitest run --config vitest.e2e.config.ts' }
];

function runStep(step: Step): Promise<StepResult> {
  const started = Date.now();
  return new Promise(resolve => {
    const child = spawn(step.command, { cwd: root, shell: true, env: { ...process.env, FORCE_COLOR: '0' } });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => chunks.push(d));
    child.stderr.on('data', (d: Buffer) => chunks.push(d));
    child.on('close', code => {
      const seconds = (Date.now() - started) / 1000;
      const ok = code === 0;
      const output = Buffer.concat(chunks).toString('utf8').trimEnd();
      const status = ok ? 'ok  ' : 'FAIL';
      console.log(`[verify] ${status} ${step.name} (${seconds.toFixed(1)} s)`);
      // Vitest's summary is worth seeing on success too; other steps only print on failure.
      if (!ok || step.name === 'vitest') {
        const shown = ok ? output.split(/\r?\n/).slice(-8).join('\n') : output;
        if (shown) console.log(shown.replace(/^/gm, `  ${step.name} | `));
      }
      resolve({ name: step.name, ok, seconds });
    });
  });
}

async function main(): Promise<void> {
  const started = Date.now();
  const stage1 = await Promise.all(STAGE_1.map(runStep));
  const results = [...stage1];
  if (stage1.every(r => r.ok)) {
    results.push(...(await Promise.all(STAGE_2.map(runStep))));
  } else {
    console.log('[verify] Skipping tests: fix the failures above first.');
  }
  const total = (Date.now() - started) / 1000;
  const failed = results.filter(r => !r.ok);
  console.log(
    failed.length === 0
      ? `[verify] All ${results.length} steps passed in ${total.toFixed(1)} s.`
      : `[verify] ${failed.length} step(s) failed (${failed.map(r => r.name).join(', ')}) after ${total.toFixed(1)} s.`
  );
  process.exitCode = failed.length === 0 ? 0 : 1;
}

void main();
