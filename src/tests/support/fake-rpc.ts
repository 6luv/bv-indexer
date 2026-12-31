import { createServer, Server } from "node:http";
import { AddressInfo } from "node:net";

const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const TOKEN = "0x" + "c".repeat(40);

type Transfer = { block: number; from: string; to: string; value: bigint };
type RpcRequest = { id: number; method: string; params: any[] };

const hex = (value: number | bigint) => "0x" + value.toString(16);
const word = (value: string) => "0x" + value.slice(2).padStart(64, "0");
const blockHash = (block: number) => word(hex(block + 7_000_000));

// 정해 둔 전송 기록을 돌려주는 Sepolia RPC 대역
export class FakeRpc {
  latestBlock = 1000;
  transfers: Transfer[] = [];
  maxBlockRange = Infinity;
  failingBlock: number | null = null;
  omitBlockTimestamp = false;
  // 실제로 로그를 돌려준 블록 범위
  readRanges: [number, number][] = [];

  private server!: Server;

  async start(): Promise<string> {
    this.server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const parsed = JSON.parse(body);
        const result = Array.isArray(parsed)
          ? parsed.map((item) => this.handle(item))
          : this.handle(parsed);
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(result));
      });
    });
    await new Promise<void>((resolve) =>
      this.server.listen(0, "127.0.0.1", resolve),
    );
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  reset(): void {
    this.latestBlock = 1000;
    this.transfers = [];
    this.maxBlockRange = Infinity;
    this.failingBlock = null;
    this.omitBlockTimestamp = false;
    this.readRanges = [];
  }

  hasRead(block: number): boolean {
    return this.readRanges.some(([from, to]) => from <= block && block <= to);
  }

  private handle({ id, method, params }: RpcRequest) {
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    const fail = (code: number, message: string) => ({
      jsonrpc: "2.0",
      id,
      error: { code, message },
    });

    switch (method) {
      case "eth_blockNumber":
        return ok(hex(this.latestBlock));

      case "eth_getLogs": {
        const { fromBlock, toBlock, topics } = params[0];
        const from = Number(fromBlock);
        const to = Number(toBlock);

        if (to - from + 1 > this.maxBlockRange) {
          return fail(-32005, "query exceeds max block range");
        }
        if (
          this.failingBlock !== null &&
          from <= this.failingBlock &&
          this.failingBlock <= to
        ) {
          return fail(-32000, "temporary upstream error");
        }

        this.readRanges.push([from, to]);
        return ok(this.findLogs(from, to, topics));
      }

      case "eth_getTransactionByHash": {
        const block = Math.floor(Number(BigInt(params[0])) / 1000);
        return ok({
          hash: params[0],
          from: "0x" + "d".repeat(40),
          to: TOKEN,
          value: "0x0",
          blockHash: blockHash(block),
          blockNumber: hex(block),
          transactionIndex: "0x0",
          gas: "0x1",
          gasPrice: "0x1",
          input: "0x",
          nonce: "0x0",
          type: "0x0",
          v: "0x1b",
          r: word("0x1"),
          s: word("0x1"),
        });
      }

      case "eth_getBlockByHash":
      case "eth_getBlockByNumber": {
        const block =
          method === "eth_getBlockByHash"
            ? Number(BigInt(params[0])) - 7_000_000
            : Number(params[0]);
        return ok({
          number: hex(block),
          hash: blockHash(block),
          timestamp: hex(1_700_000_000 + block),
          transactions: [],
        });
      }

      default:
        return fail(-32601, `unsupported method ${method}`);
    }
  }

  private findLogs(from: number, to: number, topics: (string | null)[]) {
    return this.transfers
      .map((transfer, index) => ({ ...transfer, index }))
      .filter(({ block }) => from <= block && block <= to)
      .map(({ block, from, to, value, index }) => ({
        address: TOKEN,
        topics: [TRANSFER_TOPIC, word(from), word(to)],
        data: word(hex(value)),
        blockNumber: hex(block),
        blockHash: blockHash(block),
        ...(this.omitBlockTimestamp
          ? {}
          : { blockTimestamp: hex(1_700_000_000 + block) }),
        transactionHash: word(hex(block * 1000 + index)),
        transactionIndex: "0x0",
        logIndex: hex(index),
        removed: false,
      }))
      .filter((log) =>
        topics.every((topic, i) => !topic || topic === log.topics[i]),
      );
  }
}
