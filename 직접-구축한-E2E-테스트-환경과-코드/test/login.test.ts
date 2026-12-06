import { test, expect } from '@playwright/test';

// 로그인 API는 계정당 10분에 10번 제한이 있어서, 실제 로그인은 admission-flow.test.ts에서 한 번만 한다.

test('홈에서 로그인 버튼을 누르면 로그인 화면으로 간다', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: '로그인', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByPlaceholder('전화번호를 입력해주세요.')).toBeVisible();
});

test('빈 값으로 로그인하면 오류 안내가 나온다', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: '로그인', exact: true }).click();
    await expect(page.getByText('전화번호나 비밀번호를 다시 확인해주세요.', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
});

test('Tab 키로 전화번호에서 비밀번호 칸으로 이동한다', async ({ page }) => {
    await page.goto('/login');
    const phone = page.getByPlaceholder('전화번호를 입력해주세요.');
    await phone.focus();
    await page.keyboard.press('Tab');
    await expect(page.getByPlaceholder('비밀번호를 입력해주세요.')).toBeFocused();
});

test('로그인 API: 빈 값은 400', async ({ request }) => {
    const response = await request.post('/api/auth', { data: { phoneNumber: '', password: '' } });
    expect(response.status()).toBe(400);
});

test('비로그인 상태로 원서 상태 API를 부르면 401', async ({ request }) => {
    const response = await request.get('/api/forms/status');
    expect(response.status()).toBe(401);
    expect((await response.json()).code).toBe('EMPTY_TOKEN');
});

test('관리자 API: 비로그인은 막힌다', async ({ request }) => {
    const response = await request.get('/api/admin/forms');
    expect(response.status()).toBe(401);
});
