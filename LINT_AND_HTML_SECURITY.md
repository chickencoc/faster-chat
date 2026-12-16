# 린트 결과와 HTML 게시 보안 검사

2026년 12월 17일 · 기준 커밋 `d59d23a` · 비교 커밋 `29f78de`

린트는 개발 중에 프로젝트 소스가 코딩 규칙을 지키는지 검사한다. HTML 보안 검사는 서비스 실행 중에 서버가 사용자 업로드와 AI 생성 HTML의 게시 가능 여부를 판단한다. **린트 지적 29건은 HTML 보안 검사에서 차단된 파일 수나 발견된 취약점 수와 무관하다.**

## 1. 린트 지적 29건

[Oxlint 설정](.oxlintrc.json)을 적용해 기준 커밋에서 변경된 JS·JSX 파일 30개를 검사했다. 이 중 이전 커밋에도 있던 25개 파일에서 지적 32건이 나왔다. 변경 후 3건이 해소됐고, 남은 29건은 모두 기존 코드에서 확인됐다. 새 파일 5개에서는 지적이 없었다.

| 규칙 | 변경 전 | 변경 후 | 등급 | 검사 내용 |
|---|---:|---:|---|---|
| `curly` | 23 | 21 | 오류 | 조건문·반복문의 중괄호 생략 |
| `no-console` | 7 | 7 | 경고 | 콘솔 직접 출력 |
| `eqeqeq` | 1 | 1 | 오류 | 느슨한 동등 비교 |
| `no-useless-fallback-in-spread` | 1 | 0 | 경고 | 객체를 펼칠 때 불필요한 대체값 사용 |
| **합계** | **32** | **29** | **오류 22건, 경고 7건** | |

### 파일별 위치

| 파일 | 중괄호 생략 | 콘솔 출력 | 동등 비교 | 합계 |
|---|---:|---:|---:|---:|
| [server/src/routes/chats.js](server/src/routes/chats.js) | 8 | 5 | 1 | 14 |
| [server/src/lib/db/chats.js](server/src/lib/db/chats.js) | 6 | 0 | 0 | 6 |
| [frontend/src/router.jsx](frontend/src/router.jsx) | 4 | 0 | 0 | 4 |
| [frontend/src/lib/filesClient.js](frontend/src/lib/filesClient.js) | 2 | 0 | 0 | 2 |
| [frontend/src/lib/chatsClient.js](frontend/src/lib/chatsClient.js) | 1 | 0 | 0 | 1 |
| [frontend/src/components/auth/AuthPage.jsx](frontend/src/components/auth/AuthPage.jsx) | 0 | 1 | 0 | 1 |
| [server/src/routes/files.js](server/src/routes/files.js) | 0 | 1 | 0 | 1 |

### 규칙별 해석

