# 개인 세계 관측소

온라인 정보, 자본시장, 오프라인 현장을 함께 관찰하고 가설을 검증하면서 개인의 판단력을 축적하는 로컬 1인용 시스템입니다.

현재 화면의 `Today → World → Market → Field → Journal` 전체 흐름이 실제 수집 데이터와 연결되어 있습니다. 웹 앱은 수집 API에서 스냅샷을 받고, PostgreSQL에는 출처 상태·기사 메타데이터·행사·지표·사용자 행동 영수증을 보존합니다. 저장·관심 없음·메모 같은 화면 상태는 브라우저에도 보존됩니다.

화면에서는 하루 5개 핵심 신호 판별, 중립적인 구조 관측 프레임, 공식 시장값, 행사 검색·D-day·방문 단계·현장 메모, 빠른 기록과 사용자 가설을 사용할 수 있습니다. `Ctrl/Cmd + K`로 신호·주제·시장값·행사·메모·가설을 한 번에 검색하며, 기록 서버가 잠시 끊기면 브라우저에 먼저 보존한 뒤 연결이 돌아왔을 때 다시 전송합니다.

## 아리아 브리핑과 코덱스

첫 화면은 아리아의 한국시간 기준 오늘 일정, 날짜별 체크리스트, 마감 할 일과 날씨를 읽습니다. 할 일 완료와 30분 집중 일정 등록은 화면에서 버튼을 누르면 아리아에 반영됩니다. Docker Desktop에서는 Mac의 아리아 API(8000)와 코덱스 조회 서비스(4327)에 연결합니다. 기존 수집 대시보드는 `오늘의 관측`에서 열 수 있습니다.

코덱스 사용 한도는 Mac에서 `node scripts/codex-usage.mjs`를 실행할 때 표시됩니다. 로컬 서비스는 공식 코덱스 App Server에서 두 프로필의 남은 비율과 갱신 시각을 읽습니다. 이 Mac에서는 `com.worldlens.codex-usage` LaunchAgent가 서비스를 실행합니다. 첫 번째 계정은 Mac의 기존 코덱스 로그인이고, 두 번째 계정은 다음 명령으로 별도 로그인할 수 있습니다.

```bash
mkdir -p -m 700 "$HOME/.config/world-lens/codex-2"
CODEX_HOME="$HOME/.config/world-lens/codex-2" codex login --device-auth
```

## 자동매매 실험실

`/trading`에서 **한국·미국 상장 증권 목록을 수집하고, 유동성과 당일 상승률로 선별한 후보의 실제 공개 시세·가격·거래량 이력으로 자동 모의매매**를 실행합니다. 전체 목록은 15분마다 갱신하고, ETF·거래정지 등 제외 조건을 적용한 뒤 시장별 최대 20개 후보와 기존 보유 종목을 상세 분석합니다. 60초 주기로 조건을 확인하고, 판단 이후 새로 관측한 시세에 비용 가정을 적용해 가상 자금을 정산합니다. 수신 시세·확정 일봉·통화별 계좌 손익 차트와 전체 목록 검색을 제공합니다. 각 판단의 수치·시각·출처와 체결 원장을 보존합니다. 공식 DART 중대 공시는 진입을 차단하고, 명시적으로 허용한 신뢰 언론의 최근 관련 보도는 자동매매 대신 사람 검토로 낮춥니다. 뉴스·공시는 매수 가중치로 사용하지 않으며 LLM 판단과 실전 주문도 연결하지 않았습니다. 공개 시세는 지연될 수 있고 전략의 수익성은 아직 검증하지 않았습니다. 이전 가상 시나리오 기록은 별도 보존합니다. 사용법과 검증 범위는 [`docs/paper-trading.md`](./docs/paper-trading.md), 전략별 통과·실패 조건과 체결 판단은 [`docs/trading-strategy-logic.md`](./docs/trading-strategy-logic.md)에 있습니다.

## 현재 연결된 데이터

- 기술: AWS What's New, GitHub Changelog, OpenAI News
- 세계·비즈니스: BBC World, BBC Business
- 보안: KISA 보안공지·취약점, CISA KEV
- 현장: COEX, SETEC 공식 행사 일정
- 시장·거시: ECB 기준 환율, U.S. Treasury Fiscal Data
- 설정 후 활성화: OpenDART 최근 공시, KRX 지수 확정값

본문·이미지·쿠키·원본 응답은 저장하지 않고 제목, 짧은 설명, 원문 URL, 게시·관측 시각 등 필요한 메타데이터만 저장합니다. OpenDART는 무료 공식 API 키를, KRX는 공식 인증키와 승인된 데이터셋 주소를 사용자가 발급·설정해야 하며, 설정 전에는 화면에 `설정 필요`로 표시됩니다.

## Docker로 실행

Docker Desktop을 켠 뒤 프로젝트 루트에서 실행합니다.

```bash
docker compose up --build -d
```

- 웹 화면: `http://localhost:3000`
- 수집 API 상태: `http://localhost:4010/health`
- 실제 스냅샷: `http://localhost:4010/v1/snapshot`

컨테이너 구성은 웹 앱, 수집 API, 주기 수집 Worker, PostgreSQL입니다. 데이터는 `observatory-data` Docker 볼륨에 남으며, 외부 서버에 배포하지 않습니다. Worker는 최초 실행 때 수집하고 이후 출처별 주기에 따라 갱신합니다. 웹 화면은 5분마다 새 스냅샷을 확인하며 수동 새로고침도 지원합니다. 고정 시각의 새벽 브리핑 생성은 아직 다음 단계입니다.

상태 확인과 종료:

```bash
docker compose ps
docker compose down
```

OpenDART 또는 KRX를 연결하려면 [`.env.example`](./.env.example)을 복사해 로컬 `.env`를 만들고 발급받은 값을 넣은 뒤 컨테이너를 다시 시작합니다. 키는 브라우저 응답과 Git에 노출하지 않습니다.

## 개발 검증

```bash
npm exec -- tsc --noEmit --incremental false
cd services/intelligence
npm test
# DATABASE_URL과 격리된 테스트 DB가 준비된 환경에서만 실행
PAPER_POSTGRES_TEST=1 npm run test:postgres
```

## 원칙

- 기사보다 변화를 다룬다.
- 확인된 사실, 출처의 주장, 직접 관찰, AI 추론, 나의 가설을 구분한다.
- 온라인에서 끝내지 않고 현장과 작은 실험으로 이어진다.
- 개인화하되 반대 증거와 낯선 영역을 계속 보여준다.
- 투자 결론을 대신 내리지 않는다.
- 중요한 변화가 없으면 없다고 말한다.
- 무한 스크롤 대신 관측을 끝낼 수 있게 한다.

상세 문서는 [`docs/`](./docs)에서 확인할 수 있습니다.
