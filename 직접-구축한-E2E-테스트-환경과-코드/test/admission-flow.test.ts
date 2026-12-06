import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import {
    adminURL, applicant, userURL, formStatus, kst, loginAsAdmin, loginAsApplicant,
    readSchedule, snap, updateSchedule, waitUntil, watchErrors,
} from './support.js';

// 입학 전형 전체를 순서대로 진행한다.
// 관리자와 지원자는 처음에 한 번씩만 로그인하고, 두 브라우저를 번갈아 쓴다.
// 앞 단계가 실패하면 뒤 단계는 건너뛴다.
// 1차 선발이 실행된 일정은 백엔드가 수정을 막아서(409 FIRST_PASS_ALREADY_EXECUTED) 끝나고 되돌리지 않는다.
// 다음 실행 때 global-setup이 선발 기록을 지우고 1단계부터 일정을 다시 맞춘다.
test.describe.configure({ mode: 'serial' });

let adminContext: BrowserContext;
let userContext: BrowserContext;
let adminPage: Page;
let userPage: Page;
let formId = 0;
const errors: string[] = [];

test.beforeAll(async ({ browser }) => {
    test.setTimeout(13 * 60_000); // 로그인 제한에 걸리면 풀릴 때까지 기다린다.
    // 지원자 웹과 관리자 웹은 포트만 다르고 쿠키를 같이 쓰기 때문에 브라우저 컨텍스트를 나눈다.
    adminContext = await browser.newContext({ baseURL: adminURL });
    userContext = await browser.newContext({ baseURL: userURL });
    adminPage = await adminContext.newPage();
    userPage = await userContext.newPage();
    watchErrors(adminPage, '관리자', errors);
    watchErrors(userPage, '지원자', errors);

    await loginAsAdmin(adminPage);
    await loginAsApplicant(userPage);
    const cookies = (await userContext.cookies()).map((c) => c.name);
    expect(cookies, '로그인하면 토큰 쿠키가 생긴다').toEqual(expect.arrayContaining(['accessToken', 'refreshToken']));
});

test.afterAll(async ({}, testInfo) => {
    await testInfo.attach('콘솔 에러·실패 요청', { body: errors.join('\n') || '없음', contentType: 'text/plain' });
    await adminContext?.close();
    await userContext?.close();
});

/** 지금 접수 중인 일정. 뒤 일정은 순서만 맞게 넉넉히 잡아 둔다. */
const openSchedule = () => ({
    applicationFormStart: kst(-60), applicationFormEnd: kst(30), selectFirstPassAt: kst(35),
    announcementOfFirstPass: kst(40), meisterTalentEntranceTime: kst(45),
    meisterTalentExclusionEntranceTime: kst(46), codingTest: kst(50), ncs: kst(55),
    depthInterview: kst(60), physicalExamination: kst(65), announcementOfSecondPass: kst(70),
    entranceRegistrationPeriodStart: kst(75), entranceRegistrationPeriodEnd: kst(120),
    admissionAndPledgeStart: kst(75), admissionAndPledgeEnd: kst(110),
});

test('1. 관리자가 접수를 마감하면 지원자는 원서를 낼 수 없다', async () => {
    expect((await formStatus(userPage.request)).status).toBe('FORM_NOT_FOUND');

    // 지난 실행에서 남은 일정은 시각이 다 지나 있어서 순서 검사(400 INVALID_SCHEDULE_PERIOD)에 걸린다.
    // 일정 전체를 지금 기준으로 다시 잡고 접수 마감만 10분 전으로 둔다.
    await updateSchedule(adminPage.request, { ...openSchedule(), applicationFormEnd: kst(-10), maintenanceStart: null, maintenanceEnd: null });

    const rejected = await userPage.request.post('/api/forms/identification-picture', {
        data: { fileName: 'test.jpg', mediaType: 'image/jpeg', fileSize: 100 },
    });
    expect(rejected.status()).toBe(403);
    expect((await rejected.json()).code).toBe('OUT_OF_APPLICATION_FORM_PERIOD');

    // 권한: 지원자 세션으로 관리자 API를 부르면 막혀야 한다.
    const adminApi = await userPage.request.get('/api/admin/forms');
    expect(adminApi.status(), '지원자가 관리자 API 호출').toBe(403);
    expect((await adminApi.json()).code).toBe('AUTHORITY_MISMATCH');
});

