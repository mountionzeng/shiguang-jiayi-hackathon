// Run with B's installed Vitest; keep its worktree read-only.
import { resolve } from 'node:path';

const web = resolve(import.meta.dirname, '../../../B-web');
export default {
  resolve: { alias: { '@': resolve(web, 'client/src'), '@shared': resolve(web, 'shared') } },
  test: {
    include: ['tests/helpers/send-page-cross-repo.spec.mts'],
    globalSetup: [resolve(web, 'vitest.globalSetup.ts')],
    setupFiles: [resolve(web, 'vitest.setup.ts')],
    maxWorkers: 1, minWorkers: 1,
  },
};
