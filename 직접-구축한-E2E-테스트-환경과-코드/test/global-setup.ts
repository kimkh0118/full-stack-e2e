import { spawnSync } from 'node:child_process';

// 테스트 지원자의 원서를 지우고 전형을 처음부터 시작한다.
// 이름과 전화번호는 DB에 암호화돼 있어서 user_id로 찾는다. 지원자(USER) 계정이 하나뿐이면 그 계정을 쓰고,
// 여러 개면 E2E_USER_ID로 지정한다. 다른 지원자 원서가 있는 DB면 아무것도 지우지 않고 멈춘다.
const resetSQL = `BEGIN;
SET LOCAL e2e.user_id = :'user_id';
DO $$
DECLARE target_user bigint; target_form bigint; users int;
BEGIN
    IF current_setting('e2e.user_id') <> '' THEN
        SELECT user_id INTO target_user FROM tbl_user
        WHERE user_id = current_setting('e2e.user_id')::bigint AND authority = 'USER';
        IF target_user IS NULL THEN
            RAISE EXCEPTION 'E2E_USER_ID=% 인 지원자(USER) 계정이 없습니다.', current_setting('e2e.user_id');
        END IF;
    ELSE
        SELECT count(*), min(user_id) INTO users, target_user FROM tbl_user WHERE authority = 'USER';
        IF users <> 1 THEN
            RAISE EXCEPTION '지원자 계정이 % 개입니다. 테스트할 계정을 E2E_USER_ID로 지정해 주세요.', users;
        END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM tbl_form WHERE user_id <> target_user) THEN
        RAISE EXCEPTION '다른 지원자의 원서가 있는 DB에서는 초기화할 수 없습니다.';
    END IF;
    DELETE FROM tbl_first_pass_selection_execution
    WHERE schedule_id IN (SELECT schedule_id FROM tbl_admission_schedule WHERE active);
    SELECT form_id INTO target_form FROM tbl_form WHERE user_id = target_user;
    IF target_form IS NOT NULL THEN
        DELETE FROM tbl_admin_form_status_change_log WHERE form_id = target_form;
        DELETE FROM tbl_admin_lookup_form_log WHERE form_id = target_form;
        DELETE FROM tbl_certificate WHERE form_id = target_form;
        DELETE FROM tbl_subject WHERE form_id = target_form;
        DELETE FROM tbl_form WHERE form_id = target_form;
    END IF;
    -- 관리자 화면 테스트가 만든 입학 설명회
    DELETE FROM tbl_attendee WHERE fair_id IN (SELECT fair_id FROM tbl_fair WHERE place LIKE 'E2E 테스트%');
    DELETE FROM tbl_fair WHERE place LIKE 'E2E 테스트%';
END $$;
COMMIT;`;

export default function globalSetup() {
    // 관리자 화면 테스트만 다시 돌릴 때 쓴다: E2E_SKIP_RESET=1 npx playwright test --project="관리자 화면" --no-deps
    if (process.env.E2E_SKIP_RESET) {
        console.log('E2E_SKIP_RESET: DB 초기화를 건너뜁니다.');
        return;
    }
    const result = spawnSync('docker', ['exec', '-i', '-e', 'E2E_USER_ID', 'maru.local.db', 'sh', '-c',
        'psql -X -q -v ON_ERROR_STOP=1 -v user_id="$E2E_USER_ID" -U "$POSTGRES_USER" -d "${POSTGRES_DB:-$POSTGRES_USER}"'],
        { input: resetSQL, encoding: 'utf8', env: { ...process.env, E2E_USER_ID: process.env.E2E_USER_ID ?? '' } });
    if (result.status !== 0) {
        throw new Error('테스트 원서 초기화 실패: ' + (result.error?.message ?? result.stderr));
    }
    console.log('테스트 지원자 원서 초기화 완료');

    // 로컬 Redis 비밀번호(E2E_REDIS_PASSWORD)가 있으면 로그인 횟수 제한 기록을 지운다.
    // 없으면 지우지 않고, 로그인할 때 제한이 풀릴 때까지 기다린다.
    const password = process.env.E2E_REDIS_PASSWORD;
    if (!password) return;
    const clear = spawnSync('docker', ['exec', '-e', 'REDISCLI_AUTH', 'maru.local.redis', 'sh', '-c',
        "redis-cli --scan --pattern 'rate-limit:v1:login-account:*' | xargs -r redis-cli del"],
        { env: { ...process.env, REDISCLI_AUTH: password }, encoding: 'utf8' });
    if (clear.status !== 0) throw new Error('로그인 제한 기록 삭제 실패: ' + clear.stderr);
    console.log('로그인 횟수 제한 기록 삭제 완료');
}