test('2. 관리자가 점검 시간을 걸면 지원자는 점검 화면으로 간다', async ({}, testInfo) => {
    await updateSchedule(adminPage.request, { maintenanceStart: kst(-5), maintenanceEnd: kst(30) });

    await userPage.goto('/form');
    await expect(userPage).toHaveURL(/\/inspection$/);
    await expect(userPage.getByText('현재 마루가 점검 중입니다.', { exact: true })).toBeVisible();
    await snap(userPage, testInfo, '점검 화면');

    await updateSchedule(adminPage.request, { maintenanceStart: null, maintenanceEnd: null });
    await userPage.reload();
    await expect(userPage).toHaveURL(userURL + '/');
});

test('2-1. 접수 기간이 두 달에 걸치면 홈 일정 카드에 마감 월도 나와야 한다', async ({}, testInfo) => {
    test.fail(true, '보고서 A-3: 카드에 "2026년 11월 6일 ~ 6일 23:00"처럼 마감 월이 빠진다');
    await updateSchedule(adminPage.request, { applicationFormStart: kst(-40 * 24 * 60), applicationFormEnd: kst(30) });
    const schedule = await readSchedule(adminPage.request);
    const end = new Date(`${schedule.applicationFormEnd}+09:00`);
    const endMonth = new Date(end.getTime() + 9 * 3600_000).getUTCMonth() + 1;

    await userPage.goto('/');
    const card = userPage.getByText('인터넷 원서접수').locator('xpath=..');
    await snap(userPage, testInfo, '홈 일정 카드');
    await expect(card).toContainText(new RegExp(`~ ${endMonth}월`), { timeout: 3_000 });
});

