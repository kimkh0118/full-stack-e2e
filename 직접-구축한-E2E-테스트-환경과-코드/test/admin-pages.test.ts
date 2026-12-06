import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { adminURL, applicant, kst, loginAsAdmin, readSchedule, snap, userURL, watchErrors } from './support.js';

// 관리자 화면 중 입학 전형 흐름과 직접 관계없는 화면들.
// 관리자는 한 번만 로그인하고, 지원자 쪽은 로그인 없이 공개 화면에서 확인한다.
test.describe.configure({ mode: 'serial' });

let adminContext: BrowserContext;
let visitorContext: BrowserContext;
let admin: Page;
let visitor: Page;
const errors: string[] = [];
const stamp = Date.now().toString().slice(-6);

test.beforeAll(async ({ browser }) => {
    test.setTimeout(13 * 60_000); // 로그인 제한에 걸리면 풀릴 때까지 기다린다.
    adminContext = await browser.newContext({ baseURL: adminURL });
    visitorContext = await browser.newContext({ baseURL: userURL });
    admin = await adminContext.newPage();
    visitor = await visitorContext.newPage();
    watchErrors(admin, '관리자', errors);
    watchErrors(visitor, '방문자', errors);
    await loginAsAdmin(admin);
});

test.afterAll(async ({}, testInfo) => {
    await testInfo.attach('콘솔 에러·실패 요청', { body: errors.join('\n') || '없음', contentType: 'text/plain' });
    await adminContext?.close();
    await visitorContext?.close();
});

test('원서 목록: 학교 이름 검색과 상태 필터', async ({}, testInfo) => {
    await admin.goto('/form');
    const rows = admin.locator('main').getByRole('button').filter({ hasText: '동아중학교' });
    await expect(rows).toHaveCount(1);

    const search = admin.getByPlaceholder('학교 이름 검색');
    await search.fill('없는학교');
    await expect(rows).toHaveCount(0);
    await search.fill('동아');
    await expect(rows).toHaveCount(1);
    await search.fill('');

    // 상태 드롭다운에서 '반려'를 고르면 테스트 원서가 빠지고, 초기화하면 다시 보인다.
    await admin.getByText('상태', { exact: true }).click();
    await admin.getByText('반려', { exact: true }).click();
    await expect(rows).toHaveCount(0);
    await snap(admin, testInfo, '상태 필터 반려');
    // 고르면 드롭다운 제목이 '반려'로 바뀐다. 다시 열어서 '정렬 초기화'를 누른다.
    // (드롭다운마다 '정렬 초기화'가 숨어 있어서 보이는 것만 고른다)
    await admin.getByText('반려', { exact: true }).first().click();
    await admin.getByText('정렬 초기화', { exact: true }).filter({ visible: true }).click();
    await expect(rows).toHaveCount(1);
});

test('원서 상세: 탭을 눌러 지원자 원서 내용을 본다', async ({}, testInfo) => {
    await admin.goto('/form');
    await admin.locator('main').getByRole('button').filter({ hasText: '동아중학교' }).click();
    await expect(admin).toHaveURL(/\/form\/\d+$/);
    // 상세 화면은 관리자에게 이름을 가리지 않고 보여 준다.
    await expect(admin.getByText(applicant.name, { exact: true }).first()).toBeVisible();

    for (const [tab, text] of [
        ['보호자 정보', '보호자'], ['출신학교 및 학력', '동아중학교'], ['전형', '일반'],
        ['성적', '국어'], ['자기소개서', '자기소개서'], ['지원자 정보', '생년월일'],
    ]) {
        await admin.getByRole('button', { name: tab, exact: true }).click();
        await expect(admin.locator('main').getByText(text).first(), `${tab} 탭`).toBeVisible();
    }
    await snap(admin, testInfo, '원서 상세');
    await admin.getByRole('link', { name: '돌아가기' }).click();
    await expect(admin).toHaveURL(/\/form$/);
});

test('공지사항: 작성하면 지원자 화면에 보이고, 삭제하면 사라진다', async ({}, testInfo) => {
    const title = `E2E 공지 ${stamp}`;
    await admin.goto('/notice');
    await admin.getByRole('button', { name: '공지사항 작성' }).click();
    await admin.getByPlaceholder('제목을 입력해주세요').fill(title);
    await admin.getByPlaceholder('내용을 작성해주세요.').fill('자동화 테스트로 작성한 공지입니다.');
    await admin.getByRole('button', { name: '게시', exact: true }).click();
    await expect(admin.getByText('공지사항이 게시되었습니다.')).toBeVisible();
    await expect(admin).toHaveURL(/\/notice\/\d+$/);

    await visitor.goto('/notice');
    await visitor.getByText(title).click();
    await expect(visitor).toHaveURL(/\/notice\/\d+$/);
    await expect(visitor.getByText('자동화 테스트로 작성한 공지입니다.')).toBeVisible();
    await snap(visitor, testInfo, '지원자 공지 상세');

    // 삭제 버튼은 확인 창 없이 바로 지운다. (보고서 A-7)
    await admin.getByRole('button', { name: '삭제', exact: true }).click();
    await expect(admin.getByText('공지사항이 삭제되었습니다.')).toBeVisible();
    await visitor.goto('/notice');
    await expect(visitor.getByText(title)).toHaveCount(0);
});

