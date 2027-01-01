import { createServer, Server } from "node:http";
import { AddressInfo } from "node:net";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  Hex,
  multicall3Abi,
  toFunctionSelector,
} from "viem";
import { mainnet } from "viem/chains";

const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const TOKEN = "0x" + "c".repeat(40);

type Transfer = {
  block: number;
  from: string;
  to: string;
  value: bigint;
  // 재구성 뒤 같은 트랜잭션이 다른 블록에 들어가는 상황을 만들 때 쓴다.
  tx?: number;
  // 비워 두면 TOKEN의 전송이다.
  token?: string;
};
type FakeToken = { name?: string; symbol?: string; decimals?: number };
type RpcRequest = { id: number; method: string; params: any[] };

const hex = (value: number | bigint) => "0x" + value.toString(16);
const word = (value: string) => "0x" + value.slice(2).padStart(64, "0");
const FORK_SIZE = 1_000_000_000;

// 정해 둔 전송 기록을 돌려주는 이더리움 RPC 대역
export class FakeRpc {
  latestBlock = 1000;
  finalizedBlock = 1000;
  transfers: Transfer[] = [];
  maxBlockRange = Infinity;
  rangeError: { code: number; message: string; data?: string | undefined } = {
    code: -32005,
    message: "query exceeds max block range",
  };
  failingBlock: number | null = null;
  omitBlockTimestamp = false;
  // 소문자 토큰 주소별 정보. 없는 토큰이나 값은 실행이 거절된다.
  tokens: Record<string, FakeToken> = {};
  // 정해 두면 모든 eth_call에 이대로 답한다.
  callResponse:
    | { result: string }
    | { error: { code: number; message: string } }
    | null = null;
  // 켜면 모든 요청을 HTTP 429로 거절한다.
  rateLimited = false;
  // 정해 두면 블록 범위로 로그를 찾는 요청을 이 오류로 거절한다.
  logError: { code: number; message: string } | null = null;
  // 정해 두면 주소가 이 키로 끝나지 않는 요청을 HTTP 401로 거절한다.
  apiKey: string | null = null;
  // 받은 HTTP 요청 수
  requestCount = 0;
  // 받은 eth_call 요청 수
  callCount = 0;
  // 실제로 로그를 돌려준 블록 범위
  readRanges: [number, number][] = [];

  private server!: Server;
  private port = 0;
  private forks: number[] = [];

