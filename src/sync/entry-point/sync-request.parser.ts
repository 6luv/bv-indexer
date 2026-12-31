import { BadRequestException } from "@nestjs/common";
import { isAddress } from "viem";

function reject(message: string): never {
  throw new BadRequestException({ ok: false, message });
}

export function parseWalletAddress(value: unknown): string {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) {
    reject("targetWalletAddress must be a valid address");
  }
  return value.toLowerCase();
}

export function parseBlockNumber(value: unknown, name: string): bigint {
  if (!/^\d{1,18}$/.test(String(value))) {
    reject(`${name} must be a block number`);
  }
  return BigInt(String(value));
}

export function parsePositiveInteger(value: unknown, name: string): number {
  const parsed = /^\d{1,9}$/.test(String(value)) ? Number(value) : 0;
  if (parsed <= 0) reject(`${name} must be a positive integer`);
  return parsed;
}
