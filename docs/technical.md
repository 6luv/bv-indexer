# BV Indexer 기술 문서

## 동작 방식

![구조](../assets/readme/architecture.svg)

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

## 해결한 문제

### 지갑을 바꾸면 기록이 빠지던 문제

마지막으로 읽은 블록 번호 하나를 모든 지갑이 함께 썼습니다. 지갑 A로 읽은 범위를 지갑 B로 요청하면 이미 읽은 것으로 보고 건너뛰었습니다. 번호 대신 지갑별로 읽은 구간을 저장하고, 요청한 범위에서 안 읽은 곳만 골라 읽게 했습니다.

### 큰 금액에서 수집이 멈추던 문제

토큰 수량은 `uint256`인데 DB 칸은 `BigInt`여서, 18자리 토큰 10개만 보내도 저장하지 못했습니다. 칸을 `Decimal(78, 0)`으로 바꾸고 API에서는 문자열로 보냅니다. 이제 `uint256` 최댓값도 그대로 저장됩니다.

### 저장이 반만 되던 문제

트랜잭션, 전송 기록, 진행 위치를 따로 저장해서 중간에 실패하면 일부만 남았습니다. 세 가지를 DB 트랜잭션 하나로 묶어, 실패하면 모두 취소되고 그 구간만 다시 읽습니다.

### 연결이 끊기면 그대로 멈추던 문제

RPC가 약 6초만 끊겨도 수집이 끝났고, 서버를 다시 켜도 이어 가지 않았습니다. 간격을 늘려 가며 다시 시도하고, 실행 중인 작업을 DB에 저장해 서버가 켜질 때 남은 블록부터 읽게 했습니다. Sepolia에서 연결을 60초 끊고 서버도 껐다 켰을 때 빠진 블록이 없었습니다.

### 블록이 바뀌어도 옛 기록이 남던 문제

체인 재구성이 일어나면 이미 저장한 블록이 다른 블록으로 바뀔 수 있습니다. 최근 128개 블록의 해시를 저장해 새 블록이 이어지는지 비교하고, 다르면 갈라진 지점부터 지우고 다시 읽습니다. 가짜 RPC로 재구성을 만들어 확인했습니다.

### 무료 RPC가 요청을 막던 문제

메인넷에서는 RPC 하나로 1,000블록을 읽는 데 4분이 넘게 걸렸습니다. 주소를 여러 개 넣고 막히면 다음 주소로 넘어가게 해, 같은 범위를 7초에 읽었습니다.

### Vercel에서는 수집을 오래 실행할 수 없는 문제

수집은 몇 분씩 이어지는데 Vercel 함수는 요청이 끝나면 멈춥니다. 수집을 약 15초씩 나누고, 대시보드가 열려 있는 동안 브라우저가 이어서 요청하게 했습니다.

### 틀린 Infura 키를 알아채지 못하던 문제

Infura는 여러 요청을 묶어 보내면 키가 틀려도 200으로 답합니다. 수집하기 전에 묶지 않은 요청 하나로 키를 먼저 확인해, 틀리면 키 입력 칸 아래에 이유를 보여 줍니다.

## DB 표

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

서버를 켜면 http://127.0.0.1:3001/docs 또는 https://indexer.6luv.dev/docs 에서 요청과 응답을 모두 볼 수 있습니다.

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