  async start(): Promise<string> {
    this.server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        this.requestCount += 1;
        if (this.rateLimited) {
          response.writeHead(429, { "retry-after": "30" });
          response.end("Rate limiting threshold exceeded");
          return;
        }
        if (this.apiKey !== null && !request.url?.endsWith(`/${this.apiKey}`)) {
          // Infura는 묶음 요청이면 틀린 키도 HTTP 200으로 답한다.
          const isBatch = body.startsWith("[");
          response.writeHead(isBatch ? 200 : 401);
          response.end(isBatch ? "[account disabled\n]" : "account disabled");
          return;
        }
        const parsed = JSON.parse(body);
        const result = Array.isArray(parsed)
          ? parsed.map((item) => this.handle(item))
          : this.handle(parsed);
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(result));
      });
    });
    await new Promise<void>((resolve) =>
      this.server.listen(this.port, "127.0.0.1", resolve),
    );
    this.port = (this.server.address() as AddressInfo).port;
    return `http://127.0.0.1:${this.port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  reset(): void {
    this.latestBlock = 1000;
    this.finalizedBlock = 1000;
    this.forks = [];
    this.transfers = [];
    this.maxBlockRange = Infinity;
    this.failingBlock = null;
    this.omitBlockTimestamp = false;
    this.tokens = {};
    this.callResponse = null;
    this.rateLimited = false;
    this.apiKey = null;
    this.logError = null;
    this.requestCount = 0;
    this.callCount = 0;
    this.readRanges = [];
  }

  hasRead(block: number): boolean {
    return this.readRanges.some(([from, to]) => from <= block && block <= to);
  }

  // 이 블록부터 다른 블록으로 바뀐 것처럼 만든다.
  reorgFrom(block: number): void {
    this.forks.push(block);
  }

  blockHash(block: number): string {
    const version = this.forks.filter((from) => from <= block).length;
    return word(hex(block + version * FORK_SIZE + 7_000_000));
  }

  private blockOf(hash: string): number | null {
    const block = (Number(BigInt(hash)) % FORK_SIZE) - 7_000_000;
    return this.blockHash(block) === hash ? block : null;
  }

  private txHash({ block, tx }: Transfer, index: number): string {
    return word(hex(tx ?? block * 1000 + index));
  }

  private handle({ id, method, params }: RpcRequest) {
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    const fail = (code: number, message: string) => ({
      jsonrpc: "2.0",
      id,
      error: { code, message },
    });

    switch (method) {
      case "eth_chainId":
        return ok("0x1");
      case "eth_blockNumber":
        return ok(hex(this.latestBlock));

      case "eth_call": {
        this.callCount += 1;
        if (this.callResponse) {
          return { jsonrpc: "2.0", id, ...this.callResponse };
        }
        const { to, data } = params[0];
        if (to === mainnet.contracts.multicall3.address) {
          return ok(this.callMany(data));
        }
        const result = this.callToken(this.tokens[to.toLowerCase()], data);
        return result ? ok(result) : fail(3, "execution reverted");
      }

      case "eth_getLogs": {
        const { fromBlock, toBlock, blockHash, topics } = params[0];
        const hashBlock = blockHash ? this.blockOf(blockHash) : null;
        if (blockHash && hashBlock === null) {
          return fail(-32000, "unknown block");
        }
        if (!blockHash && this.logError) {
          return fail(this.logError.code, this.logError.message);
        }
        const from = hashBlock ?? Number(fromBlock);
        const to = hashBlock ?? Number(toBlock);

        if (to - from + 1 > this.maxBlockRange) {
          return { jsonrpc: "2.0", id, error: this.rangeError };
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
        const transfer = this.transfers.find(
          (item, index) => this.txHash(item, index) === params[0],
        );
        if (!transfer) return ok(null);
        const { block } = transfer;
        return ok({
          hash: params[0],
          from: "0x" + "d".repeat(40),
          to: TOKEN,
          value: "0x0",
          blockHash: this.blockHash(block),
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
            ? this.blockOf(params[0])
            : params[0] === "finalized"
              ? this.finalizedBlock
              : params[0] === "latest"
                ? this.latestBlock
                : Number(params[0]);
        if (block === null || block > this.latestBlock) return ok(null);
        return ok({
          number: hex(block),
          hash: this.blockHash(block),
          parentHash: this.blockHash(block - 1),
          timestamp: hex(1_700_000_000 + block),
          transactions: [],
        });
      }

      default:
        return fail(-32601, `unsupported method ${method}`);
    }
  }

  private callMany(data: Hex): Hex {
    const call = decodeFunctionData({ abi: multicall3Abi, data });
    if (call.functionName !== "aggregate3") {
      throw new Error(`Unexpected call: ${call.functionName}`);
    }
    return encodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      result: call.args[0].map(({ target, callData }) => {
        const result = this.callToken(
          this.tokens[target.toLowerCase()],
          callData,
        );
        return { success: result !== null, returnData: result ?? "0x" };
      }),
    });
  }

  private callToken(token: FakeToken | undefined, selector: string) {
    const text = (value?: string) =>
      value === undefined
        ? null
        : encodeAbiParameters([{ type: "string" }], [value]);

    switch (selector) {
      case toFunctionSelector("name()"):
        return text(token?.name);
      case toFunctionSelector("symbol()"):
        return text(token?.symbol);
      case toFunctionSelector("decimals()"):
        return token?.decimals === undefined
          ? null
          : encodeAbiParameters([{ type: "uint256" }], [BigInt(token.decimals)]);
      default:
        return null;
    }
  }

  private findLogs(from: number, to: number, topics: (string | null)[]) {
    return this.transfers
      .map((transfer, index) => ({
        ...transfer,
        index,
        hash: this.txHash(transfer, index),
      }))
      .filter(({ block }) => from <= block && block <= to)
      .map(({ block, from, to, value, token, index, hash }) => ({
        address: token ?? TOKEN,
        topics: [TRANSFER_TOPIC, word(from), word(to)],
        data: word(hex(value)),
        blockNumber: hex(block),
        blockHash: this.blockHash(block),
        ...(this.omitBlockTimestamp
          ? {}
          : { blockTimestamp: hex(1_700_000_000 + block) }),
        transactionHash: hash,
        transactionIndex: "0x0",
        logIndex: hex(index),
        removed: false,
      }))
      .filter((log) =>
        topics.every((topic, i) => !topic || topic === log.topics[i]),
      );
  }
}
