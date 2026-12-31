import "dotenv/config";
import { Injectable } from "@nestjs/common";
import {
  Address,
  BaseError,
  createPublicClient,
  decodeAbiParameters,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  Hash,
  Hex,
  hexToString,
  http,
  Log as ViemLog,
  multicall3Abi,
  parseAbiItem,
  RpcRequestError,
  size,
  toFunctionSelector,
} from "viem";
import { sepolia } from "viem/chains";
import { BlockHeader } from "@/sync/domain/model/block-header";
import { TokenMetadata } from "@/token/domain/model/token";
import { Log } from "@/transfer-indexing/domain/model/log";
import { Transaction } from "@/transfer-indexing/domain/model/transaction";
import { BlockchainClient } from "../domain/protocol/blockchain-client.protocol";

function getRpcUrl(): string {
  if (process.env.RPC_URL) return process.env.RPC_URL;

  const infuraApiKey = process.env.INFURA_API_KEY;

  if (!infuraApiKey) {
    throw new Error("INFURA_API_KEY or RPC_URL is required");
  }

  return `https://sepolia.infura.io/v3/${infuraApiKey}`;
}

const transferEvent = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
);

type TransferLog = ViemLog<bigint, number, false, typeof transferEvent, true>;

const BLOCK_RANGE_ERROR = /block range|specify an address/i;
const RESULT_COUNT_ERROR = /more than \d+ results|response size/i;

function matchesRpcError(error: unknown, pattern: RegExp): boolean {
  if (!(error instanceof BaseError)) return false;
  return pattern.test(error.details ?? "");
}

// 노드마다 오류 코드가 달라서 문구로도 확인한다.
const REVERT_CODE = 3;
const REVERT_ERROR =
  /revert|out of gas|gas required exceeds|invalid opcode|invalid jump|stack underflow|stack limit reached|VM execution error/i;

// 컨트랙트가 실행을 거절한 오류인지 확인한다. 연결 오류나 요청 한도 초과는 아니다.
function isContractError(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false;
  const rpcError = error.walk((cause) => cause instanceof RpcRequestError);
  return (
    rpcError instanceof RpcRequestError &&
    (rpcError.code === REVERT_CODE || REVERT_ERROR.test(rpcError.details))
  );
}

const MAX_NAME_LENGTH = 100;
const MAX_SYMBOL_LENGTH = 30;
// 제어 문자, 글자 방향을 바꾸는 문자처럼 화면을 속일 수 있는 보이지 않는 문자
const INVISIBLE_CHARACTERS = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/gu;

// 토큰 이름은 누구나 마음대로 정할 수 있어서 정리한 뒤에 쓴다.
function cleanText(text: string, maxLength: number): string | null {
  const characters = [...text.replace(INVISIBLE_CHARACTERS, "").trim()];
  return characters.slice(0, maxLength).join("").trim() || null;
}

function decodeText(data: Hex, maxLength: number): string | null {
  // 오래된 토큰은 string 대신 bytes32로 돌려준다.
  const text =
    size(data) === 32
      ? hexToString(data, { size: 32 })
      : decodeAbiParameters([{ type: "string" }], data)[0];
  return cleanText(text, maxLength);
}

function decodeDecimals(data: Hex): number | null {
  const [decimals] = decodeAbiParameters([{ type: "uint256" }], data);
  return decimals <= 255n ? Number(decimals) : null;
}

const TOKEN_FIELDS = [
  {
    selector: toFunctionSelector("name()"),
    decode: (data: Hex) => decodeText(data, MAX_NAME_LENGTH),
  },
  {
    selector: toFunctionSelector("symbol()"),
    decode: (data: Hex) => decodeText(data, MAX_SYMBOL_LENGTH),
  },
  {
    selector: toFunctionSelector("decimals()"),
    decode: decodeDecimals,
  },
] as const;

// 컨트랙트가 아니거나 형식에 맞지 않는 값이면 null이다.
function decodeOrNull<T>(decode: (data: Hex) => T, data: Hex): T | null {
  try {
    return decode(data);
  } catch {
    return null;
  }
}

@Injectable()
export class ViemBlockchainClient implements BlockchainClient {
  private maxBlockRange: bigint | null = null;

  private readonly client = createPublicClient({
    chain: sepolia,
    transport: http(getRpcUrl(), {
      batch: {
        batchSize: 10,
        wait: 10,
      },
    }),
  });

  // 토큰 컨트랙트가 느리게 답해도 인덱싱 요청이 같은 묶음에서 기다리지 않게 따로 보낸다.
  private readonly tokenClient = createPublicClient({
    chain: sepolia,
    transport: http(getRpcUrl()),
  });