test('자주 묻는 질문: 작성·수정하면 지원자 화면에 보이고, 삭제하면 사라진다', async ({}, testInfo) => {
    const title = `E2E 질문 ${stamp}`;
    await admin.goto('/faq');
    await admin.getByRole('button', { name: '자주 묻는 질문 작성' }).click();
    await admin.getByPlaceholder('제목을 입력해주세요').fill(title);
    await admin.getByPlaceholder('내용을 작성해주세요.').fill('자동화 테스트로 작성한 답변입니다.');
    await admin.getByRole('button', { name: '게시', exact: true }).click();
    await expect(admin).toHaveURL(/\/faq\/\d+$/);

    await admin.getByRole('button', { name: '수정', exact: true }).click();
    await admin.getByPlaceholder('제목을 입력해주세요').fill(title + ' 수정');
    await admin.getByRole('button', { name: '수정 완료', exact: true }).click();
    await expect(admin).toHaveURL(/\/faq\/\d+$/);
    await expect(admin.getByText(title + ' 수정')).toBeVisible();

    // 기본 카테고리는 '학교생활'이다.
    await visitor.goto('/faq');
    await visitor.getByRole('button', { name: '학교 생활', exact: true }).click();
    await visitor.getByText(title + ' 수정').click();
    await expect(visitor.getByText('자동화 테스트로 작성한 답변입니다.')).toBeVisible();
    await snap(visitor, testInfo, '지원자 자주 묻는 질문');

    await admin.getByRole('button', { name: '삭제', exact: true }).click();
    await expect(admin).toHaveURL(/\/faq$/);
    await visitor.goto('/faq');
    await visitor.getByRole('button', { name: '학교 생활', exact: true }).click();
    await expect(visitor.getByText(title + ' 수정')).toHaveCount(0);
});

test('입학 설명회: 만들면 관리자 목록과 지원자 신청 화면에 보인다', async ({}, testInfo) => {
    const place = `E2E 테스트 강당 ${stamp}`;
    const day = (days: number) => kst(days * 24 * 60).slice(0, 10).replaceAll('-', '');
    await admin.goto('/fair');
    await admin.getByRole('button', { name: '입학 설명회 생성' }).click();
    await admin.getByRole('radio', { name: '학생/학부모' }).check();
    await admin.getByPlaceholder('장소를 입력해주세요.').fill(place);
    await admin.getByPlaceholder('날짜를 입력해주세요.').fill(day(20));
    await admin.getByPlaceholder('시간을 입력해주세요.').fill('1400');
    await admin.getByPlaceholder('시작일').fill(day(0));
    await admin.getByPlaceholder('종료일').fill(day(10));
    await admin.getByRole('button', { name: '새로운 입학전형 설명회 생성하기' }).click();
    // 만들어도 목록으로 넘어가지 않고 토스트만 뜬다. 목록은 직접 연다.
    await expect(admin.getByText('입학 설명회 일정이 만들어졌습니다.')).toBeVisible();
    await admin.goto('/fair');
    await expect(admin.getByText(place)).toBeVisible();
    await snap(admin, testInfo, '관리자 설명회 목록');

    await visitor.goto('/fair');
    await expect(visitor.getByText(place)).toBeVisible();
});

test('분석: 탭마다 통계가 나온다', async ({}, testInfo) => {
    await admin.goto('/analysis');
    await expect(admin.getByText('전체 지원자 수')).toBeVisible();
    for (const [tab, text] of [
        ['성적 분포', '최고점'], ['지원 전형 비율', '지원 비율'],
        ['지원자 성비', '남학생'], ['출신 학교 현황', '학교'],
    ]) {
        await admin.getByRole('button', { name: tab }).click();
        await expect(admin.locator('main').getByText(text).first(), `${tab} 탭`).toBeVisible();
    }
    await snap(admin, testInfo, '분석 출신 학교');
});

test('일정 관리: 화면에 지금 일정이 그대로 나온다', async ({}, testInfo) => {
    const schedule = await readSchedule(admin.request);
    const [date, time] = String(schedule.applicationFormStart).split('T');
    await admin.goto('/schedule');
    const start = admin.getByText('원서 접수 시작').locator('xpath=..');
    await expect(admin.getByPlaceholder('yyyy/mm/dd').first()).toHaveValue(date.replaceAll('-', '/'));
    await expect(admin.getByPlaceholder('HH:mm').first()).toHaveValue(time.slice(0, 5));
    await expect(start).toBeVisible();
    await snap(admin, testInfo, '일정 관리');
});

test('관리자 로그아웃', async () => {
    await admin.getByText('로그아웃', { exact: true }).click();
    await expect(admin.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
    await admin.goto('/form');
    expect((await admin.request.get('/api/admin/forms')).status()).toBe(401);
});
