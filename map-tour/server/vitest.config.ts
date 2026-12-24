import { defineConfig } from 'vitest/config';

// Hai project Vitest để `npm test` (`vitest run`) chạy cả unit lẫn integration:
//   - unit: các hàm THUẦN (`src/**/*.test.ts`, trừ `*.int.test.ts`), không khởi động Postgres.
//   - integration: các bài kiểm thử HTTP + DB thật (`src/**/*.int.test.ts`), khởi động một
//     instance embedded-postgres tạm trong `integrationGlobalSetup.ts`, bơm biến môi trường
//     vào worker qua `integrationSetup.ts` trước khi `src/env.ts` được import, rồi dừng và
//     xoá thư mục tạm khi xong.
//
// Vite tự giải import './geo.js' -> './geo.ts' (quy ước NodeNext của nguồn),
// đã kiểm bằng thực nghiệm nên không cần resolve.alias.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.int.test.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          environment: 'node',
          include: ['src/**/*.int.test.ts'],
          globalSetup: ['./src/test/integrationGlobalSetup.ts'],
          setupFiles: ['./src/test/integrationSetup.ts'],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