- **중괄호 생략** — `if (checking) return;`과 같은 한 줄 조건문에도 중괄호를 요구한다. 나중에 문장을 추가할 때 실행 범위를 명확하게 유지하려는 규칙이다.
- **콘솔 출력** — 로그인, AI 응답, 파일 조회 실패 등을 기록하는 `console.warn`과 `console.error`가 포함된다. 일괄 삭제하면 운영 장애 분석에 필요한 정보가 사라질 수 있다.
- **동등 비교** — [채팅 응답 처리 코드](server/src/routes/chats.js#L915)의 `ttftMs == null`은 첫 응답 시간이 아직 기록되지 않았는지 확인한다. 기존 의미를 유지하면서 엄격한 비교를 적용하려면 `(ttftMs === null || ttftMs === undefined)`로 쓸 수 있다.

### 검사 범위와 재현 방법

기준 커밋을 체크아웃한 작업 환경에서 아래 명령으로 같은 파일 범위를 검사할 수 있다. 다른 버전에서 실행하면 해당 경로에 있는 현재 파일을 읽는다.

```sh
bun run oxlint -c .oxlintrc.json $(git diff --name-only 29f78de d59d23a -- '*.js' '*.jsx')
```

프로젝트 전체 검사는 `bun run lint`로 실행한다. [package.json](package.json)의 `--deny-warnings` 설정 때문에 경고만 있어도 이 명령은 실패할 수 있다. 린트의 오류 등급만으로 서비스 실행 장애나 보안 취약점 여부를 판단할 수는 없다.

## 2. HTML 게시 보안 검사

서버는 [siteHtml.js](server/src/lib/siteHtml.js)에서 Bun의 HTMLRewriter로 문서를 파싱하고 태그, 속성, 스크립트의 위험 패턴을 검사한다. 검사 과정에서 사용자 JavaScript를 실행하거나 외부 백신·AI API를 호출하지 않는다.

### 검사 시점과 결과

| 시점 | 서버 동작 | 검사 실패 시 |
|---|---|---|
| File Storage 직접 업로드 | 파일명·크기 등 기본 조건을 확인한 뒤 HTML 내용을 검사한다. | 기본 업로드 조건을 위반하면 요청을 거부한다. 내용 검사에 실패한 파일은 저장하되 게시를 차단한다. |
| File Storage 목록 조회 | 검사 버전이 같으면 저장한 결과를 사용한다. 미검사 파일이나 이전 버전의 파일은 검사한다. | 카드에 사유를 표시하고 새 게시 버튼을 비활성화한다. 미리보기에는 원문을 표시한다. |
| Sites 생성 | 소유권과 파일 형식을 확인하고 디스크 원본의 해시를 대조한다. | 검사 실패 시 HTTP 422, 원본이 없으면 404를 반환한다. |
| 비공개에서 공개로 전환 | 게시자와 원본을 다시 확인한다. | 전환을 거부하고 비공개 상태를 유지한다. |
| 게시된 페이지 열람 | 주소와 접근 권한을 확인한 후 원본 해시를 대조한다. | HTTP 404를 반환하고 방문 수를 올리지 않는다. |

게시 가능 여부는 서버도 확인한다. 화면의 버튼을 거치지 않고 게시 API를 호출해도 동일한 검사 기준이 적용된다.

관련 구현은 [파일 업로드·목록 API](server/src/routes/files.js#L58), [Sites API](server/src/routes/sites.js#L22), [파일 카드](frontend/src/components/gallery/GalleryView.jsx#L43), [미리보기](frontend/src/components/files/FilePreview.jsx#L69)에서 확인할 수 있다.

### 파일 형식

[파일 형식 검사](server/src/lib/siteHtml.js#L21)는 다음 조건을 확인한다.

- 확장자는 대소문자를 구분하지 않고 `.html` 또는 `.htm`을 허용한다.
- MIME 유형은 `text/html`을 허용한다. 미지정, `application/octet-stream`, `binary/octet-stream`인 경우에도 내용 검사를 진행한다.
- 크기는 0바이트보다 크고 [공용 용량 제한](packages/shared/src/constants/files.js#L142)인 10 MiB 이하여야 한다.
- UTF-8로 해석할 수 있어야 하고 NULL 바이트가 없어야 한다.
- 문서가 HTML 선언, 주석 또는 태그로 시작하고 HTML 파서가 실제 요소를 하나 이상 인식해야 한다. 주석만 있는 문서는 통과하지 않는다.

### 차단하는 태그와 코드 패턴

[검사 규칙](server/src/lib/siteHtml.js#L10)은 HTML 요소와 속성을 확인하고 스크립트 본문 및 이벤트 처리 코드에서 특정 문자열 패턴을 찾는다.

| 검사 대상 | 주요 차단 항목 |
|---|---|
| 문서 및 객체 삽입 | `iframe`, `frame`, `object`, `embed`, `applet` |
| 문서 기준 주소·자동 이동 | `base`, `meta refresh` |
| 비밀번호 입력 | `input type="password"` |
| 쿠키 및 다른 창 접근 | `document.cookie`, `parent`·`top`·`opener`를 통한 일부 문서·주소 접근과 메시지 전송 |
| 동적 코드 실행 및 창 열기 | `eval()`, `new Function()`, `window.open()` |
| 데이터 전송 | `navigator.sendBeacon`, 외부 폼 전송 주소 |
| 링크와 리소스 | `javascript:`, `vbscript:`, `file:`, 일부 실행 가능한 데이터 URL, HTTPS 이외의 외부 스크립트 주소 |

### 검사 결과 저장과 재검사

[검사 결과 관리 코드](server/src/lib/siteHtml.js#L91)는 SQLite의 `files.meta`에 `siteCheck`를 저장한다. 아래는 차단된 경우의 예시다.

```json
{
  "siteCheck": {
    "version": 1,
    "hash": "파일 내용의 SHA-256 해시값",
    "passed": false,
    "reason": "위험한 스크립트나 링크가 감지됐습니다."
  }
}
```

통과하면 `passed`는 `true`, `reason`은 `null`이다. 목록 조회에서는 매번 원본을 읽지 않는다. 게시·공개 전환·열람 시에는 디스크의 실제 바이트로 [SHA-256 해시](server/src/lib/fileUtils.js#L63)를 계산한다. 저장된 해시와 검사 버전이 모두 일치할 때만 이전 결과를 재사용한다. 어느 하나라도 다르면 전체 검사를 다시 수행한다.

### 브라우저 실행 환경

게시 페이지는 [격리된 iframe](server/src/routes/sites.js#L128)에 HTML을 넣고 [콘텐츠 보안 정책(CSP)](server/src/middleware/securityHeaders.js#L14)을 적용한다. `sandbox="allow-scripts"`로 JavaScript 실행을 허용하면서 채팅 앱과 같은 출처의 권한은 부여하지 않는다.

| 기능 | 브라우저 정책 |
|---|---|
| 인라인 JavaScript, HTTPS 외부 라이브러리 | 허용 |
| HTTPS 이미지·스타일·폰트·미디어 | 허용 |
| 채팅 앱의 쿠키와 브라우저 저장소 직접 접근 | 제한 |
| 일반적인 외부 fetch·AJAX 연결, 폼 제출, 팝업 | 차단 |
| 카메라, 마이크, 위치 정보 | 차단 |

브라우저의 격리 동작은 [MDN의 CSP sandbox 설명](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox)에서 확인할 수 있다.

## 3. 검사 한계와 검증 범위

**검사 통과는 현재 게시 규칙을 충족했다는 의미다.** 서버는 외부 HTTPS 라이브러리의 내용을 내려받아 검사하지 않는다. 외부 이미지와 스크립트 요청도 허용하므로 모든 외부 통신을 막지는 않는다. 정적 패턴 검사는 난독화되거나 실행 중 만들어지는 동작을 놓칠 수 있고, 정상 코드가 차단 패턴과 일치할 수도 있다. [OWASP 파일 업로드 보안 가이드](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)는 여러 단계의 방어를 함께 적용하도록 권고한다.

문서 작성 기준으로 격리된 로컬 환경에서 [HTML 검사 테스트](server/src/test/siteHtml.test.js)와 [Sites 통합 테스트](server/src/test/sites.test.js) 15개가 통과했다. 정상 HTML 허용, 위험 패턴 차단, 게시 API 거부, 원본 변경 후 재검사, 접근 권한과 방문 집계 등을 검증했다. 외부 라이브러리나 실제 악성코드 전반에 대한 보안 감사는 이 검증 범위에 포함되지 않는다.
