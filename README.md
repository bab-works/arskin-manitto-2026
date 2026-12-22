# 아르스킨 연말 마니또 (일회성 웹앱)

## 1. Google Sheets + Apps Script 백엔드 연결 (2분 컷)
1. Google 스프레드시트 새로 만들기
2. 상단 메뉴 **확장 프로그램 → Apps Script** 열기
3. `Code.gs` 내용 전체를 `manitto-party/Code.gs` 코드로 교체 후 저장 (`Ctrl+S` / `Cmd+S`)
4. 우측 상단 **[배포] → [새 배포]**
   - 유형 선택: **웹 앱**
   - 실행할 사용자: **나**
   - 액세스 권한: **모든 사용자**
   - **[배포]** 클릭 → 구글 권한 허용 → 생성된 **웹 앱 URL** 복사
5. 복사한 URL을 `index.html` 상단 `const API_URL = "";` 안에 붙여넣고 저장

> **코드를 고친 뒤 다시 배포할 때**는 [새 배포]가 아니라 **[배포] → [배포 관리] → 연필 아이콘 → 버전: 새 버전 → [배포]** 로 해야 웹 앱 URL이 그대로 유지돼요.

## 1-1. Apps Script 자동 배포 (선택)
`main`에 `Code.gs`가 바뀌어 올라오면 GitHub Actions가 기존 웹 앱 배포에 **새 버전**으로 올려요. URL은 그대로예요.
처음 한 번만 아래를 설정하면 돼요. 시크릿이 없으면 워크플로는 배포를 건너뛰기만 해요.

1. https://script.google.com/home/usersettings 에서 **Google Apps Script API**를 켜요.
2. 컴퓨터에 Node.js를 설치하고, 터미널(윈도우는 PowerShell)에서 아래를 실행해 로그인해요.
   ```
   npm install -g @google/clasp@2.4.2
   clasp login
   ```
   로그인하면 내 사용자 폴더에 `.clasprc.json` 파일이 생겨요(윈도우: `C:\Users\내이름\.clasprc.json`).
3. GitHub 저장소 **Settings → Secrets and variables → Actions → New repository secret**에서 3개를 등록해요.
   | 이름 | 넣을 값 |
   |---|---|
   | `CLASPRC_JSON` | `.clasprc.json` 파일 내용 전체 |
   | `APPS_SCRIPT_ID` | Apps Script 편집기 → 프로젝트 설정 → 스크립트 ID |
   | `APPS_SCRIPT_DEPLOYMENT_ID` | 배포 → 배포 관리 → 지금 쓰는 웹 앱의 배포 ID |
4. 저장소 **Actions → Apps Script 배포 → Run workflow**로 한 번 돌려서 초록색으로 끝나는지 확인해요.

> `.clasprc.json`은 내 구글 계정으로 Apps Script를 고칠 수 있는 열쇠예요. 시크릿에만 넣고, 다른 곳에 붙여 넣거나 공유하지 마세요.
> 워크플로는 웹 앱 설정이 없거나 코드 파일이 `Code.gs` 하나가 아니면 배포하지 않고 멈춰요. 그때는 편집기에서 수동으로 배포해요.

## 2. GitHub Pages 배포
- 이 폴더의 `index.html`을 새 레포(예: `bab-works/arskin-manitto-2026`) 루트에 올리고
- **Settings → Pages → Deploy from a branch (`main` / `/ (root)`)** 켜면 바로 카톡 공유 링크 완성!

## 3. 관리자(전성환) 설정 드로어
- 관리자 PIN은 스프레드시트 `config` 시트의 `adminPin` 값이에요. **4자리 숫자, 0으로 시작하지 않게** 정하고 다른 사람에게 공유하지 마세요. 값이 비어 있으면 관리자 기능이 잠겨요.
- **행사 시작**: 라이브 창의 [행사 시작]을 누르면 모든 참가자 화면이 라이브 대기에서 라이브로 바뀌어요. 누르기 전에는 누구에게도 점수판이 보이지 않아요.
- **매칭 공개 (11)**: [운] → [공개] 순서로 한 명씩 진행해요. 공개하면 7초 뒤 모든 화면에서 3·2·1 카운트다운과 함께 카드가 열려요.
- **채점**: 음식·음료 정답 여부, 98번(40점)·99번(30점) 보너스는 시트 답변을 보고 서버가 자동으로 계산해요. 애매한 답은 `config` 시트에 `judgeOverrides` 행을 만들어 `{"이름":{"food":"O","drink":"X"}}` 형식으로 고칠 수 있어요.
- **최종 공개**: [최종 공개]를 누르기 전까지 총점과 리워드는 MC 화면에서도 보이지 않아요.
- **라이브 초기화**: 리허설 뒤에 눌러 공개 상태를 처음으로 되돌려요. 설문 답변은 지워지지 않아요.
- **임시 수정 권한**: 수정이 필요한 사람만 `ON` 켜면 하단 본인 설문에 재수정 버튼 노출

## 4. 리워드 기준 (시술금액권)
- 100점 이상: 50만원
- 90점 이상: 40만원
- 80점 이상: 30만원
- 70점 이상: 20만원
- 50점 이상: 10만원
