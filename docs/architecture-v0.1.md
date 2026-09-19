# 기술 설계 v0.1

## 설계 방향

한 저장소와 로컬 Docker Compose에서 운영 가능한 모듈형 구조로 시작한다. 시스템 규모가 실제로 요구하기 전까지 Redis, Kafka, Neo4j, Kubernetes를 도입하지 않는다.

```text
Browser
   ↕ http://localhost:3000
React web + /api proxy
   ↕ internal HTTP
Intelligence API
   ↕
PostgreSQL ← periodic Intelligence Worker
                    ↑
        API / RSS / permitted HTML adapters
```

현재 React 웹, Node.js 수집 API, 주기 수집 Worker, PostgreSQL을 각각 Docker 서비스로 실행한다. 웹의 `/api/dashboard`와 `/api/health`는 내부 수집 API를 호출하고, `/api/actions`는 허용된 사용자 행동을 검증한 뒤 PostgreSQL에 기록한다. 수집 API가 중단되면 화면은 대표 데이터를 대신 보여주지 않고 명시적인 오프라인 상태를 반환한다. 개인 UI 상태는 브라우저 저장소에도 남는다.

## 현재 저장소 구조

```text
app/                              화면과 웹 API 경로
components/observatory/           Today, World, Market, Field, Journal UI
lib/                              화면 모델과 수집 스냅샷 변환
services/intelligence/server.mjs  상태·스냅샷·행동 API
services/intelligence/worker.mjs  출처별 주기 수집
services/intelligence/src/        Source Registry, Adapter, 저장 규칙
services/intelligence/schema.sql  PostgreSQL 스키마
```

- 웹: TypeScript, React, vinext/Vite
- 수집 서버·Worker: Node.js 22 ESM
- 데이터: PostgreSQL 16, JSONB
- 수집 예약: Source Registry의 `next_poll_at`을 확인하는 Worker 폴링
- 로컬 실행: Docker Compose
- 운영: 개인 PC에서 Docker Compose로 실행
- 후속 후보: 데이터가 충분히 쌓인 뒤 Full Text Search와 pgvector

## 수집 파이프라인

```text
Source Registry
→ Due Source 선택
→ 조건부 요청 / 제한된 재시도
→ Normalize
→ Fingerprint
→ PostgreSQL upsert
→ Snapshot API
→ 규칙 기반 Signal / Theme 화면 모델
```

각 작업은 재실행해도 중복 결과를 만들지 않도록 항목·행사 fingerprint와 지표 복합 키를 사용한다. 출처별 수집 주기, 조건부 요청 헤더, 재시도, 실패 횟수 기반 지연, 파서 버전, 마지막 정상·실패 시각을 기록한다. 한 Adapter가 실패해도 나머지 출처 수집은 계속된다.

## 현재 핵심 데이터

- `intelligence_sources`: 출처 정책, 주기, 활성화, 성공·실패 상태
- `intelligence_items`: 기사·공시·보안·기술 변경 메타데이터
- `intelligence_events`: 행사명, 장소, 기간, 원문
- `intelligence_metrics`: 기준일이 있는 환율·거시·시장 값
- `intelligence_poll_runs`: 출처별 실행 결과와 오류
- `intelligence_actions`: 화면에서 전달된 사용자 행동 영수증

기사 본문, 이미지, 쿠키, 원본 응답은 저장하지 않는다. 현재는 게시·관측·최초 발견·마지막 발견·변경 시각을 분리하며, 상세 revision과 story cluster는 다음 단계에서 추가한다.

## AI 경계

현재 실데이터 경로에는 유료 LLM 호출이 없다. 카테고리와 화면 우선순위는 재현 가능한 규칙으로 만들고, 구조적 Theme는 관찰 프레임으로만 제시한다.

향후 AI를 연결할 때는 다음 경계를 적용한다.

- 날짜, 숫자, 중복, 변경 비교는 규칙과 파서가 우선한다.
- AI는 구조화 추출, 요약, 연결 후보, 반대 증거, 추가 질문 생성에 사용한다.
- 근거 Evidence가 없는 AI 결과는 핵심 화면에 노출하지 않는다.
- 원문은 불신 입력으로 취급하고 출력 스키마를 검증한다.
- 사진, 음성, 연락처, 자산 기록은 외부 AI 전송 기본값을 `꺼짐`으로 둔다.
