# BV Indexer

[![BV Indexer. 이더리움 지갑의 토큰 전송을 모아 보여 주는 인덱서](assets/readme/hero.png)](https://indexer.6luv.dev)

<p align="center"><b>지갑 주소 하나로, 주고받은 토큰을 블록에서 직접 찾아 모읍니다</b></p>

[![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![viem](https://img.shields.io/badge/viem-2-1E1E20?logo=viem&logoColor=white)](package.json)
[![Prisma](https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma&logoColor=white)](prisma/schema.prisma)
[![Neon](https://img.shields.io/badge/Neon-PostgreSQL-4169E1?logo=postgresql&logoColor=white)](docs/technical.md#db-표)
[![React](https://img.shields.io/badge/React-19-087EA4?logo=react&logoColor=white)](dashboard/package.json)
[![Vercel](https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white)](vercel.json)
[![Swagger](https://img.shields.io/badge/API-Swagger-85EA2D?logo=swagger&logoColor=black)](https://indexer.6luv.dev/docs)

## 소개

BV Indexer는 이더리움 지갑 하나가 주고받은 ERC-20 토큰 전송을 모아 보여 주는 인덱서입니다.

블록체인의 기록은 모두 공개되어 있지만, 지갑별로 정리되어 있지는 않습니다. 한 지갑의 전송만 보려면 많은 블록에서 관련된 로그를 찾아 해석해야 합니다. BV Indexer는 이 과정을 대신합니다. 지갑 주소와 블록 범위를 넣으면 전송을 읽어 DB에 저장하고, 토큰 이름과 금액을 사람이 읽을 수 있게 보여 줍니다.

이 저장소에는 블록을 읽고 저장하는 NestJS 서버, 결과를 조회하는 API, React로 만든 대시보드가 들어 있습니다. 이더리움 메인넷의 실제 기록을 읽기만 하므로 지갑을 연결하거나 가스비를 낼 필요가 없습니다.

## 기능

![수집 시작, 작업 상황, 블록별 흐름, 전송 기록의 실제 화면](assets/readme/showcase.png)

### 수집 시작

두 가지 방법으로 모읍니다.

| 방법 | 하는 일 | 알맞은 때 |
| :--- | :--- | :--- |
| **과거 수집** | 정한 블록 범위에서 아직 읽지 않은 곳만 읽습니다. | 지난 기록을 볼 때 |
| **새 블록 확인** | 새 블록이 생길 때마다 이어서 읽습니다. | 지금부터 계속 지켜볼 때 |

### 작업 상황

지갑마다 어디까지 읽었는지 보여 주고, 원하면 멈출 수 있습니다. 멈춘 범위를 다시 요청하면 남은 블록만 읽습니다.

### 블록별 흐름

어느 블록에서 토큰이 많이 들어오고(IN) 나갔는지(OUT) 막대로 보여 줍니다.

### 전송 기록

받은 주소와 보낸 주소, 금액, 토큰을 최신순으로 보여 줍니다. 토큰 주소와 IN/OUT으로 거를 수 있습니다.

## 사용 방법

무료로 받을 수 있는 Infura API 키가 필요합니다. 작업과 지갑 목록은 수집한 사람에게만 보입니다.

1. [BV Indexer](https://indexer.6luv.dev)에 접속합니다.
2. 지갑 주소와 Infura API 키를 넣습니다. 키는 브라우저 탭에만 남고 서버에는 저장하지 않습니다.
3. **과거 수집**이나 **새 블록 확인**을 고르고 **수집 시작**을 누릅니다.

창을 열어 둔 동안 수집하며, 과거 수집은 한 번에 10,000블록까지 읽습니다. ETH 전송과 NFT는 모으지 않습니다.

## 구조

![브라우저가 Vercel의 React 대시보드에 접속하고, /api 요청을 받은 NestJS가 Infura로 이더리움 메인넷의 로그를 읽어 Neon PostgreSQL에 저장하는 구조](assets/readme/architecture.svg)

- [src/sync](src/sync): 수집 시작과 중지, 읽을 구간 계산, 체인 재구성 처리
- [src/transfer-indexing](src/transfer-indexing): 로그를 읽고 해석해서 저장
- [src/transfer-query](src/transfer-query): 저장한 전송과 지갑 조회
- [dashboard](dashboard): React로 만든 대시보드

## 기술

| 영역 | 기술 |
| :--- | :--- |
| 수집 서버 | NestJS 11, TypeScript, viem |
| DB | PostgreSQL(Neon), Prisma 7 |
| 화면 | React 19, Vite |
| 테스트 | Jest, Playwright |
| 배포 | Vercel |

## 문제 해결

자세한 내용은 [기술 문서](docs/technical.md#해결한-문제)에 있습니다.

- **기록 누락:** 지갑별로 읽은 구간을 저장해, 지갑이나 범위를 바꿔도 빠지는 블록이 없게 했습니다.
- **금액 정확도:** 큰 토큰 수량도 `Decimal(78, 0)`과 문자열로 정확하게 저장하고 보여 줍니다.
- **끊김 복구:** 연결이 끊기거나 서버가 꺼져도 마지막으로 읽은 다음 블록부터 이어 갑니다.
- **체인 재구성:** 블록 해시를 비교해, 바뀐 블록의 기록을 지우고 다시 읽습니다.
- **RPC 제한:** 요청이 막히면 다음 RPC로 넘어가, 4분 넘게 걸리던 1,000블록을 7초에 읽었습니다.
- **서버리스 수집:** 오래 걸리는 수집을 약 15초씩 나눠 Vercel에서도 이어지게 했습니다.

메인넷 지갑 2개를 1,000블록씩 읽어 수집에 쓰지 않은 다른 RPC와 비교했고, 전송 1,754건의 블록, 토큰, 주소, 금액이 모두 같았습니다.

## 실행 방법

Node.js 22.12 이상과 PostgreSQL이 필요합니다. PostgreSQL이 없다면 Docker로 띄울 수 있습니다.

### 설치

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

### DB 준비

```shell
docker compose up -d db
npx prisma migrate deploy
```

### 서버 실행

```shell
npm run dev
curl http://127.0.0.1:3001/api/indexer/status
```

### 대시보드 실행

서버를 켜 둔 채 새 터미널에서 실행하고, http://127.0.0.1:5173 을 엽니다.

```shell
cd dashboard
npm install
npm run dev
```

지갑 주소와 블록 범위를 넣으면 수집을 시작합니다. API 문서는 http://127.0.0.1:3001/docs 에 있습니다.

### 테스트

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

## 문서

- [서비스](https://indexer.6luv.dev)
- [API 문서(Swagger)](https://indexer.6luv.dev/docs)
- [기술 문서](docs/technical.md)
- [DB 구조](docs/technical.md#db-표)
- [정확도 확인](docs/technical.md#정확도-확인)
