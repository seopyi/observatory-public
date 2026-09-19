# 다른 기기로 옮기기 (윈도우 → 맥미니)

작성 2026-09-18.

옮겨야 하는 것은 **코드**와 **데이터베이스** 두 가지다. 프로젝트 폴더를 복사해도 데이터베이스는 따라오지 않는다. Docker 이름 있는 볼륨(`my-website_observatory-data`)에 들어 있고, 그 볼륨은 Docker Desktop의 리눅스 VM 안에 있지 윈도우 경로에 있지 않다.

## 무엇이 복원 가능하고 무엇이 아닌가

| 데이터 | 크기 | 다시 만들 수 있나 |
| --- | --- | --- |
| `market_daily_bars` | 약 1.25 GB | **가능.** 백필을 다시 돌리면 된다 (약 7시간, 무료) |
| `market_listing_status` | 약 5 MB | **불가능.** 그날의 상장·관리종목·거래정지 상태는 지나가면 복원할 수 없다 |
| `paper_trading_sessions` / `_orders` / `_events` | 약 20 MB | **불가능.** 모의계좌 원장과 판단 기록 |
| `market_history_backfill` | 약 7 MB | 가능 (진행 상태일 뿐) |
| `intelligence_*` | 약 10 MB | 가능 (수집기가 다시 채운다) |

크기는 일봉이 대부분이지만, **옮겨야 하는 진짜 이유는 뒤의 두 줄**이다. 그래서 백필을 다시 돌리는 대신 덤프를 뜬다.

## 1. 백필이 끝난 뒤 덤프

진행 중에 떠도 되지만(MVCC 스냅샷이라 일관성은 보장된다) 그 시점 이후 행은 빠진다. 끝나고 뜨는 편이 단순하다.

```bash
docker compose run --rm backfill --status     # pending 0 확인

mkdir -p ../observatory-backup
docker compose exec -T postgres pg_dump -U observatory -d observatory \
  --format=custom --compress=9 > ../observatory-backup/observatory-$(date +%Y%m%d).dump
```

`--format=custom` 은 복원 시 테이블 선택이 가능하고 압축이 들어간다. 저장소 밖(`../observatory-backup/`)에 두는 이유는 실수로 커밋되지 않게 하기 위해서다. `.gitignore` 에도 `*.dump` 를 넣어 두었다.

덤프가 정상인지 확인:

```bash
docker compose exec -T postgres pg_restore --list /dev/stdin < ../observatory-backup/observatory-YYYYMMDD.dump | head
```

## 2. 코드

매매 시스템 전체가 오래 미추적 상태였다. 옮기기 전에 반드시 커밋하고 원격 저장소에 올린다.

```bash
git add -A
git commit -m "..."
git remote add origin <저장소 주소>
git push -u origin main
```

`.env` 는 `.gitignore` 대상이므로 따로 복사한다. 현재 비밀값은 들어 있지 않고 `DART_API_KEY` / `KRX_AUTH_KEY` 는 비어 있어도 매매는 정상 동작한다.

## 3. 맥미니에서 복원

Apple Silicon에서도 그대로 동작한다. `postgres:16-alpine` 과 `node:22-alpine` 모두 arm64 이미지가 있다.

```bash
git clone <저장소 주소> && cd My-website
cp /경로/.env .                      # 윈도우에서 복사해 둔 것

docker compose up -d postgres        # 빈 데이터베이스가 먼저 떠야 한다
docker compose exec -T postgres pg_restore -U observatory -d observatory \
  --clean --if-exists < ../observatory-backup/observatory-YYYYMMDD.dump

docker compose up -d                 # 나머지 서비스
docker compose run --rm backfill --status   # 행 수가 윈도우와 같은지 대조
```

`--clean --if-exists` 는 복원 전에 같은 이름의 객체를 지운다. **내용이 있는 데이터베이스에는 쓰지 말 것.**

## 4. 옮긴 뒤 확인

```bash
docker compose run --rm backfill --status            # 일봉·백필·상장 기록
docker compose run --rm backtest --from 2024-01-02 --to 2026-09-15
```

백테스트 결과가 윈도우에서 돌린 것과 같아야 한다. 다르면 데이터가 온전히 넘어오지 않은 것이다.

## 주의

- `docker compose down -v` 의 `-v` 는 볼륨을 **지운다.** 데이터베이스가 사라진다.
- Docker Desktop의 "Reset to factory defaults" 도 마찬가지다.
- 옮긴 뒤 윈도우 쪽 볼륨은 복원을 검증하기 전까지 지우지 않는다.
