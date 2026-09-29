# 다른 기기로 옮기기 (윈도우 → 맥미니)

작성 2026-09-18, 전면 개정 2026-09-29.

목표는 맥미니에서 **24시간 끊기지 않고** 돌리는 것이다. 윈도우에서는 9/20 이후 가동률이 84%였고, 9/28 23:12부터 9/29 18:29까지 19시간 동안 멈춰서 국내장 하루를 통째로 놓쳤다.

옮겨야 하는 것은 **코드**, **데이터베이스**, **`.env`** 세 가지다. 데이터베이스는 프로젝트 폴더가 아니라 Docker 볼륨(`my-website_observatory-data`)에 있어서 폴더를 복사해도 따라오지 않는다.

## 가장 중요한 규칙: 두 대를 동시에 켜지 않는다

두 기기가 동시에 돌면 같은 KIS 모의계좌에 주문·조회를 두 번 보내고, 같은 원장을 두 군데서 따로 쓴다. 계좌 대사가 어긋나 비상정지가 걸리고, 어느 원장이 맞는지 알 수 없게 된다. **윈도우를 완전히 멈춘 뒤 덤프를 뜨고, 그 덤프로 맥을 켠다.**

## 무엇이 복원 가능하고 무엇이 아닌가 (2026-09-29, 전체 2.9GB)

| 데이터 | 크기 | 다시 만들 수 있나 |
| --- | --- | --- |
| `market_daily_bars` | 1.66 GB | 가능. Yahoo 백필(약 7시간) |
| `krx_daily_bars` | 906 MB | 가능하지만 느리다. `krx-backfill.mjs`, `KRX_AUTH_KEY` 필요 |
| `paper_trading_events` / `_sessions` / `_orders` / `_commands` | 약 165 MB | **불가능.** 모의계좌 원장, 판단 기록, KIS 대사·일별 순자산 |
| `market_listing_status` | 44 MB | **불가능.** 그날의 상장·관리종목·거래정지 상태 |
| `dart_disclosures` | 111 MB | 가능. `dart-backfill.mjs`(약 7,600회 요청) |
| `research_daily_prices` | 12 MB | 가능. 워커가 켜지면 1분 안에 다시 받는다 |
| `intelligence_*`, 진행 상태 테이블 | 약 20 MB | 대부분 가능 |

크기는 일봉이 대부분이지만, 옮겨야 하는 진짜 이유는 굵게 표시한 두 줄이다. 그래서 백필을 다시 돌리지 않고 덤프를 뜬다.

## 0. 미리 해 둘 것 (옮기는 날 전)

**맥미니 24시간 설정.** 이게 빠지면 기계만 바뀌고 같은 사고가 반복된다.

1. Docker Desktop 설치(Apple Silicon용). 설정 → General → **Start Docker Desktop when you sign in** 켜기. Resources → Memory 6GB 이상(공시 연구 스크립트를 최대 6GB 힙으로 돌린다).
2. 시스템 설정 → 에너지:
   - **디스플레이가 꺼져 있을 때 자동으로 잠자기 방지** 켜기
   - **정전 후 자동으로 시동** 켜기
   - **네트워크 접근으로 깨우기** 켜기
3. 터미널에서 같은 설정을 한 번 더 고정한다.
   ```bash
   sudo pmset -a sleep 0 disksleep 0 autorestart 1 womp 1
   pmset -g   # sleep 0, autorestart 1 확인
   ```
4. 시스템 설정 → 사용자 및 그룹 → **자동 로그인**을 이 계정으로 설정. Docker Desktop은 로그인해야 켜진다.
   - **FileVault가 켜져 있으면 자동 로그인을 쓸 수 없다.** 정전 뒤 재부팅되면 잠금 화면에서 멈추고 Docker가 뜨지 않는다. FileVault를 끌지(도난 시 디스크 보호가 없어짐), 켜 둔 채 정전 뒤에는 직접 잠금을 풀지 정해야 한다. 계획된 재시작은 `sudo fdesetup authrestart`로 잠금 없이 한 번 재부팅할 수 있다.
5. 시스템 설정 → 일반 → 소프트웨어 업데이트 → 자동 업데이트에서 **macOS 업데이트 설치 끄기**. 보안 응답만 켜 둔다. 자동 업데이트 재시작이 장중에 걸리면 그날을 놓친다.
6. 원격으로 화면을 볼 계획이면 Tailscale 같은 사설망을 쓴다. 포트는 `127.0.0.1`에만 열려 있고, 이걸 `0.0.0.0`으로 바꿔 인터넷에 여는 건 하지 않는다.

