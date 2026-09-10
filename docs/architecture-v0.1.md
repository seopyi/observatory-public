# 기술 설계 v0.1

## 설계 방향

처음에는 한 저장소와 한 서버에서 운영 가능한 모듈형 구조로 시작한다. 시스템 규모가 실제로 요구하기 전까지 Redis, Kafka, Neo4j, Kubernetes를 도입하지 않는다.

```text
Web working surface
        ↕
Application API
        ↕
PostgreSQL / search
        ↑
Scheduler & Worker
        ↑
API / RSS / permitted HTML adapters
```

현재 1단계 프로토타입은 React 기반 Sites 앱에서 대표 데이터로 제품 경험을 검증한다. 화면 스냅샷과 사용자 행동 검증은 같은 런타임의 API 경로를 통하며, 개인 기록은 현재 기기의 브라우저 저장소에 보존한다. Docker Compose로 이 전체 런타임을 실행할 수 있다. 자동 수집 단계부터 API 서버·작업 프로세스와 PostgreSQL을 분리해 추가한다.

## 목표 구조

```text
apps/web       관측 화면과 모바일 현장 기록
apps/server    API, 인증, 도메인 규칙
apps/worker    수집, 변경 감지, 브리핑 생성
packages/domain
packages/adapters
packages/ai
```

- 언어: TypeScript
- 웹: React / Next 호환 구조
- 서버: NestJS
- 데이터: PostgreSQL, JSONB, Full Text Search
- 의미 검색: 데이터가 충분히 쌓인 뒤 pgvector
- 작업 예약: 초기에는 PostgreSQL 기반 큐
- 로컬 실행: Docker Compose
- 운영: 항상 켜진 소형 서버에 비공개 배포

## 수집 파이프라인

```text
Source Registry
→ Fetch Run
→ Raw Snapshot
→ Normalize
→ Hash & Revision Diff
→ Deduplicate / Story Cluster
→ Claim & Entity Extraction
→ Signal / Theme Candidate
→ Morning Brief
```

각 작업은 재실행해도 중복 결과를 만들지 않아야 하며, 출처별 재시도·속도 제한·파서 버전·마지막 정상 수집 시각을 기록한다.

## 핵심 데이터

- `Source`, `FetchRun`, `RawSnapshot`
- `Evidence`, `Claim`, `Entity`, `Relationship`
- `ChangeEvent`, `Signal`, `Theme`
- `Hypothesis`, `HypothesisRevision`
- `Event`, `EventRevision`, `FieldVisit`, `FieldNote`
- `Instrument`, `MarketBar`, `FundamentalFact`
- `Brief`, `Feedback`, `Review`

시간은 최소한 사건 발생, 게시, 수집, 마지막 검증 시각으로 나눈다.

## AI 경계

- 날짜, 숫자, 중복, 변경 비교는 규칙과 파서가 우선한다.
- AI는 구조화 추출, 요약, 연결 후보, 반대 증거, 추가 질문 생성에 사용한다.
- 근거 Evidence가 없는 AI 결과는 핵심 화면에 노출하지 않는다.
- 원문은 불신 입력으로 취급하고 출력 스키마를 검증한다.
- 사진, 음성, 연락처, 자산 기록은 외부 AI 전송 기본값을 `꺼짐`으로 둔다.
