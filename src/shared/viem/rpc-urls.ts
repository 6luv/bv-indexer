// RPC_URL에는 쉼표로 여러 주소를 넣을 수 있다. 앞에 있는 주소를 먼저 쓴다.
export function getRpcUrls(): string[] {
  const urls = (process.env.RPC_URL ?? "")
    .split(",")
    .map((url) => url.trim())
    .filter((url) => url !== "");
  if (urls.length > 0) return [...new Set(urls)];

  const infuraApiKey = process.env.INFURA_API_KEY?.trim();
  return infuraApiKey ? [`https://mainnet.infura.io/v3/${infuraApiKey}`] : [];
}
