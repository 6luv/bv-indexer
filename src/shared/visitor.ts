import { createHash } from "node:crypto";

// 여러 사람이 쓰는 공개 서버에서 켠다. 방문자가 넣은 Infura 키로만 수집한다.
export const isVisitorMode = () => process.env.VISITOR_MODE === "true";

const VISITOR_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// 방문자 번호를 알면 그 사람의 작업을 중지할 수 있어서, DB에는 해시만 저장한다.
export function toOwnerHash(visitorId: string | undefined): string | null {
  if (!visitorId || !VISITOR_ID.test(visitorId)) return null;
  return createHash("sha256").update(visitorId.toLowerCase()).digest("hex");
}
