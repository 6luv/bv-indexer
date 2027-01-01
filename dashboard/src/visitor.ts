const KEY = "bv-indexer:infura-key";
const VISITOR = "bv-indexer:visitor";

// 탭을 닫으면 사라지는 곳에만 둔다.
export const getApiKey = () => sessionStorage.getItem(KEY) ?? "";
export const saveApiKey = (key: string) => sessionStorage.setItem(KEY, key);

// 내가 시작한 작업만 보고 중지할 수 있게 하는 번호
export function getVisitorId(): string {
  const saved = sessionStorage.getItem(VISITOR);
  if (saved) return saved;

  const created = crypto.randomUUID();
  sessionStorage.setItem(VISITOR, created);
  return created;
}