**코드는 GitHub에 올라가 있어야 한다.** 원격은 `https://github.com/seopyi/MY-Website.git`(비공개)이다. 윈도우에서 `git status`가 깨끗하고 `git log origin/main`이 로컬과 같은지 확인한다.

**`.env`를 안전하게 옮길 방법을 정한다.** `.env`에는 실제 비밀값이 있다: `DART_API_KEY`, `KRX_AUTH_KEY`, `KIS_PAPER_APP_KEY`, `KIS_PAPER_APP_SECRET`, `KIS_PAPER_ACCOUNT`. Git, 메신저, 이메일, 채팅으로 보내지 않는다. USB나 AirDrop으로 옮기고 옮긴 뒤 중간 복사본을 지운다.

## 1. 옮기는 날 — 장이 닫힌 시간에

국내장 09:00~15:30, 미국장은 한국시간 22:30~05:00(미국 서머타임 해제 뒤 23:30~06:00)이다. 주말이 가장 안전하다. 원장은 멈춘 시간을 스스로 중단 기록으로 남기므로, 이전 시간도 운영 기록에 적는다.

### 윈도우: 멈추고 덤프

```bash
docker compose stop intelligence-api intelligence-worker observatory   # postgres만 남긴다
mkdir -p ../observatory-backup
docker compose exec -T postgres pg_dump -U observatory -d observatory \
  --format=custom --compress=9 > ../observatory-backup/observatory-final.dump
docker compose exec -T postgres pg_restore --list /dev/stdin \
  < ../observatory-backup/observatory-final.dump | grep -c "TABLE DATA"   # 19 이상
docker compose stop postgres
```

덤프를 뜨는 방향(컨테이너 → 파일)은 Git Bash에서도 정상이다. 반대 방향(파일 → 컨테이너)은 Git Bash가 바이너리 입력을 깨뜨려 `did not find magic string`이 나므로, 윈도우에서 복원할 일이 생기면 아래의 `docker cp` 방식을 쓴다.

윈도우 Docker Desktop의 **로그인 시 자동 시작을 끈다.** 켜 두면 윈도우를 켜는 순간 두 번째 기기가 살아난다.

### 맥: 복원하고 켜기

```bash
git clone https://github.com/seopyi/MY-Website.git My-website && cd My-website
cp /옮겨온/경로/.env .

docker compose up -d postgres
docker cp ../observatory-backup/observatory-final.dump my-website-postgres-1:/tmp/final.dump
docker compose exec -T postgres pg_restore -U observatory -d observatory \
  --clean --if-exists --no-owner /tmp/final.dump
docker compose exec -T postgres rm /tmp/final.dump

docker compose up -d --build
```

`--clean --if-exists`는 복원 전에 같은 이름의 객체를 지운다. **내용이 있는 데이터베이스에는 쓰지 않는다.**

## 2. 옮긴 뒤 확인

```bash
docker compose ps                                   # 네 컨테이너 Up, api·observatory healthy
docker compose exec -T postgres psql -U observatory -d observatory -Atc \
  "select relname, n_live_tup from pg_stat_user_tables order by 1"   # 윈도우 값과 대조
curl -s http://127.0.0.1:4010/v1/trading | head -c 300               # tick이 오르는지
```

- 화면 `http://localhost:3000/portfolio`에서 KIS 연결·양 계좌 대사 `matched`를 확인한다. 재시작 직후 KIS 통신이 한 번 끊겨 비상정지가 걸린 적이 있다(9/29). 걸리면 대사가 일치하는지 본 뒤 해제한다.
- `http://localhost:3000/allocation`에서 배분 계좌가 뜨는지 본다. 워커가 켜지고 1분 안에 ETF·환율 가격을 다시 받는다.
- 로그에 `opendart-disclosures:success`가 5분마다 찍히는지 본다.
- **맥을 한 번 재부팅**해서, 아무것도 누르지 않아도 네 컨테이너가 다시 뜨는지 확인한다. 이게 이전의 목적이다.

## 주의

- `docker compose down -v`의 `-v`는 볼륨을 **지운다.** 데이터베이스가 사라진다. Docker Desktop의 "Reset to factory defaults"도 마찬가지다.
- 윈도우 쪽 볼륨과 덤프는 맥에서 일주일 이상 정상 운영을 확인하기 전까지 지우지 않는다.
- 2026-09-29 전까지는 OpenDART 수집기가 워커 시작 날짜에 고정돼 있어서, 워커를 오래 켜 두면 새 공시를 받지 못했다. 고쳐졌지만, 소스 등록(`sourceRegistry()`) 쪽에 시작 시점에 고정되는 날짜가 다시 생기지 않았는지 이전 전에 한 번 더 본다.
