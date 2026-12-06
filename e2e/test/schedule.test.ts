import { test, expect, devices } from '@playwright/test';

test('홈에 입학 일정이 나온다', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText(/\d{4}학년도 신입생 입학 일정/)).toBeVisible();
});

test.describe('모바일 (Pixel 7)', () => {
    const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
    test.use(pixel);

    test('홈에 로그인 버튼과 결과 확인 전용 안내가 나온다', async ({ page }) => {
        await page.goto('/');
        await expect(page.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
        await expect(page.getByText(/이 사이트는 결과 확인만 가능합니다/)).toBeVisible();
    });
});
