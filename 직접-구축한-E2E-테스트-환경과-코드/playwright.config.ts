import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

const localEnv = new URL('./.env.admissions.local', import.meta.url);
if (existsSync(localEnv)) process.loadEnvFile(localEnv);

export default defineConfig({
    testDir: './test',
    globalSetup: './test/global-setup.ts',
    // 같은 DB와 같은 계정을 쓰고, 로그인은 계정당 10분에 10번 제한이 있어서 하나씩 돌린다.
    workers: 1,
    fullyParallel: false,
    retries: 0,
    reporter: [['list'], ['html', { open: 'never' }]],
    use: {
        ...devices['Desktop Chrome'],
        baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
        trace: 'on',
        screenshot: 'on',
        video: 'retain-on-failure',
    },
    projects: [
        { name: '기본 화면', testMatch: /(login|schedule|edge-cases)\.test\.ts/ },
        { name: '입학 전형', testMatch: /admission-flow\.test\.ts/, dependencies: ['기본 화면'] },
        { name: '관리자 화면', testMatch: /admin-pages\.test\.ts/, dependencies: ['입학 전형'] },
    ],
});