  async getLatestBlockNumber(): Promise<bigint> {
    // viem이 몇 초 동안 이전 번호를 돌려주지 않게 캐시를 끈다.
    return this.client.getBlockNumber({ cacheTime: 0 });
  }

  async getFinalizedBlockNumber(): Promise<bigint> {
    const block = await this.client.getBlock({ blockTag: "finalized" });
    return block.number;
  }

  async getBlockHeader(blockNumber: bigint): Promise<BlockHeader> {
    const { number, hash, parentHash } = await this.client.getBlock({
      blockNumber,
    });
    return { number, hash, parentHash };
  }

  // 지갑이 보낸 전송과 받은 전송을 나눠서 요청한다.
  async getTransferLogs(
    fromBlock: bigint,
    toBlock: bigint,
    walletAddress: string,
  ): Promise<Log[]> {
    const wallet = getAddress(walletAddress);
    const [sent, received] = await Promise.all([
      this.fetchTransferLogs(fromBlock, toBlock, { from: wallet }),
      this.fetchTransferLogs(fromBlock, toBlock, { to: wallet }),
    ]);
    return this.toLogs([...sent, ...received]);
  }

  async getTransferLogsByBlockHash(
    blockHash: string,
    walletAddress: string,
  ): Promise<Log[]> {
    const wallet = getAddress(walletAddress);
    const logs = await Promise.all(
      [{ from: wallet }, { to: wallet }].map((args) =>
        this.client.getLogs({
          blockHash: blockHash as Hash,
          event: transferEvent,
          args,
          strict: true,
        }),
      ),
    );
    return this.toLogs(logs.flat());
  }

  // 두 번 나온 로그는 하나만 남기고 블록 순서로 정렬한다.
  private async toLogs(logs: TransferLog[]): Promise<Log[]> {
    const uniqueLogs = new Map(
      logs.map((log) => [`${log.transactionHash}:${log.logIndex}`, log]),
    );
    const timestamps = await this.getMissingTimestamps([
      ...uniqueLogs.values(),
    ]);

    return [...uniqueLogs.values()]
      .sort((a, b) =>
        a.blockNumber === b.blockNumber
          ? a.logIndex - b.logIndex
          : a.blockNumber < b.blockNumber
            ? -1
            : 1,
      )
      .map((log) =>
        Log.create(
          log.address,
          [...log.topics],
          log.data,
          log.blockNumber,
          Number(log.blockTimestamp ?? timestamps.get(log.blockHash)),
          log.transactionHash,
          log.logIndex,
        ),
      );
  }

  // RPC가 범위가 넓다고 거절하면 반으로 나눠서 다시 요청한다.
  // 허용된 크기를 기억해서 다음부터는 거절될 요청을 보내지 않는다.
  private async fetchTransferLogs(
    fromBlock: bigint,
    toBlock: bigint,
    args: { from: Address } | { to: Address },
  ): Promise<TransferLog[]> {
    const request = () =>
      this.client.getLogs({
        fromBlock,
        toBlock,
        event: transferEvent,
        args,
        strict: true,
      });

    const blockCount = toBlock - fromBlock + 1n;

    if (this.maxBlockRange === null || blockCount <= this.maxBlockRange) {
      try {
        return await request();
      } catch (error) {
        if (blockCount === 1n) throw error;

        if (matchesRpcError(error, BLOCK_RANGE_ERROR)) {
          this.maxBlockRange = (blockCount + 1n) / 2n;
        } else if (!matchesRpcError(error, RESULT_COUNT_ERROR)) {
          throw error;
        }
      }
    }

    const middle = (fromBlock + toBlock) / 2n;
    const left = await this.fetchTransferLogs(fromBlock, middle, args);
    const right = await this.fetchTransferLogs(middle + 1n, toBlock, args);
    return [...left, ...right];
  }

  // 로그에 시간을 넣어 주지 않는 RPC에서는 블록을 조회해서 채운다.
  private async getMissingTimestamps(
    logs: { blockHash: Hash; blockTimestamp?: bigint | undefined }[],
  ): Promise<Map<Hash, bigint>> {
    const blockHashes = new Set(
      logs
        .filter((log) => log.blockTimestamp === undefined)
        .map((log) => log.blockHash),
    );
    const blocks = await Promise.all(
      [...blockHashes].map((blockHash) => this.client.getBlock({ blockHash })),
    );
    return new Map(blocks.map((block) => [block.hash, block.timestamp]));
  }

