import { expect, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';

export const userURL = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
export const adminURL = process.env.E2E_ADMIN_URL ?? 'http://localhost:3001';

function env(name: string) {
    const value = process.env[name];
    if (!value) throw new Error(`${name} 환경 변수를 설정해 주세요. (.env.admissions.local 참고)`);
    return value;
}

export const applicant = {
    get phone() { return env('E2E_PHONE'); },
    get password() { return env('E2E_PASSWORD'); },
    get name() { return env('E2E_NAME'); },
};

export const admin = {
    get phone() { return env('E2E_ADMIN_PHONE'); },
    get password() { return env('E2E_ADMIN_PASSWORD'); },
};

/** 지원자·관리자 웹 공통 로그인 폼 */
async function submitLogin(page: Page, phone: string, password: string, who: string) {
    await page.getByPlaceholder('전화번호를 입력해주세요.').fill(phone);
    await page.getByPlaceholder('비밀번호를 입력해주세요.').fill(password);
    // 백엔드는 계정당 10분에 로그인 10번까지만 받는다. (첫 시도부터 10분 고정, 실패도 셈)
    // 막혔으면 풀릴 때까지 30초마다 다시 시도한다.
    const deadline = Date.now() + 11 * 60_000;
    for (;;) {
        const [response] = await Promise.all([
            page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/auth'),
            page.getByRole('button', { name: '로그인', exact: true }).click(),
        ]);
        if (response.status() !== 429 || Date.now() > deadline) {
            expect(response.status(), `${who} 로그인 API`).toBe(200);
            return;
        }
        console.log(`${who} 로그인 횟수 제한(429). 30초 뒤 다시 시도합니다.`);
        await page.waitForTimeout(30_000);
    }
}

export async function loginAsApplicant(page: Page) {
    await page.goto(userURL + '/login');
    await submitLogin(page, applicant.phone, applicant.password, '지원자');
    await expect(page).toHaveURL(userURL + '/');
    await expect(page.getByText(`${applicant.name} 님`, { exact: true })).toBeVisible();
}

export async function loginAsAdmin(page: Page) {
    await page.goto(adminURL);
    await submitLogin(page, admin.phone, admin.password, '관리자');
    await expect(page.getByText('로그아웃', { exact: true })).toBeVisible();
}

/** 원서 상태. 원서가 없으면 'FORM_NOT_FOUND' */
export async function formStatus(request: APIRequestContext) {
    const response = await request.get(userURL + '/api/forms/status');
    const body = await response.json();
    if (response.status() === 404) return { status: body.code as string, id: 0 };
    expect(response.status(), '원서 상태 조회').toBe(200);
    return body.data as { status: string; id: number };
}

/** 지금부터 minutes분 뒤의 한국 시간 (백엔드 일정 형식) */
export function kst(minutes: number) {
    return new Date(Date.now() + (540 + minutes) * 60_000).toISOString().slice(0, 19);
}

export type Schedule = Record<string, string | number | null>;

export async function readSchedule(request: APIRequestContext): Promise<Schedule> {
    const response = await request.get(adminURL + '/api/admin/schedules/current');
    expect(response.status(), '일정 조회').toBe(200);
    const { id, active, updatedAt, ...schedule } = (await response.json()).data;
    return schedule;
}

export async function updateSchedule(request: APIRequestContext, changes: Schedule) {
    const current = await readSchedule(request);
    const response = await request.put(adminURL + '/api/admin/schedules/current', {
        data: { ...current, ...changes, version: current.version },
    });
    expect(response.status(), '일정 변경: ' + (await response.text())).toBe(204);
}

/** 일정 시각이 지날 때까지 기다린다 */
export async function waitUntil(time: string | number | null) {
    const at = Date.parse(`${time}+09:00`);
    await expect.poll(() => Date.now(), { timeout: 90_000, intervals: [1_000] }).toBeGreaterThan(at);
}

/** 보고서용 스크린샷을 HTML 리포트에 붙인다 */
export async function snap(page: Page, testInfo: TestInfo, name: string) {
    await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
}

/** 콘솔 에러와 실패한 요청(4xx/5xx)을 모은다 */
export function watchErrors(page: Page, who: string, log: string[]) {
    page.on('console', (m) => { if (m.type() === 'error') log.push(`[${who}] console: ${m.text()}`); });
    page.on('pageerror', (e) => log.push(`[${who}] pageerror: ${e.message}`));
    page.on('response', (r) => {
        if (r.status() >= 400) log.push(`[${who}] ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
    });
}
