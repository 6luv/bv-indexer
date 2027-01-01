# BV Indexer

이더리움 지갑 하나가 주고받은 ERC-20 전송을 블록에서 읽어 PostgreSQL에 저장하고, API와 대시보드로 보여 주는 인덱서입니다.

**https://indexer.6luv.dev** 에서 써 볼 수 있습니다. 수집하려면 자기 Infura API 키가 필요합니다.

![지갑의 전송 기록을 IN과 OUT으로 보여 주는 대시보드](docs/dashboard.png)

## 주요 기능

- **과거 수집 (Backfill):** 정한 블록 범위에서 아직 읽지 않은 구간만 골라 읽습니다. 지갑마다 읽은 구간을 따로 저장하므로 범위가 겹치거나 순서가 바뀌어도 빠지지 않습니다.
- **새 블록 확인 (Forwardfill):** 새 블록이 생길 때마다 이어서 읽습니다. 서버를 다시 켜면 마지막으로 읽은 다음 블록부터 시작합니다.
- **재구성 처리:** 저장한 블록 해시가 체인과 달라지면 갈라진 지점까지 되돌리고 다시 읽습니다.
- **연결 복구:** RPC 하나가 요청을 제한하면 다음 주소로 넘어갑니다. 모두 끊기면 1초부터 최대 60초까지 간격을 늘려 다시 시도합니다.
- **정확한 금액:** `uint256` 값을 `Decimal(78, 0)`으로 저장하고 API에서는 문자열로 보냅니다.
- **조회:** 지갑, 토큰, IN/OUT, 블록 범위로 거르고 최신순으로 나눠 받습니다.

ETH 전송과 NFT는 모으지 않습니다.

## 기술 스택

| 부분 | 기술 |
| --- | --- |
| 서버 | Node.js, TypeScript, NestJS, viem |
| DB | PostgreSQL, Prisma |
| 대시보드 | React, Vite |
| 테스트 | Jest, Playwright |
| 배포 | Vercel, Neon |

## 실행 방법

Node.js 22.12 이상과 PostgreSQL이 필요합니다. PostgreSQL이 없다면 Docker로 띄울 수 있습니다.

### 1. 설치

```shell
npm install
cp .env.example .env
```

`.env.example`에는 공개 RPC 주소가 들어 있어 API 키 없이 바로 실행할 수 있습니다. 자기 Infura 키를 쓰려면 `RPC_URL`을 비우고 `INFURA_API_KEY`를 넣습니다.

| 이름 | 설명 |
| --- | --- |
| `DATABASE_URL` | PostgreSQL 주소 |
| `INFURA_API_KEY` | `RPC_URL`이 비어 있을 때 쓸 Infura API 키 |
| `RPC_URL` | 메인넷 RPC 주소. 쉼표로 여러 개를 넣으면 앞에서부터 쓰고, 막히면 다음 주소로 넘어감 |
| `VISITOR_MODE` | 공개 서버에서만 `true`. 방문자가 넣은 Infura 키로 수집 |
| `HOST`, `PORT` | 서버 주소. 기본값은 `127.0.0.1:3001` |

### 2. DB 준비

```shell
docker compose up -d db
npx prisma migrate deploy
```

### 3. 서버 실행

```shell
npm run dev
curl http://127.0.0.1:3001/api/indexer/status
```

### 4. 대시보드 실행

서버를 켜 둔 채 새 터미널에서 실행하고, http://127.0.0.1:5173 을 엽니다.

```shell
cd dashboard
npm install
npm run dev
```

지갑 주소와 블록 범위를 넣으면 수집을 시작합니다. API 문서는 http://127.0.0.1:3001/docs 에 있습니다.

### 5. 테스트

```shell
npm test
```

통합 테스트는 DB의 내용을 지우므로 이름이 `_test`로 끝나는 DB에서만 실행됩니다.

```shell
cp .env.test.example .env.test
docker compose up -d db-test
npm run test:integration
```

화면 테스트도 같은 테스트 DB를 쓰므로 통합 테스트와 동시에 실행하지 않습니다.

```shell
cd dashboard
npx playwright install chromium
npm run test:e2e
```

## 동작 방식

```text
대시보드 (React)
   │ 3초마다 상태 확인
API 서버 (NestJS)
   ├─ 과거 수집: 안 읽은 구간을 묶음 3개씩
   ├─ 새 블록 확인: 한 블록씩, 앞 블록 해시 비교
   └─ 저장: 전송 기록과 읽은 구간을 트랜잭션 하나로
   │
PostgreSQL            이더리움 RPC (viem)
```

1. 지갑이 보낸 전송과 받은 전송을 RPC에서 나눠 받고, 겹치는 것은 하나로 합칩니다.
2. `Transfer(address,address,uint256)` 로그를 해석합니다.
3. 전송 기록, 트랜잭션, 읽은 구간, 작업 진행을 한 번에 저장합니다. 중간에 실패하면 모두 취소됩니다.
4. 토큰 이름과 소수 자릿수는 따로 읽어 저장합니다.

과거 수집은 확정된(finalized) 블록까지만 읽습니다. 그 뒤의 블록은 바뀔 수 있어서 새 블록 확인에서만 읽습니다.

### 공개 서버

Vercel 함수는 요청이 끝나면 멈추므로, 대시보드가 열려 있는 동안 브라우저가 수집을 약 15초씩 이어서 요청합니다(`POST /api/indexer/jobs/:id/run`).

- 방문자가 넣은 Infura 키는 브라우저 탭에만 두고, 서버는 저장하지 않습니다.
- 작업과 지갑은 방문자마다 따로 보이고, 다른 방문자의 작업은 중지할 수 없습니다.
- 과거 수집은 한 번에 10,000블록까지 읽습니다.

