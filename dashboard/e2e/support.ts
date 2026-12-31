import { expect, test as base, type Page } from "@playwright/test";
import type { RpcState } from "./demo-data";
import { CONTROL_URL } from "./ports";

async function control(path: string, body?: object): Promise<void> {
  const response = await fetch(`${CONTROL_URL}${path}`, {
    method: "POST",
    body: body ? JSON.stringify(body) : null,
  });
  if (!response.ok) throw new Error(`${path}: ${await response.text()}`);
}

export const rpc = {
  set: (state: Partial<RpcState>) => control("/state", state),
  stop: () => control("/rpc/stop"),
  start: () => control("/rpc/start"),
};

export const short = (address: string) =>
  `${address.slice(0, 6)}…${address.slice(-4)}`;

export const COLUMNS = [
  "트랜잭션",
  "블록",
  "시간",
  "보낸 주소",
  "방향",
  "받은 주소",
  "금액",
  "토큰",
] as const;

export class Dashboard {
  readonly form;
  readonly jobs;
  readonly transfers;
  readonly rows;
  readonly banner;

  constructor(readonly page: Page) {
    this.form = page.getByRole("region", { name: "수집 시작" });
    this.jobs = page.getByRole("region", { name: "작업" });
    this.transfers = page.getByRole("region", { name: "전송 기록" });
    this.rows = this.transfers
      .getByRole("row")
      .filter({ has: page.getByRole("link", { name: /^0x[0-9a-f]{10}…$/ }) });
    this.banner = page.getByRole("status").filter({ hasText: "다시 연결" });
  }

  field(name: string) {
    return this.form.getByRole("textbox", { name });
  }

  job(type: "과거 수집" | "새 블록 확인") {
    return this.jobs.getByRole("listitem").filter({ hasText: type });
  }

  // 표의 열 이름으로 칸을 찾는다. 넓은 화면에서만 쓴다.
  cell(row: number, column: (typeof COLUMNS)[number]) {
    return this.rows.nth(row).getByRole("cell").nth(COLUMNS.indexOf(column));
  }

  async open() {
    await this.page.goto("/");
    await expect(this.page.getByText("Ethereum 연결됨")).toBeVisible();
  }

  async startBackfill(wallet: string, from = 1, to = 1000) {
    await this.form.getByRole("radio", { name: "과거 수집" }).check();
    await this.field("지갑 주소").fill(wallet);
    await this.field("시작 블록").fill(String(from));
    await this.field("끝 블록").fill(String(to));
    await this.form.getByRole("button", { name: "시작" }).click();
  }

  async startForwardfill(wallet: string) {
    await this.form.getByRole("radio", { name: "새 블록 확인" }).check();
    await this.field("지갑 주소").fill(wallet);
    await this.form.getByRole("button", { name: "시작" }).click();
  }

  async collect(wallet: string) {
    await this.startBackfill(wallet);
    await expect(this.job("과거 수집")).toContainText("완료");
  }

  async expectNoPageScroll() {
    const overflow = () =>
      this.page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        return Math.max(
          document.documentElement.scrollWidth - width,
          document.body.scrollWidth - width,
        );
      });
    await expect.poll(overflow).toBeLessThanOrEqual(0);
  }
}

// 테스트마다 작업을 멈추고 DB와 가짜 RPC를 처음 상태로 돌린다.
export const test = base.extend<{ dashboard: Dashboard }>({
  dashboard: async ({ page }, use) => {
    await control("/reset");
    await use(new Dashboard(page));
  },
});

export { expect };