  async getTransactionsByBlockNumber(
    blockNumber: bigint,
  ): Promise<Transaction[]> {
    const block = await this.client.getBlock({
      blockNumber,
      includeTransactions: true,
    });

    const transactions = Array.isArray(block.transactions)
      ? block.transactions
      : [];

    return transactions.map((tx) =>
      Transaction.create(
        tx.hash,
        tx.from,
        tx.to?.toString() ?? "",
        tx.value,
        tx.blockHash,
        block.number,
        Number(block.timestamp),
      ),
    );
  }

  async getTransactionsInBlockRange(
    fromBlock: bigint,
    toBlock: bigint,
  ): Promise<Transaction[]> {
    const transactions: Transaction[] = [];

    for (let blockNumber = fromBlock; blockNumber <= toBlock; blockNumber++) {
      const blockTransactions =
        await this.getTransactionsByBlockNumber(blockNumber);

      transactions.push(...blockTransactions);
    }

    return transactions;
  }

  // 트랜잭션을 함께 조회하고, 같은 블록은 한 번만 조회한다.
  async getTransactionsByHashes(txHashes: string[]): Promise<Transaction[]> {
    const transactions = await Promise.all(
      txHashes.map((txHash) =>
        this.client.getTransaction({ hash: txHash as Hash }),
      ),
    );
    // 재구성으로 블록에서 빠진 트랜잭션은 잠시 blockHash가 없다.
    const pending = transactions.find((tx) => !tx.blockHash);
    if (pending) {
      throw new Error(`Transaction ${pending.hash} is not in a block`);
    }

    const blockHashes = [...new Set(transactions.map((tx) => tx.blockHash))];
    const blocks = new Map(
      await Promise.all(
        blockHashes.map(
          async (blockHash) =>
            [blockHash, await this.client.getBlock({ blockHash })] as const,
        ),
      ),
    );

    return transactions.map((tx) => {
      const block = blocks.get(tx.blockHash)!;

      return Transaction.create(
        tx.hash,
        tx.from,
        tx.to?.toString() ?? "",
        tx.value,
        tx.blockHash,
        block.number,
        Number(block.timestamp),
      );
    });
  }

  // Multicall3 컨트랙트로 여러 토큰의 값을 요청 한 번에 읽는다.
  // 한 토큰이 가스를 다 쓰면 다른 토큰의 값도 비므로, 값이 하나라도 없는 토큰은 결과에서 뺀다.
  async getTokenMetadataBatch(
    tokenAddresses: string[],
  ): Promise<Map<string, TokenMetadata>> {
    const response = await this.callContract(
      sepolia.contracts.multicall3.address,
      encodeFunctionData({
        abi: multicall3Abi,
        functionName: "aggregate3",
        args: [
          tokenAddresses.flatMap((address) =>
            TOKEN_FIELDS.map(({ selector }) => ({
              target: address as Address,
              allowFailure: true,
              callData: selector,
            })),
          ),
        ],
      }),
    );
    const results = decodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      data: response,
    });

    const tokens = new Map<string, TokenMetadata>();
    tokenAddresses.forEach((address, tokenIndex) => {
      const [name, symbol, decimals] = TOKEN_FIELDS.map(
        ({ decode }, fieldIndex) => {
          const result =
            results[tokenIndex * TOKEN_FIELDS.length + fieldIndex];
          return result?.success
            ? decodeOrNull<string | number | null>(decode, result.returnData)
            : null;
        },
      ) as [string | null, string | null, number | null];

      if (name !== null && symbol !== null && decimals !== null) {
        tokens.set(address, { name, symbol, decimals });
      }
    });
    return tokens;
  }

  async getTokenMetadata(tokenAddress: string): Promise<TokenMetadata> {
    const [name, symbol, decimals] = TOKEN_FIELDS;
    const values = await Promise.all([
      this.readToken(tokenAddress, name.selector, name.decode),
      this.readToken(tokenAddress, symbol.selector, symbol.decode),
      this.readToken(tokenAddress, decimals.selector, decimals.decode),
    ]);
    return { name: values[0], symbol: values[1], decimals: values[2] };
  }

  private async readToken<T>(
    tokenAddress: string,
    selector: Hex,
    decode: (data: Hex) => T,
  ): Promise<T | null> {
    let data: Hex;
    try {
      data = await this.callContract(tokenAddress as Address, selector);
    } catch (error) {
      if (isContractError(error)) return null;
      throw error;
    }
    return decodeOrNull(decode, data);
  }

  // viem의 call은 컨트랙트가 정한 주소로 요청을 보낼 수 있어서(CCIP-Read) eth_call을 직접 쓴다.
  private callContract(to: Address, data: Hex): Promise<Hex> {
    return this.tokenClient.request({
      method: "eth_call",
      params: [{ to, data }, "latest"],
    });
  }
}
