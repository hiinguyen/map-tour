import type { TestProject } from 'vitest/node';
import { applyPgTestEnv, startPgHarness, type PgTestEnv } from './pgHarness.js';

declare module 'vitest' {
  export interface ProvidedContext {
    pgTestEnv: PgTestEnv;
  }
}

export async function setup(project: TestProject): Promise<() => Promise<void>> {
  const harness = await startPgHarness();
  applyPgTestEnv(harness.env);
  project.provide('pgTestEnv', harness.env);

  return async () => {
    await harness.stop();
  };
}
