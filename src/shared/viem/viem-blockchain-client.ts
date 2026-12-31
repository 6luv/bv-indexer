import "dotenv/config";
import { Injectable } from "@nestjs/common";
import {
  Address,
  BaseError,
  createPublicClient,
  getAddress,
  Hash,
  http,
  Log as ViemLog,
  parseAbiItem,
} from "viem";
import { sepolia } from "viem/chains";
import { BlockHeader } from "@/sync/domain/model/block-header";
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
}
