import { Injectable, Logger } from "@nestjs/common";
import { BlockHeader } from "../domain/model/block-header";
import { BlockReader } from "../domain/protocol/block-reader.protocol";
import { IndexedBlockRepository } from "../domain/repository/indexed-block.repository";

type StoredBlock = { number: bigint; hash: string };

@Injectable()
export class ChainReorgService {
  private readonly logger = new Logger(ChainReorgService.name);

  constructor(
    private readonly blockReader: BlockReader,
    private readonly indexedBlockRepository: IndexedBlockRepository,
  ) {}

  // 저장한 블록이 체인에서 바뀌었으면 바뀌기 전까지 되돌리고 true를 돌려준다.
  async rollbackIfReorged(
    latestBlock: bigint,
    nextHeader?: BlockHeader,
  ): Promise<boolean> {
    const recent = await this.indexedBlockRepository.findRecentBlocks();
    const top = recent[0];
    const lowest = recent[recent.length - 1];
    if (!top || !lowest) return false;

    // 노드가 아직 따라오지 못했으면 기다린다.
    if (top.number > latestBlock) return false;

    const isParent = nextHeader && top.number === nextHeader.number - 1n;
    if (isParent && top.hash === nextHeader.parentHash) return false;

    // 맨 위 블록이 맞아도 다른 지갑이 저장한 아래쪽 블록이 다음 블록과 어긋날 수 있다.
    const suspect = (await this.isOnChain(top))
      ? recent.findIndex((block) => this.conflicts(block, nextHeader))
      : 0;
    if (suspect === -1) return false;

    const matched = await this.findHighestOnChain(recent.slice(suspect));
    // 저장한 블록이 체인과 같으면 다음 블록 정보가 오래된 것이다.
    if (matched === recent[suspect]) return false;

    const keepUntil = matched ? matched.number : lowest.number - 1n;
    const count = recent.filter(({ number }) => number > keepUntil).length;
    this.logger.warn(
      `Chain reorg: rolling back after block ${keepUntil} (${count} blocks)`,
    );
    await this.indexedBlockRepository.rollbackAfter(keepUntil);
    return true;
  }

  private conflicts(block: StoredBlock, nextHeader?: BlockHeader): boolean {
    if (!nextHeader) return false;
    if (block.number === nextHeader.number) {
      return block.hash !== nextHeader.hash;
    }
    return (
      block.number === nextHeader.number - 1n &&
      block.hash !== nextHeader.parentHash
    );
  }

  private async findHighestOnChain(
    blocks: StoredBlock[],
  ): Promise<StoredBlock | undefined> {
    for (const block of blocks) {
      if (await this.isOnChain(block)) return block;
    }
    return undefined;
  }

  private async isOnChain({ number, hash }: StoredBlock): Promise<boolean> {
    return (await this.blockReader.getBlockHeader(number)).hash === hash;
  }
}
