import { BadRequestException } from "@nestjs/common";
import { isAddress } from "viem";

export function rejectRequest(field: string, message: string): never {
  throw new BadRequestException({
    ok: false,
    code: "INVALID_REQUEST",
    message,
    field,
  });
}

// 객체나 배열은 숫자로 바꾸지 않고 빈 값으로 본다.
const toText = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

export function parseWalletAddress(
  value: unknown,
  name = "targetWalletAddress",
): string {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) {
    rejectRequest(name, `${name} must be a valid address`);
  }
  return value.toLowerCase();
}

export function parseApiKey(value: unknown): string {
  const apiKey = typeof value === "string" ? value.trim() : "";
  if (!/^[0-9a-f]{32}$/i.test(apiKey)) {
    rejectRequest("apiKey", "apiKey must be an Infura API key");
  }
  return apiKey;
}

export function parseBlockNumber(value: unknown, name: string): bigint {
  const text = toText(value);
  if (!/^\d{1,18}$/.test(text)) {
    rejectRequest(name, `${name} must be a block number`);
  }
  return BigInt(text);
}

export function parsePositiveInteger(
  value: unknown,
  name: string,
  max?: number,
): number {
  const text = toText(value);
  const parsed = /^\d{1,9}$/.test(text) ? Number(text) : 0;

  if (parsed <= 0 || (max !== undefined && parsed > max)) {
    rejectRequest(
      name,
      max === undefined
        ? `${name} must be a positive integer`
        : `${name} must be between 1 and ${max}`,
    );
  }
  return parsed;
}