test('3. 관리자가 접수 기간을 열면 지원자가 원서를 작성해 최종 제출한다', async ({}, testInfo) => {
    test.setTimeout(120_000);
    await updateSchedule(adminPage.request, openSchedule());

    const page = userPage;
    await page.goto('/');
    await page.getByText('원서 작성', { exact: true }).click();
    await expect(page).toHaveURL(/\/form$/);

    // 지원자 정보
    await page.getByPlaceholder('예) 홍길동', { exact: true }).fill(applicant.name);
    await page.getByPlaceholder('예) 20061103', { exact: true }).fill('20100301');
    await page.locator('input[name="gender"][value="MALE"]').check();
    await page.getByPlaceholder('- 없이 입력해주세요.', { exact: true }).fill(applicant.phone);
    const [upload] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/identification-picture/'), { timeout: 20_000 }),
        page.locator('input[type="file"][accept*=".jpg"]').setInputFiles(fileURLToPath(new URL('../test_img.jpg', import.meta.url))),
    ]);
    expect(upload.ok(), '증명사진 업로드').toBe(true);
    await snap(page, testInfo, '지원자 정보');
    await page.getByRole('button', { name: '다음', exact: true }).click();

    // 새로고침: '다음'을 누르면 임시저장되니까, 새로고침해도 입력한 이름이 남아 있어야 한다.
    await expect(page.getByText('보호자 정보').first()).toBeVisible();
    await page.reload();
    await expect(page.getByPlaceholder('예) 홍길동', { exact: true })).toHaveValue(applicant.name);
    if (await page.getByPlaceholder('예) 20061103', { exact: true }).isVisible()) {
        // 새로고침하면 1단계로 돌아간다. 다시 '다음'으로 보호자 정보까지 간다.
        await page.getByRole('button', { name: '다음', exact: true }).click();
    }

    // 보호자 정보: 이름이 미리 채워져 있어서 지우고 넘어가 본다
    await page.getByPlaceholder('예) 홍길동', { exact: true }).fill('');
    await page.getByRole('button', { name: '다음', exact: true }).click();
    await expect(page.getByText('이름을 입력해 주세요.')).toBeVisible();
    await page.getByPlaceholder('예) 홍길동', { exact: true }).fill(applicant.name);
    await page.getByPlaceholder('- 없이 입력해주세요.', { exact: true }).fill(applicant.phone);
    await page.getByRole('button', { name: '검색', exact: true }).click();
    const postcode = page.frameLocator('iframe').frameLocator('iframe');
    const search = postcode.getByRole('textbox', { name: /검색할 도로명\/지번주소를 입력/ });
    await search.fill('부산 영도구 산업로 10');
    await search.press('Enter');
    await postcode.getByRole('button', { name: '부산 영도구 산업로 10 (마린팰리스)', exact: true }).press('Enter');
    await expect(page.getByPlaceholder('주소를 선택하면 자동으로 입력됩니다.')).toHaveValue('49009');
    await page.getByPlaceholder('예) 부, 모', { exact: true }).fill('모');
    await page.getByPlaceholder('상세 주소를 입력해주세요.', { exact: true }).fill('1401호');
    await page.getByRole('button', { name: '다음', exact: true }).click();

    // 출신학교
    await page.getByRole('button', { name: '검색', exact: true }).click();
    await page.getByPlaceholder('학교 이름을 입력해주세요.').fill('동아중학교');
    await page.getByText('동아중학교', { exact: true }).click();
    await page.getByRole('button', { name: '완료', exact: true }).click();
    await expect(page.getByPlaceholder('검색 버튼을 눌러 학교를 검색하세요.', { exact: true })).toHaveValue('동아중학교');
    await page.locator('input[name="graduationType"][value="EXPECTED"]').check();
    await page.getByPlaceholder('예) 2024', { exact: true }).fill('2026');
    await page.getByPlaceholder('학교의 교무실 연락처를 입력해주세요.').fill(applicant.phone);
    await page.getByPlaceholder('예) 홍길동', { exact: true }).fill(applicant.name);
    await page.getByPlaceholder('- 없이 입력해 주세요', { exact: true }).fill(applicant.phone);
    const next = page.getByRole('button', { name: '다음', exact: true });
    await next.click();

    // 전형 선택 → 성적 → 출결 → 봉사 → 가산점
    await page.locator('input[name="type"][value="REGULAR"]').check();
    await next.click();
    await expect(page.getByText('교과 성적', { exact: true })).toBeVisible();
    const emptyGrade = page.locator('div[class*="-StyledDropdown"]').filter({ hasText: /^\s*-\s*$/ });
    for (let i = await emptyGrade.count(); i > 0; i--) {
        await emptyGrade.first().click();
        await page.getByRole('button', { name: 'A', exact: true }).click();
    }
    await expect(emptyGrade).toHaveCount(0);
    await snap(page, testInfo, '교과 성적');
    await next.click();
    await expect(page.getByText('출결 상황', { exact: true })).toBeVisible();
    await next.click();
    await expect(page.getByRole('button', { name: '봉사시간', exact: true })).toBeVisible();
    await next.click();
    await expect(page.getByRole('button', { name: '가산점', exact: true })).toBeVisible();
    await next.click();

    // 자기소개서 → 초안 제출
    await page.locator('textarea[name="coverLetter"]').fill('저는 작은 프로그램을 만들며 문제를 해결하는 과정에 흥미를 느꼈습니다.');
    await page.locator('textarea[name="statementOfPurpose"]').fill('입학 후 프로그래밍 기초를 익히고 팀 프로젝트에 참여해 협업을 배우겠습니다.');
    await page.getByRole('button', { name: '작성 완료', exact: true }).click();
    await page.getByRole('button', { name: '제출', exact: true }).click();
    await page.getByPlaceholder('입력 칸을 채워주세요', { exact: true }).fill('확인했습니다');
    const confirmBox = page.locator('div[class*="-StyledConfirm"]').filter({ has: page.getByPlaceholder('입력 칸을 채워주세요') });
    const [draft] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/forms'),
        confirmBox.getByRole('button', { name: '제출', exact: true }).click(),
    ]);
    expect(draft.status(), '초안 제출').toBe(201);
    expect((await formStatus(page.request)).status).toBe('SUBMITTED');

    // PDF 받아서 다시 올리고 최종 제출
    const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 20_000 }),
        page.getByRole('button', { name: '최종 제출 페이지로 이동', exact: true }).click(),
    ]);
    const pdfPath = testInfo.outputPath('원서.pdf');
    await download.saveAs(pdfPath);
    expect((await readFile(pdfPath)).subarray(0, 5).toString(), 'PDF 파일').toBe('%PDF-');
    await page.locator('input[type="file"][accept=".pdf"]').setInputFiles(pdfPath);
    await page.getByRole('button', { name: '원서 최종 제출', exact: true }).click();
    const ok = page.getByRole('button', { name: '확인', exact: true });
    await expect(ok).toBeDisabled();
    await page.getByRole('checkbox', { name: '모두 첨부하였습니다.', exact: true }).check();
    await ok.click();
    const [final] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/api/forms'),
        page.getByRole('button', { name: '원서 최종 제출하기', exact: true }).click(),
    ]);
    expect(final.status(), '최종 제출').toBe(204);
    await expect(page.getByText('입학원서 최종 제출 완료', { exact: true })).toBeVisible();
    await snap(page, testInfo, '최종 제출 완료');

    const form = await formStatus(page.request);
    expect(form.status).toBe('FINAL_SUBMITTED');
    formId = form.id;
});