배포는 `npm run build:vercel`이 대시보드와 API를 묶고 DB 마이그레이션을 실행합니다.

### DB 표

| 표 | 내용 |
| --- | --- |
| `sync_jobs` | 작업 종류, 지갑, 상태, 마지막으로 읽은 블록 |
| `indexed_ranges` | 지갑별로 읽은 블록 구간 |
| `recent_blocks` | 재구성을 찾는 데 쓰는 최근 블록 해시 |
| `transactions` | 전송이 들어 있는 트랜잭션 |
| `transfer_events` | ERC-20 전송 기록 |
| `tokens` | 토큰 이름, 심볼, 소수 자릿수 |

## 프로젝트 구조

```text
src
├── sync                  # 작업 시작·중지·재시도, 읽을 구간 계산, 재구성 처리
├── transfer-indexing     # 로그를 읽고 해석해서 저장
├── transfer-query        # 저장한 전송과 지갑 조회
├── token                 # 토큰 이름과 소수 자릿수
├── shared                # DB, RPC, 오류 응답
├── tests                 # 단위, DB 통합, 서버 전체 테스트
└── main.ts               # 서버 시작점
dashboard                 # 대시보드와 화면 테스트
prisma                    # DB 스키마와 마이그레이션
```

모듈은 `domain`(규칙), `application`(실행 흐름), `infrastructure`(DB와 RPC), `entry-point`(API)로 나눕니다. 필요 없는 층은 두지 않습니다.

## API

서버를 켜면 http://127.0.0.1:3001/docs 에서 요청과 응답을 모두 볼 수 있습니다.

| 요청 | 하는 일 |
| --- | --- |
| `POST /api/indexer/backfill` | 과거 수집 시작 |
| `POST /api/indexer/forwardfill` | 새 블록 확인 시작 |
| `GET /api/indexer/jobs` | 최근 작업과 진행 상황 |
| `POST /api/indexer/jobs/:id/run` | 공개 서버에서 작업을 약 15초 실행 |
| `POST /api/indexer/jobs/:id/stop` | 작업 중지 |
| `GET /api/indexer/status` | RPC 연결, 최신 블록, 저장된 개수 |
| `GET /api/wallets` | 수집한 지갑과 읽은 구간 |
| `GET /api/transfers` | 전송 기록 |
| `GET /api/transfers/blocks` | 블록별 IN·OUT 전송 수. 한 번에 최대 2,000블록 |

### 수집 시작

```shell
curl -X POST http://127.0.0.1:3001/api/indexer/backfill \
  -H 'content-type: application/json' \
  -d '{"targetWalletAddress":"0xd94e5264cb3af8b9255fff5af6cb89ade2f29e04","startBlock":26750579,"endBlock":26751578}'
```

`batchSize`(기본 100)로 한 번에 읽을 블록 수를 정할 수 있습니다. 새 블록 확인에서는 `targetWalletAddress`와 `pollingIntervalMs`(기본 3000)만 받습니다.

### 전송 조회

```shell
curl 'http://127.0.0.1:3001/api/transfers?wallet=0xd94e5264cb3af8b9255fff5af6cb89ade2f29e04&direction=received&limit=1'
```

```json
{
  "items": [
    {
      "transactionHash": "0xa5becbb5a2802d88c866270293396d566991401917e902eb482e97b8aa4c83c3",
      "logIndex": 997,
      "fromAddress": "0x6ff3f00f7e8ad01f5bb321223c9be2a95f83e11f",
      "toAddress": "0xd94e5264cb3af8b9255fff5af6cb89ade2f29e04",
      "value": "3257622",
      "token": {
        "address": "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        "name": "USD Coin",
        "symbol": "USDC",
        "decimals": 6
      },
      "blockNumber": 26751513,
      "timestamp": "2026-12-31T16:40:35.000Z",
      "direction": "RECEIVED"
    }
  ],
  "nextCursor": "26751513:997"
}
```

| 값 | 설명 |
| --- | --- |
| `wallet` | 지갑 주소 (필수) |
| `token` | 토큰 컨트랙트 주소 |
| `direction` | `all`, `sent`(OUT), `received`(IN) |
| `fromBlock`, `toBlock` | 블록 범위 |
| `limit` | 한 번에 받을 개수. 기본 50, 최대 100 |
| `cursor` | 앞 응답의 `nextCursor`. 다음 기록을 이어서 받음 |

### 오류

| 상태 코드 | 뜻 |
| --- | --- |
| 400 | 값이 잘못됨. `field`에 어떤 값인지 표시 |
| 404 | 없는 작업 |
| 409 | 같은 지갑의 같은 작업이 이미 실행 중이거나, 멈출 작업이 실행 중이 아님 |
| 503 | 이더리움이나 DB에 연결할 수 없음 |

## 정확도 확인

메인넷 지갑 2개를 1,000블록(26,750,579 ~ 26,751,578)씩 읽고, 수집에 쓰지 않은 다른 RPC의 로그와 비교했습니다. 블록, 토큰, 주소, 금액이 모두 같았습니다.

| 지갑 | 저장한 전송 | 빠짐 | 더 있음 | 값이 다름 |
| --- | --- | --- | --- | --- |
| `0x0377…dc72` | 1,676 | 0 | 0 | 0 |
| `0xd94e…9e04` | 78 | 0 | 0 | 0 |

`0xd94e…9e04`는 Etherscan에 나온 78건과도 비교했고 모두 있었습니다.
