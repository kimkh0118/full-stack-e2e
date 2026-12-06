# 마루 입학 전형 E2E 테스트

[marubase](https://github.com/Bamdoliro/marubase)(백엔드)와 [maruruuu](https://github.com/Bamdoliro/maruruuu)(지원자 웹, 관리자 웹)를 로컬에 띄워 놓고 Playwright(Chromium)로 입학 전형을 처음부터 끝까지 돌린다.

관리자 창과 지원자 창을 하나씩 열어 두고 번갈아 쓴다. 관리자가 일정을 바꾸면 지원자 쪽에서 화면이 어떻게 바뀌는지 본다. 학교에서 실제로 전형을 운영하는 순서 그대로다.

검증 결과는 [`../report/최종-검증-보고서.md`](../report/최종-검증-보고서.md)에 정리했다.

## 파일

```
e2e/
├─ playwright.config.ts       Chromium, 워커 1개, trace·스크린샷 항상 저장
├─ .env.admissions.example    계정 설정 예시
├─ test_img.jpg               원서 증명사진
└─ test/
   ├─ global-setup.ts         시작 전에 테스트 원서·선발 기록·테스트 설명회를 DB에서 지움
   ├─ support.ts              로그인, 일정 변경, 스크린샷, 에러 수집
   ├─ login.test.ts           로그인 화면, 비로그인 API 차단
   ├─ schedule.test.ts        홈 입학 일정, 모바일 홈
   ├─ edge-cases.test.ts      서버 오류·느린 응답·빈 목록·중복 클릭, 직접 URL, 뒤로 가기, 접근성, 모바일
   ├─ admission-flow.test.ts  입학 전형 1~9단계
   ├─ admin-pages.test.ts     원서 검색·상세, 공지, FAQ, 설명회, 분석, 일정 화면
   └─ second-round-scores.py  2차 점수 엑셀에 점수 넣기
```

## 필요한 것

Node.js 22 이상(나는 24로 돌림), pnpm(corepack), Java 21, Docker Desktop, Python 3. 파이썬은 표준 라이브러리만 쓴다. 나는 `~/Desktop/maru/` 아래에 `marubase`, `maruruuu`, 테스트 폴더를 나란히 두고 했다.

## 1. 백엔드

```bash
git clone https://github.com/Bamdoliro/marubase.git
cd marubase
cp .env.example .env
```

원래 저장소 그대로는 로컬에서 바로 안 떴다. 내가 고친 것과 채운 값은 아래와 같다.

**docker-compose.local.yml**: LocalStack 이미지를 `latest`에서 `4.12.0`으로 고정했다. 최신 이미지는 시작할 때 인증 토큰을 요구하고, 없으면 exit code 55로 바로 꺼진다. 토큰은 유료 체험판 가입이 필요해서 버전을 내렸다.

**init-s3.sh**: 버킷만 만들고 CORS 설정이 없다. 그러면 브라우저가 LocalStack으로 증명사진을 올릴 때 사전 요청에서 막힌다(`NoSuchCORSConfiguration`). 사진이 안 올라가면 원서 PDF를 만들 때도 500이 난다. 버킷 만드는 줄 아래에 이걸 붙였다.

```bash
awslocal s3api put-bucket-cors \
  --bucket maru-s3-test-bucket \
  --cors-configuration '{"CORSRules":[{"AllowedOrigins":["http://localhost:3000"],"AllowedMethods":["PUT"],"AllowedHeaders":["*"]}]}'
```

이 스크립트는 LocalStack이 시작할 때만 돈다. 고친 뒤에는 `docker restart maru.local.localstack`을 해야 적용된다. 실행 중인 버킷에 손으로만 넣으면 컨테이너가 다시 만들어질 때 사라진다(실제로 한 번 날아갔다).

**.env**

| 항목 | 넣은 값 |
|---|---|
| `DB_*`, `REDIS_*` | `localhost`, 5432 / 6379, 사용자·비밀번호는 `docker-compose.local.yml`에 적힌 값 |
| `CORS_ALLOWED_ORIGINS` | `http://localhost:3000,http://localhost:3001`. 예시 값(`string`) 그대로면 로그인이 403 `Invalid CORS request` |
| `BUCKET_NAME`, `S3_*` | `maru-s3-test-bucket`, `us-east-1`, 키는 `test`, 엔드포인트 `http://localhost:4566` |
| `MARU_DOMAIN` | `localhost` |
| `JWT_SECRET`, `ENCRYPTION_PASSWORD`, `ENCRYPTION_SALT` | `openssl rand -hex 32` / `32` / `16`으로 만든 값. 계정 이름·전화번호를 이 값으로 암호화하니까 계정을 만든 뒤에 바꾸면 안 된다 |
| `NEIS_KEY` | 나이스 교육정보 개방 포털에서 받은 인증키. 예시 값이면 학교 검색이 빈 목록을 돌려줘서 원서 3단계에서 멈춘다 |
| `MESSAGE_*` | 솔라피 키, 발신번호, `MESSAGE_API_DOMAIN=https://api.solapi.com`. 예시 값(`string`)이면 서버가 아예 안 뜬다. 문자를 안 쓸 거면 도메인만 아무 URL(`http://127.0.0.1:1`)로 둬도 뜨긴 한다. 테스트는 문자를 실제로 보내지 않는다 |

그다음 컨테이너를 띄운다.

```bash
docker compose -f docker-compose.local.yml up -d
docker compose -f docker-compose.local.yml ps
```

`maru.local.db`, `maru.local.redis`, `maru.local.localstack` 세 개가 `Up`이어야 한다. 테스트가 이 이름으로 `docker exec`를 한다.

백엔드는 Java 21로 띄운다. 맥에 다른 버전이 기본이면 그 터미널에서만 바꾼다.

```bash
export JAVA_HOME="$(/usr/libexec/java_home -v 21)"
```

```bash
(set -a; source ./.env && ./gradlew bootRun)
```

처음 띄울 때는 DB가 비어 있어서 `ddl-auto: validate` 검사에서 테이블이 없다며 멈춘다. 첫 실행 한 번만 `--spring.jpa.hibernate.ddl-auto=update` 인수를 줘서 테이블을 만들고, 그 뒤로는 그냥 띄운다. IntelliJ로 띄울 때는 실행 구성에 `.env`를 환경 변수 파일로 연결해야 한다. 안 그러면 `S3_REGION`을 못 읽어서 시작이 실패한다.

`src/main/resources/templates/xlsx/`에 엑셀 템플릿이 있는지도 본다. 없으면 2차 점수 양식 다운로드가 500이다. 내 로컬에서는 지워져 있어서 `git checkout -- src/main/resources/templates/xlsx/`로 되살렸다.

## 2. 프론트

```bash
git clone https://github.com/Bamdoliro/maruruuu.git
cd maruruuu
corepack pnpm install
```

받은 그대로는 지원자 웹이 컴파일 중에 `@emotion/react`를 못 찾는다. 공용 패키지 `packages/hooks`의 `package.json`에 의존성이 빠져 있어서다. `dependencies`에 `"@emotion/react": "^11.14.0"`을 넣고 다시 `pnpm install` 했다.

지원자 웹에는 두 군데를 더 고쳤다. 둘 다 고치지 않으면 테스트가 그 단계에서 멈춘다.

- `apps/user/src/app/form/FinalSubmission/FinalSubmission.hook.ts`: 최종 제출 화면에 들어가면 원서 PDF를 자동으로 받는데, 응답(200, `%PDF-1.7`)이 와도 "PDF 만드는 중" 창이 안 닫히고 파일도 안 내려왔다. 개발 모드(React Strict Mode)에서 `mutate()` 콜백이 날아가는 것으로 보여서 `mutateAsync()`를 기다렸다가 `finally`에서 창을 닫게 바꿨다. `services/form/api.ts`의 PDF 요청에는 60초 타임아웃을 줬다.
- `apps/user/src/app/enrollment/page.tsx`: 입학 등록 서류를 첨부할 때 `mediaType`, `fileSize`를 같이 넘기게 했다.

두 앱 모두 `NEXT_PUBLIC_BASE_URL=http://localhost:8080`로 띄운다. 프론트가 `/api/*`를 이 주소로 넘겨 준다(`next.config`의 rewrites). 테스트도 `localhost:3000/api/...`처럼 프론트를 거쳐 API를 부른다. 두 앱의 `dev`가 둘 다 `next dev`라 포트가 겹치니 터미널 두 개로 따로 띄운다.

```bash
NEXT_PUBLIC_BASE_URL=http://localhost:8080 corepack pnpm --filter user dev --port 3000
```

```bash
NEXT_PUBLIC_BASE_URL=http://localhost:8080 corepack pnpm --filter admin dev --port 3001
```

## 3. 계정과 첫 일정

계정이 두 개 필요하다(지원자, 관리자). 회원가입은 문자 인증을 거쳐야 하는데, 나는 인증받을 휴대폰이 없어서 DB에 직접 넣었다. 이름과 전화번호는 `.env`의 `ENCRYPTION_*`로 암호화한 값(base64)을, 비밀번호는 BCrypt 해시를 넣는다.

```sql
-- docker exec -it maru.local.db psql -U <DB 사용자> -d maru
INSERT INTO tbl_user (authority, name, phone_number, password, uuid, created_at, updated_at)
VALUES ('ADMIN', '<암호화한 이름>', '<암호화한 전화번호>', '<BCrypt 해시>', gen_random_uuid(), now(), now());
```

지원자는 `authority`만 `'USER'`로 바꿔서 하나 더 넣는다. 솔라피 설정이 돼 있으면 지원자 웹 회원가입으로 만들어도 된다. 그 경우 관리자로 쓸 계정만 `UPDATE tbl_user SET authority = 'ADMIN' WHERE user_id = ...`로 바꾼다.

같은 브라우저에서 지원자 웹(3000)과 관리자 웹(3001)에 둘 다 로그인하면 쿠키가 섞여서 한쪽이 403을 받는다. 쿠키는 포트를 구분하지 않는다. 손으로 확인할 때는 시크릿 창을 하나 쓴다. 테스트는 브라우저 컨텍스트를 둘로 나눠서 이 문제가 없다.

일정이 하나도 없으면 관리자 일정 화면은 404를 받는다. 화면의 "일정 수정하기"는 기존 일정을 고치는 요청이라 첫 일정을 만들 수 없다. 처음 한 번은 Postman으로 넣었다.

1. `POST http://localhost:8080/auth`에 관리자 `{"phoneNumber": "...", "password": "..."}` → 200, 쿠키가 생김
2. 같은 창에서 `POST http://localhost:8080/admin/schedules`에 일정 JSON(학년도, 원서 접수 시작·마감, 1차 선발 등) → `{"code":"OK","data":{"id":...}}`

시각은 아무렇게나 넣어도 순서만 맞으면 된다(접수 시작 < 접수 마감 < 1차 선발 < …). 그 뒤로는 테스트가 매번 지금 시각에 맞춰 바꾼다.

계정 정보는 파일로 넘긴다.

```bash
cd e2e
cp .env.admissions.example .env.admissions.local
```

| 변수 | 내용 |
|---|---|
| `E2E_PHONE`, `E2E_PASSWORD` | 지원자 계정 |
| `E2E_NAME` | 지원자 이름. 화면의 "○○○ 님"과 원서 이름 칸에 쓴다 |
| `E2E_ADMIN_PHONE`, `E2E_ADMIN_PASSWORD` | 관리자 계정 |
| `E2E_USER_ID` | 선택. 지원자 계정의 `user_id`. 지원자(USER) 계정이 하나뿐이면 비워 둔다 |
| `E2E_REDIS_PASSWORD` | 선택. `docker-compose.local.yml`의 `--requirepass` 값. 넣으면 시작할 때 로그인 횟수 제한 기록을 지운다 |
| `E2E_BASE_URL`, `E2E_ADMIN_URL` | 선택. 기본값은 3000, 3001 |

`.env.admissions.local`은 `.gitignore`에 있다.

## 4. 실행

```bash
npm install
npx playwright install chromium
npm test
```

| 명령 | |
|---|---|
| `npm test` | 전체 실행 (약 6분, 대부분 1차·최종 발표 시각을 기다리는 시간) |
| `npm run test:headed` | 브라우저 창을 띄워서 보면서 실행 |
| `npm run report` | HTML 리포트 열기 |
| `npm run typecheck` | 타입 검사 |
| `npx playwright test --project="기본 화면"` | 로그인 없는 테스트만 (약 1분 30초) |
| `E2E_SKIP_RESET=1 npx playwright test --project="관리자 화면" --no-deps` | 관리자 화면만 다시. 전형을 한 번 돌린 뒤에 쓴다(초기화하면 원서가 지워져서) |

순서는 이렇다.

1. `global-setup.ts`가 테스트 지원자의 원서, 현재 일정의 1차 선발 기록, 지난번에 만든 테스트 설명회를 지운다. 다른 지원자 원서가 하나라도 있으면 아무것도 안 지우고 멈춘다.
2. **기본 화면**: 로그인 없이 확인하는 것들. 서버 오류, 빈 목록 같은 건 `page.route`로 응답을 바꿔서 만든다.
3. **입학 전형**: 관리자와 지원자가 한 번씩만 로그인하고 1~9단계를 순서대로 진행한다. 앞 단계가 실패하면 뒤는 건너뛴다.
4. **관리자 화면**: 3에서 만든 원서로 목록·상세를 보고, 공지·FAQ·설명회를 만들었다 지운다.

| 단계 | 관리자 | 지원자 |
|---|---|---|
| 1 | 접수 기간을 지난 시간으로 | 사진 업로드 403, 관리자 API 403 |
| 2 | 점검 시간 걸었다 풀기 | 점검 화면 → 홈 |
| 2-1 | 접수 시작을 40일 전으로 | 홈 일정 카드에 마감 월이 나오는지 (지금은 안 나옴) |
| 3 | 접수 기간을 지금으로 | 원서 작성, 중간에 새로고침, 초안 제출, PDF 받아서 다시 올리고 최종 제출 |
| 4 | 목록에서 찾아 상세 화면에서 승인 | `APPROVED` |
| 5 | 1차 선발을 30초 뒤로 | 스케줄러가 돌면 1차 결과에서 합격 |
| 6 | 화면에서 점수 양식 받기 → 점수 넣어 업로드 → 자동 선발 | 최종 결과에서 합격 |
| 7 | 최종 합격자 안내 문자 작성·발송 | |
| 8 | | 입학 등록원 PDF 첨부·제출, `ENTERED` |
| 9 | 로그아웃 | 로그아웃, API 401 |

## 결과 보기

- `playwright-report/index.html`: 테스트마다 스크린샷과 trace가 붙어 있다. 전형·관리자 화면 테스트 끝에는 "콘솔 에러·실패 요청" 목록이 첨부된다. 접근성 테스트에는 axe 결과가 붙는다.
- `test-results/`: 테스트별 trace, 스크린샷. 실패하면 영상도 남는다.

```bash
npx playwright show-trace test-results/<테스트 폴더>/trace.zip
```

trace에는 로그인할 때 입력한 전화번호와 비밀번호가 그대로 남는다. 그래서 저장소에는 리포트와 trace를 올리지 않았고, 스크린샷과 로그만 `report/evidence/`에 넣었다.

## 실패로 표시되는데 통과인 테스트

실행 로그에 `✘`가 몇 개 찍히는데 마지막 줄은 전부 passed로 나온다. `test.fail()`을 붙인 테스트들이다. "원래는 이렇게 돼야 하는데 지금은 안 된다"를 적어 둔 것이라 실패해야 정상이다. 보고서의 A-3~A-6에 해당한다. 서비스가 고쳐지면 이 테스트가 통과하면서 오히려 빨간불이 들어오니, 그때 `test.fail` 줄을 지우면 된다.

## 주의

- **로그인 횟수 제한**: 백엔드가 전화번호 하나당 10분에 10번까지만 로그인을 받는다. 테스트 한 번에 지원자 1번, 관리자 2번 로그인한다. 10분 안에 여러 번 돌리면 막히는데, 그러면 30초마다 다시 시도하면서 풀릴 때까지 기다린다(최대 11분). 빨리 하고 싶으면 `E2E_REDIS_PASSWORD`를 넣는다.
- **전용 DB에서만**: 1차 선발은 DB에 있는 원서 전부를 대상으로 한다. 테스트 원서 1건만 있는 로컬 DB에서 돌린다.
- **한 번에 하나만**: 같은 DB를 지우고 쓰니까 두 군데서 동시에 돌리면 서로 망가뜨린다.
- **문자**: 7단계는 발송 요청을 가로채서 성공을 돌려준다. 진짜 문자는 안 나간다.
- **일정은 되돌리지 않는다**: 1차 선발이 실행된 일정은 백엔드가 수정을 막는다(409 `FIRST_PASS_ALREADY_EXECUTED`). 다음 실행 때 `global-setup`이 선발 기록을 지우고 1단계에서 일정을 새로 잡는다.