test('4. 관리자가 원서 목록에서 지원자를 찾아 승인한다', async ({}, testInfo) => {
    await adminPage.goto('/form');
    // 목록에서는 이름 가운데 글자가 가려진다. (예: 김*현)
    const masked = applicant.name.length > 2
        ? applicant.name[0] + '*'.repeat(applicant.name.length - 2) + applicant.name.at(-1)
        : applicant.name[0] + '*';
    const row = adminPage.getByRole('button').filter({ hasText: masked }).filter({ hasText: '동아중학교' });
    await expect(row).toContainText('최종 제출');
    await expect(adminPage.getByText(applicant.name, { exact: true }), '원본 이름이 목록에 노출되면 안 된다').toHaveCount(0);
    await snap(adminPage, testInfo, '관리자 원서 목록');

    // 1차 선발은 DB의 모든 원서에 적용되니 테스트 원서 한 건만 있어야 한다.
    const forms = await adminPage.request.get('/api/admin/forms');
    expect((await forms.json()).dataList.map((f: { id: number }) => f.id)).toEqual([formId]);

    // 원서 상세 → '최종 접수 상태 변경' → '승인' → '확인'
    await row.click();
    await expect(adminPage).toHaveURL(new RegExp(`/form/${formId}$`));
    await adminPage.getByRole('button', { name: '최종 접수 상태 변경' }).click();
    const confirm = adminPage.getByRole('button', { name: '확인', exact: true });
    await expect(confirm).toBeDisabled();
    await adminPage.getByText('승인', { exact: true }).last().click();
    const [approve] = await Promise.all([
        adminPage.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/forms/${formId}/approve`)),
        confirm.click(),
    ]);
    expect(approve.status(), '승인').toBe(204);
    await snap(adminPage, testInfo, '관리자 승인 후 상세');
    expect((await formStatus(userPage.request)).status).toBe('APPROVED');
});

test('5. 1차 선발 시간이 지나면 지원자가 1차 합격을 확인한다', async ({}, testInfo) => {
    test.setTimeout(150_000);
    await updateSchedule(adminPage.request, {
        applicationFormEnd: kst(-1), selectFirstPassAt: kst(0.5), announcementOfFirstPass: kst(0.7),
    });

    await expect.poll(async () => (await formStatus(userPage.request)).status, {
        message: '1차 선발 스케줄러가 돌아야 한다', timeout: 90_000, intervals: [2_000],
    }).toBe('FIRST_PASSED');

    const schedule = await readSchedule(adminPage.request);
    await waitUntil(schedule.announcementOfFirstPass);
    await userPage.goto('/result/first');
    await userPage.getByRole('button', { name: '결과 확인하기', exact: true }).click();
    await expect(userPage.getByText('합격을 축하합니다!', { exact: true })).toBeVisible();
    await snap(userPage, testInfo, '1차 합격');
});

test('6. 관리자가 2차 점수를 올리고 최종 선발하면 지원자가 최종 합격을 확인한다', async ({}, testInfo) => {
    test.setTimeout(120_000);
    const secondRound = '/api/admin/forms/second-round';

    const missing = await adminPage.request.patch(secondRound + '/select');
    expect(missing.status(), '점수 없이 선발').toBe(409);
    expect((await missing.json()).code).toBe('MISSING_TOTAL_SCORE');

    // 원서 관리 → 추가 기능 → '2차 전형 점수 입력하기' 창에서 양식을 받는다.
    await adminPage.goto('/form');
    await adminPage.getByText('추가 기능', { exact: true }).click();
    // 창이 열릴 때 양식을 미리 받아 두고, 다 받기 전에 다운로드 버튼을 누르면 아무 반응이 없다. (보고서 A-9)
    // 그래서 양식 응답이 온 다음에 누른다.
    const format = adminPage.waitForResponse((r) => r.url().endsWith('/second-round/format'));
    await adminPage.getByText('2차 전형 점수 입력하기', { exact: true }).click();
    expect((await format).status(), '2차 점수 양식').toBe(200);
    const [download] = await Promise.all([
        adminPage.waitForEvent('download'),
        adminPage.getByText('[ 엑셀 포맷 다운로드 ]').click(),
    ]);
    const template = await readFile((await download.path())!);

    // 지원자 원서 상태 API에는 수험번호가 없어서 관리자 목록에서 가져온다.
    const list = (await (await adminPage.request.get('/api/admin/forms')).json()).dataList;
    const { examinationNumber } = list.find((f: { id: number }) => f.id === formId);
    const xlsx = spawnSync('python3', [fileURLToPath(new URL('./second-round-scores.py', import.meta.url)),
        String(examinationNumber), '100', '30'], { input: template });
    expect(xlsx.status, '점수 엑셀 만들기: ' + xlsx.stderr).toBe(0);

    await adminPage.locator('input[type="file"][accept=".xlsx"]').setInputFiles({
        name: '2차전형점수.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: xlsx.stdout,
    });
    const [upload] = await Promise.all([
        adminPage.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/second-round/score')),
        adminPage.getByRole('button', { name: '입력하기', exact: true }).click(),
    ]);
    expect(upload.status(), '2차 점수 업로드').toBe(204);

    // 추가 기능 → '2차 합격자 자동 선발'
    await adminPage.getByText('추가 기능', { exact: true }).click();
    const [select] = await Promise.all([
        adminPage.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/second-round/select')),
        adminPage.getByText('2차 합격자 자동 선발', { exact: true }).click(),
    ]);
    expect(select.status(), '최종 선발').toBe(204);
    await expect(adminPage.getByText('2차 합격 여부가 모두 반영되었습니다.')).toBeVisible();
    await snap(adminPage, testInfo, '2차 선발 후 원서 목록');
    expect((await formStatus(userPage.request)).status).toBe('PASSED');

    await updateSchedule(adminPage.request, {
        meisterTalentEntranceTime: kst(0.1), meisterTalentExclusionEntranceTime: kst(0.12),
        codingTest: kst(0.15), ncs: kst(0.18), depthInterview: kst(0.21), physicalExamination: kst(0.24),
        announcementOfSecondPass: kst(0.3),
        entranceRegistrationPeriodStart: kst(0.8), entranceRegistrationPeriodEnd: kst(45),
        admissionAndPledgeStart: kst(0.8), admissionAndPledgeEnd: kst(40),
    });
    await waitUntil((await readSchedule(adminPage.request)).announcementOfSecondPass);

    await userPage.goto('/result/final');
    await userPage.getByRole('button', { name: '결과 확인하기', exact: true }).click();
    await expect(userPage.getByText('합격을 축하합니다.', { exact: true })).toBeVisible();
    await snap(userPage, testInfo, '최종 합격');
});

test('7. 관리자가 최종 합격자에게 안내 문자를 보낸다', async ({}, testInfo) => {
    // 실제 문자가 나가지 않도록 발송 요청은 가로채서 성공으로 돌려준다.
    await adminPage.route('**/api/admin/messages/**', (route) =>
        route.request().method() === 'POST'
            ? route.fulfill({ status: 200, json: { code: 'OK' } })
            : route.continue());

    await adminPage.goto('/message');
    await adminPage.getByText('받는 사람', { exact: true }).click();
    await adminPage.getByText('최종 합격자', { exact: true }).click();
    await adminPage.getByPlaceholder('제목을 입력해주세요').fill('E2E 합격 안내');
    await adminPage.getByPlaceholder('내용을 입력해주세요').fill('자동화 검증용 합격 안내입니다.');
    await adminPage.getByRole('button', { name: '발송하기', exact: true }).click();
    await snap(adminPage, testInfo, '문자 발송 확인 창');
    const [sent] = await Promise.all([
        adminPage.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/admin/messages/status'),
        adminPage.getByRole('button', { name: '문자 메시지 발송', exact: true }).click(),
    ]);
    expect(sent.postDataJSON()).toMatchObject({ title: 'E2E 합격 안내', text: '자동화 검증용 합격 안내입니다.', status: 'PASSED' });
    await adminPage.unroute('**/api/admin/messages/**');
});

test('8. 최종 합격자가 입학 등록원과 서약서를 제출한다', async ({}, testInfo) => {
    test.setTimeout(90_000);
    await waitUntil((await readSchedule(adminPage.request)).admissionAndPledgeStart);

    const pdf = await userPage.request.get('/api/forms/admission-and-pledge');
    expect(pdf.status()).toBe(200);
    const body = await pdf.body();
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');

    await userPage.goto('/enrollment');
    await expect(userPage.getByText('입학 등록원 제출', { exact: true })).toBeVisible();
    const [chooser] = await Promise.all([
        userPage.waitForEvent('filechooser'),
        userPage.getByRole('button', { name: '첨부파일 업로드', exact: true }).click(),
    ]);
    await chooser.setFiles({ name: 'admission-and-pledge.pdf', mimeType: 'application/pdf', buffer: body });
    await snap(userPage, testInfo, '입학 등록 서류 첨부');
    const [upload] = await Promise.all([
        userPage.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/forms/admission-and-pledge'),
        userPage.getByRole('button', { name: '서류 제출', exact: true }).click(),
    ]);
    expect(upload.status()).toBe(200);
    await expect.poll(async () => (await formStatus(userPage.request)).status, { timeout: 20_000 }).toBe('ENTERED');
});

test('9. 지원자와 관리자가 로그아웃하면 다시 인증이 필요하다', async () => {
    await userPage.goto('/');
    await userPage.getByRole('button', { name: `${applicant.name} 님` }).click();
    await userPage.getByText('로그아웃', { exact: true }).click();
    await expect(userPage.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
    expect((await userPage.request.get('/api/forms/status')).status()).toBe(401);

    await adminPage.getByText('로그아웃', { exact: true }).click();
    await expect(adminPage.getByRole('button', { name: '로그인', exact: true })).toBeVisible();
    expect((await adminPage.request.get('/api/admin/forms')).status()).toBe(401);
});
