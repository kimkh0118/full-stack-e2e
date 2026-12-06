import { test, expect, devices } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// 로그인 없이 확인하는 예외 상황.
// 서버 오류·느린 응답·빈 목록은 page.route로 응답을 바꿔서 만든다. 진짜 로그인 API를 부르지 않으니
// 로그인 횟수 제한에도 안 걸린다.
//
// test.fail()이 붙은 테스트는 "이렇게 동작해야 맞는데 지금은 안 된다"는 걸 적어 둔 것이다.
// 지금은 실패해야 통과로 잡히고, 나중에 서비스가 고쳐지면 Playwright가 알려 준다.

const fillLogin = async (page: import('@playwright/test').Page) => {
    await page.goto('/login');
    await page.getByPlaceholder('전화번호를 입력해주세요.').fill('01000000000');
    await page.getByPlaceholder('비밀번호를 입력해주세요.').fill('wrong-password');
};
const wrongPassword = { status: 401, json: { status: 401, code: 'PASSWORD_MISMATCH', message: '비밀번호가 일치하지 않습니다.' } };

test.describe('로그인 실패 처리', () => {
    test('비밀번호가 틀리면 오류 문구가 나오고 로그인 화면에 남는다', async ({ page }) => {
        await page.route('**/api/auth', (route) => route.fulfill(wrongPassword));
        await fillLogin(page);
        await page.getByRole('button', { name: '로그인', exact: true }).click();
        await expect(page.getByText('전화번호나 비밀번호를 다시 확인해주세요.')).toBeVisible();
        await expect(page).toHaveURL(/\/login$/);
    });

    test('Enter 키로도 로그인 요청이 나간다', async ({ page }) => {
        await page.route('**/api/auth', (route) => route.fulfill(wrongPassword));
        await fillLogin(page);
        const [request] = await Promise.all([
            page.waitForRequest('**/api/auth'),
            page.getByPlaceholder('비밀번호를 입력해주세요.').press('Enter'),
        ]);
        expect(request.postDataJSON()).toMatchObject({ phoneNumber: '01000000000' });
    });

    test('서버 오류(500)는 비밀번호 오류와 다르게 안내해야 한다', async ({ page }) => {
        test.fail(true, '보고서 A-5: 500이어도 "전화번호나 비밀번호를 다시 확인해주세요."가 나온다');
        await page.route('**/api/auth', (route) => route.fulfill({ status: 500, json: { code: 'INTERNAL_SERVER_ERROR' } }));
        await fillLogin(page);
        await page.getByRole('button', { name: '로그인', exact: true }).click();
        await expect(page.getByText('서버', { exact: false })).toBeVisible({ timeout: 3_000 });
    });

    test('응답이 느릴 때 로그인 버튼을 두 번 눌러도 요청은 한 번만 나가야 한다', async ({ page }) => {
        test.fail(true, '보고서 A-4: 버튼이 잠기지 않아 요청이 두 번 나가고 오류 문구도 두 번 붙는다');
        let count = 0;
        await page.route('**/api/auth', async (route) => {
            count++;
            await new Promise((resolve) => setTimeout(resolve, 2_000));
            await route.fulfill(wrongPassword);
        });
        await fillLogin(page);
        const button = page.getByRole('button', { name: '로그인', exact: true });
        await button.click();
        await button.click();
        await expect(page.getByText('전화번호나 비밀번호를 다시 확인해주세요.').first()).toBeVisible();
        expect(count, '로그인 요청 수').toBe(1);
    });
});

test.describe('목록 화면의 빈 상태와 실패 상태', () => {
    test('공지사항이 없으면 없다고 안내해야 한다', async ({ page }) => {
        test.fail(true, '보고서 A-6: 빈 목록이면 제목만 있고 아무 안내가 없다');
        await page.route('**/api/notices**', (route) => route.fulfill({ status: 200, json: { dataList: [] } }));
        await page.goto('/notice');
        await expect(page.getByText(/없습니다/)).toBeVisible({ timeout: 3_000 });
    });

    test('공지사항을 못 불러오면 실패했다고 안내해야 한다', async ({ page }) => {
        test.fail(true, '보고서 A-6: 500이어도 빈 목록과 똑같이 보인다');
        await page.route('**/api/notices**', (route) => route.fulfill({ status: 500, json: {} }));
        await page.goto('/notice');
        await expect(page.getByText(/불러오|오류|실패/)).toBeVisible({ timeout: 3_000 });
    });

    test('입학 설명회가 없으면 없다고 안내한다', async ({ page }) => {
        await page.route('**/api/fairs**', (route) => route.fulfill({ status: 200, json: { dataList: [] } }));
        await page.goto('/fair');
        await expect(page.getByText('현재 등록된 입학 설명회는 없습니다.').first()).toBeVisible();
    });

    test('공지 목록이 늦게 와도 화면이 깨지지 않고, 도착하면 보인다', async ({ page }) => {
        await page.route('**/api/notices**', async (route) => {
            await new Promise((resolve) => setTimeout(resolve, 2_500));
            await route.fulfill({ status: 200, json: { dataList: [{ id: 999999, title: '느린 응답 공지', updatedAt: '2026-12-01T10:00:00' }] } });
        });
        await page.goto('/notice');
        await expect(page.getByText('공지사항', { exact: true }).first()).toBeVisible();
        await expect(page.getByText('느린 응답 공지')).toBeVisible({ timeout: 6_000 });
    });
});

test.describe('직접 URL 접근, 새로고침, 뒤로 가기', () => {
    for (const path of ['/form', '/management', '/result/first', '/result/final', '/enrollment']) {
        test(`로그인 없이 ${path}에 들어가면 로그인 안내가 뜨고 로그인 화면으로 갈 수 있다`, async ({ page }) => {
            await page.goto(path);
            await expect(page.getByText('이 페이지는 로그인이 필요한 페이지입니다.')).toBeVisible();
            await page.getByRole('button', { name: '로그인 하러 가기' }).click();
            await expect(page).toHaveURL(/\/login$/);
        });
    }

    test('없는 주소는 404 화면을 보여 주고, 이전 페이지로 돌아갈 수 있다', async ({ page }) => {
        await page.goto('/notice');
        await page.goto('/no-such-page');
        await expect(page.getByText('페이지를 찾을 수 없습니다')).toBeVisible();
        await page.getByRole('button', { name: '이전 페이지로 돌아가기' }).click();
        await expect(page).toHaveURL(/\/notice$/);
    });

    test('메뉴로 이동한 뒤 뒤로 가기·앞으로 가기·새로고침이 맞게 동작한다', async ({ page }) => {
        await page.goto('/');
        await page.getByRole('button', { name: '자주묻는질문' }).first().click();
        await expect(page).toHaveURL(/\/faq$/);
        await page.goBack();
        await expect(page).toHaveURL(/\/$/);
        await page.goForward();
        await expect(page).toHaveURL(/\/faq$/);
        await page.reload();
        await expect(page.getByText('자주 묻는 질문', { exact: true }).first()).toBeVisible();
    });
});

test.describe('접근성', () => {
    for (const path of ['/', '/login', '/notice', '/faq', '/fair']) {
        test(`${path}: 심각(critical) 접근성 위반이 없다`, async ({ page }, testInfo) => {
            await page.goto(path);
            await page.waitForLoadState('networkidle');
            const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
            const summary = result.violations.map((v) => `${v.impact} ${v.id} (${v.nodes.length}곳): ${v.help}`);
            await testInfo.attach('axe 결과', { body: summary.join('\n') || '위반 없음', contentType: 'text/plain' });
            // 색 대비(serious)는 거의 모든 화면에 있어서 보고서에 따로 적었다. (A-8)
            expect(result.violations.filter((v) => v.impact === 'critical').map((v) => v.id)).toEqual([]);
        });
    }

    test('로그인 화면 입력칸에 이름표가 있다', async ({ page }) => {
        await page.goto('/login');
        await expect(page.getByRole('textbox', { name: '전화번호를 입력해주세요.' })).toBeVisible();
        await expect(page.getByRole('textbox', { name: '비밀번호를 입력해주세요.' })).toBeVisible();
    });
});

test.describe('모바일 (Pixel 7)', () => {
    const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
    test.use(pixel);

    for (const path of ['/login', '/notice', '/faq', '/form']) {
        test(`${path}: 결과 확인용 로그인 화면만 나오고 가로 스크롤이 없다`, async ({ page }) => {
            await page.goto(path);
            await expect(page.getByText(/이 사이트는 결과 확인만 가능합니다/)).toBeVisible();
            await expect(page.getByRole('textbox', { name: '전화번호를 입력해주세요.' })).toBeVisible();
            const [scrollWidth, width] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
            expect(scrollWidth, '가로 스크롤').toBeLessThanOrEqual(width);
        });
    }
});
