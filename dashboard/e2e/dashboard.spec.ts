import {
  DEMO_TOKEN,
  demoTransfers,
  EMPTY_WALLET,
  LONG_SYMBOL,
  LONG_TOKEN,
  OTHER,
  UINT256_MAX,
  UNKNOWN_TOKEN,
  WALLET,
} from "./demo-data";
import { COLUMNS, expect, rpc, short, test } from "./support";

const UINT256_WHOLE =
  "115,792,089,237,316,195,423,570,985,008,687,907,853,269,984,665,640,564,039,457";

test("지갑을 넣으면 진행률이 보이고 완료 뒤 기록이 나온다", async ({
  dashboard,
  page,
}) => {
  // 마지막 묶음만 실패하게 해서 진행 중인 화면을 붙잡아 둔다.
  await rpc.set({ failingBlock: 950 });
  // 500번 블록이 3분 전이 되게 화면의 시계를 맞춘다.
  await page.clock.setFixedTime((1_700_000_000 + 500 + 180) * 1000);
  await dashboard.open();
  await expect(page.getByText("BV Indexer")).toBeVisible();
  await expect(page.getByText("최신 블록 1,000")).toBeVisible();
  const blockTime = page.locator(".chain-latest time");
  await expect(blockTime).toHaveAttribute(
    "datetime",
    "2023-11-14T22:30:00.000Z",
  );
  await expect(blockTime).toHaveText("2023.11.15 07:30:00");

  await dashboard.startBackfill(WALLET);
  const job = dashboard.job("과거 수집");
  await expect(job).toContainText(short(WALLET));
  await expect(job).toContainText("다시 연결 중");
  await expect(job.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    /^90(\.0+)?$/,
  );

  await rpc.set({ failingBlock: null });
  await expect(job).toContainText("완료");

  const { rows, transfers } = dashboard;
  await expect(rows).toHaveCount(5);
  // 나에게 보낸 기록은 IN과 OUT에 모두 센다.
  await expect(
    transfers.getByRole("img", { name: /IN 3건, OUT 3건$/ }),
  ).toBeVisible();
  await expect(transfers.getByRole("columnheader")).toHaveText([...COLUMNS]);

  // 최신 기록이 위에 온다. 방향은 배지로 보여 주고 금액에는 부호가 없다.
  const expected = [
    [500, WALLET, "OUT", OTHER, "12345", short(UNKNOWN_TOKEN)],
    [400, OTHER, "IN", WALLET, `${UINT256_WHOLE}.584007`, "DEMO"],
    [300, WALLET, "SELF", WALLET, "3", "DEMO"],
    [200, WALLET, "OUT", OTHER, "0.25", "DEMO"],
    [100, OTHER, "IN", WALLET, "1.5", "DEMO"],
  ] as const;
  for (const [i, [block, from, way, to, amount, token]] of expected.entries()) {
    await expect(rows.nth(i).getByRole("cell")).toHaveText([
      /^0x[0-9a-f]{10}…$/,
      String(block),
      /^\d+분 전$/,
      short(from),
      way,
      short(to),
      amount,
      token,
    ]);
  }
  await expect(dashboard.cell(0, "시간")).toHaveText("3분 전");
  // 목록은 소수 여섯째 자리까지 줄이고, 전체 금액은 title에 둔다.
  await expect(dashboard.cell(1, "금액")).toHaveAttribute(
    "title",
    `${UINT256_WHOLE}.584007913129639935`,
  );

  const link = (column: (typeof COLUMNS)[number]) =>
    dashboard.cell(0, column).getByRole("link");
  const explorer = "https://etherscan.io";
  await expect(link("트랜잭션")).toHaveAttribute(
    "href",
    /^https:\/\/etherscan\.io\/tx\/0x[0-9a-f]{64}$/,
  );
  await expect(link("블록")).toHaveAttribute("href", `${explorer}/block/500`);
  await expect(link("토큰")).toHaveAttribute(
    "href",
    `${explorer}/token/${UNKNOWN_TOKEN}`,
  );
});

test("아주 작은 금액은 0으로 보이지 않는다", async ({ dashboard }) => {
  await rpc.set({
    transfers: [{ block: 100, from: OTHER, to: WALLET, value: "1" }],
  });
  await dashboard.open();
  await dashboard.collect(WALLET);
  await expect(dashboard.cell(0, "금액")).toHaveText("0.000001 미만");
  await expect(dashboard.cell(0, "금액")).toHaveAttribute(
    "title",
    "0.000000000000000001",
  );
});

test("방향과 토큰으로 걸러 본다", async ({ dashboard }) => {
  await dashboard.open();
  await dashboard.collect(WALLET);
  const { rows, transfers } = dashboard;
  await expect(rows).toHaveCount(5);

  // 나에게 보낸 기록은 IN과 OUT에 모두 나온다.
  await transfers.getByRole("radio", { name: "OUT", exact: true }).check();
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "IN" })).toHaveCount(0);

  await transfers.getByRole("radio", { name: "IN", exact: true }).check();
  await expect(rows.filter({ hasText: "OUT" })).toHaveCount(0);
  await expect(rows).toHaveCount(3);

  await transfers.getByRole("radio", { name: "전체" }).check();
  await expect(rows).toHaveCount(5);

  const tokens = transfers.getByRole("combobox", { name: "토큰", exact: true });
  await tokens.selectOption("주소로 찾기");
  const token = transfers.getByRole("combobox", { name: "토큰 주소" });
  await token.fill(UNKNOWN_TOKEN);
  await token.press("Enter");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(short(UNKNOWN_TOKEN));
  await expect(
    transfers.getByRole("img", { name: /IN 0건, OUT 1건$/ }),
  ).toBeVisible();

  await token.fill(DEMO_TOKEN);
  await token.press("Enter");
  await expect(rows).toHaveCount(4);

  await tokens.selectOption("모든 토큰");
  await expect(token).toHaveCount(0);
  await expect(rows).toHaveCount(5);
});

test("느리게 불러올 때도 목록 높이를 지킨다", async ({ dashboard, page }) => {
  await dashboard.open();
  await dashboard.collect(WALLET);
  const { rows, transfers } = dashboard;
  await expect(rows).toHaveCount(5);
  const panel = transfers.getByRole("table").locator("..");
  const height = async () => (await panel.boundingBox())?.height;
  const before = await height();

  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/direction=sent/, async (route) => {
    await held;
    await route.continue();
  });
  await transfers.getByRole("radio", { name: "OUT", exact: true }).check();

  await expect(
    transfers.getByText("전송 기록을 불러오는 중입니다."),
  ).toBeAttached();
  const skeleton = transfers.locator(".skeleton");
  await expect(skeleton.locator("tbody tr")).toHaveCount(5);
  // 긴 금액이 두 줄로 접힌 만큼만 다를 수 있다.
  const during = (await skeleton.boundingBox())!.height;
  expect(Math.abs(during - before!)).toBeLessThan(40);

  release();
  await expect(rows).toHaveCount(3);
  await expect(skeleton).toHaveCount(0);
});

test("자주 찾는 토큰을 이름으로 고른다", async ({ dashboard }) => {
  const usdt = "0xdac17f958d2ee523a2206206994597c13d831ec7";
  await rpc.set({
    transfers: [
      ...demoTransfers,
      { block: 600, from: OTHER, to: WALLET, value: "2500000", token: usdt },
    ],
    tokens: { [usdt]: { name: "Tether USD", symbol: "USDT", decimals: 6 } },
  });
  await dashboard.open();
  await dashboard.collect(WALLET);
  const { rows, transfers } = dashboard;
  await expect(rows).toHaveCount(6);

  const tokens = transfers.getByRole("combobox", { name: "토큰", exact: true });
  await tokens.selectOption("USDT");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("2.5");

  await tokens.selectOption("DAI");
  await expect(
    transfers.getByText("조건에 맞는 전송 기록이 없습니다"),
  ).toBeVisible();
});

test("지갑을 바꾸면 그 지갑의 기록만 보인다", async ({ dashboard }) => {
  const transfer = { from: OTHER, to: EMPTY_WALLET, value: "7000000000000000000" };
  await rpc.set({ transfers: [...demoTransfers, { block: 600, ...transfer }] });
  await dashboard.open();
  await dashboard.collect(WALLET);
  await expect(dashboard.rows).toHaveCount(5);

  await dashboard.startBackfill(EMPTY_WALLET);
  const wallet = dashboard.transfers.getByRole("combobox", { name: "지갑" });
  await expect(wallet.getByRole("option")).toHaveCount(2);

  await wallet.selectOption(EMPTY_WALLET);
  await expect(dashboard.rows).toHaveCount(1);
  await expect(dashboard.cell(0, "금액")).toHaveText("7");

  await wallet.selectOption(WALLET);
  await expect(dashboard.rows).toHaveCount(5);
});

test("60개를 더 보기로 겹치지 않게 모두 본다", async ({ dashboard }) => {
  await rpc.set({
    transfers: Array.from({ length: 60 }, (_, i) => ({
      // 한 블록에 세 개씩 넣어 같은 블록 안에서 페이지가 나뉘게 한다.
      block: 100 + Math.floor(i / 3),
      from: OTHER,
      to: WALLET,
      value: "1000000000000000000",
    })),
  });
  await dashboard.open();
  await dashboard.collect(WALLET);
  await expect(dashboard.rows).toHaveCount(50);

  const more = dashboard.transfers.getByRole("button", { name: "더 보기" });
  await more.click();
  await expect(dashboard.rows).toHaveCount(60);
  await expect(more).toBeHidden();

  const hrefs = await dashboard.rows
    .locator('a[href*="/tx/"]')
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(new Set(hrefs).size).toBe(60);
});

test("지갑이 없을 때와 기록이 없을 때 안내가 다르다", async ({
  dashboard,
  page,
}) => {
  await dashboard.open();
  await expect(page.getByText("지갑 주소를 넣고")).toBeVisible();

  await dashboard.collect(EMPTY_WALLET);
  await expect(
    dashboard.transfers.getByText("읽은 구간에 전송 기록이 없습니다"),
  ).toBeVisible();
  await expect(page.getByText("지갑 주소를 넣고")).toBeHidden();
  await expect(dashboard.rows).toHaveCount(0);
});

test("잘못된 입력은 그 칸에 오류를 보여 준다", async ({ dashboard }) => {
  await rpc.set({ finalizedBlock: 900 });
  await dashboard.open();

  const cases = [
    { field: "지갑 주소", wallet: "0x1234", from: 1, to: 900 },
    { field: "시작 블록", wallet: WALLET, from: 500, to: 400 },
    { field: "끝 블록", wallet: WALLET, from: 1, to: 1000 },
  ];
  for (const { field, wallet, from, to } of cases) {
    await dashboard.startBackfill(wallet, from, to);
    const alert = dashboard.form.getByRole("alert");
    await expect(alert).toHaveCount(1);
    await expect(alert).toHaveText(/\S/);
    const message = (await alert.innerText()).trim();
    // 다른 설명이 함께 연결돼 있어도 된다.
    await expect
      .poll(() =>
        dashboard.field(field).evaluate((input) =>
          (input.getAttribute("aria-describedby") ?? "")
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent ?? "")
            .join(" "),
        ),
      )
      .toContain(message);
  }
  await expect(dashboard.job("과거 수집")).toHaveCount(0);

  // 고치면 시작되고 오류가 사라진다.
  await dashboard.startBackfill(WALLET, 1, 900);
  await expect(dashboard.job("과거 수집")).toContainText("완료");
  await expect(dashboard.form.getByRole("alert")).toHaveCount(0);
});

test("새 블록의 기록이 새로고침 없이 나오고 중지된다", async ({
  dashboard,
  page,
}) => {
  await dashboard.open();
  await dashboard.form.getByRole("radio", { name: "새 블록 확인" }).check();
  await expect(dashboard.field("시작 블록")).toBeHidden();
  await expect(dashboard.field("끝 블록")).toBeHidden();

  await dashboard.startForwardfill(WALLET);
  const job = dashboard.job("새 블록 확인");
  await expect(job).toContainText("실행 중");
  await expect(job.getByRole("progressbar")).toHaveCount(0);
  await expect(
    dashboard.transfers.getByText("읽은 구간에 전송 기록이 없습니다"),
  ).toBeVisible();

  let loads = 0;
  page.on("load", () => (loads += 1));
  await rpc.set({
    latestBlock: 1001,
    transfers: [
      { block: 1001, from: OTHER, to: WALLET, value: "2000000000000000000" },
    ],
  });
  await expect(dashboard.rows).toHaveCount(1);
  await expect(dashboard.cell(0, "금액")).toHaveText("2");
  await expect(page.getByText("최신 블록 1,001")).toBeVisible();
  expect(loads).toBe(0);

  const stop = job.getByRole("button", { name: "새 블록 확인 중지" });
  await stop.click();
  await expect(job).toContainText("중지됨");
  await expect(stop).toBeHidden();
});

test("RPC가 끊겨도 저장된 기록은 보이고 다시 연결된다", async ({
  dashboard,
  page,
}) => {
  await dashboard.open();
  await dashboard.collect(WALLET);
  await dashboard.startForwardfill(WALLET);
  const job = dashboard.job("새 블록 확인");
  await expect(job).toContainText("실행 중");
  await expect(dashboard.rows).toHaveCount(5);
  await expect(dashboard.banner).toHaveCount(0);

  await rpc.stop();
  await expect(page.getByText("연결 끊김")).toBeVisible();
  await expect(dashboard.banner).toBeVisible();
  await expect(job).toContainText("다시 연결 중");
  await expect(dashboard.rows).toHaveCount(5);

  // 끊긴 채로 새로 열어도 저장된 기록은 보인다.
  await page.reload();
  await expect(page.getByText("연결 끊김")).toBeVisible();
  await expect(dashboard.rows).toHaveCount(5);

  await rpc.set({
    latestBlock: 1001,
    transfers: [
      ...demoTransfers,
      { block: 1001, from: OTHER, to: WALLET, value: "2000000000000000000" },
    ],
  });
  await rpc.start();
  await expect(page.getByText("Ethereum 연결됨")).toBeVisible();
  await expect(dashboard.banner).toHaveCount(0);
  await expect(job).toContainText("실행 중");
  await expect(dashboard.rows).toHaveCount(6);
});

test.describe("너비 375px", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("어떤 상태에서도 화면이 옆으로 밀리지 않는다", async ({
    dashboard,
    page,
  }) => {
    await rpc.set({
      failingBlock: 950,
      transfers: [
        { block: 100, from: OTHER, to: WALLET, value: UINT256_MAX, token: LONG_TOKEN },
        { block: 200, from: WALLET, to: OTHER, value: UINT256_MAX, token: UNKNOWN_TOKEN },
      ],
    });
    await dashboard.open();
    await expect(page.getByText("지갑 주소를 넣고")).toBeVisible();
    await dashboard.expectNoPageScroll();

    await dashboard.startBackfill("0x1234");
    await expect(dashboard.form.getByRole("alert")).toBeVisible();
    await dashboard.expectNoPageScroll();

    const job = dashboard.job("과거 수집");
    await dashboard.startBackfill(WALLET);
    await expect(job).toContainText("다시 연결 중");
    await dashboard.expectNoPageScroll();

    await rpc.set({ failingBlock: null });
    await expect(job).toContainText("완료");
    await expect(dashboard.rows).toHaveCount(2);
    await expect(dashboard.rows.nth(1)).toContainText(LONG_SYMBOL);
    await dashboard.expectNoPageScroll();

    await rpc.stop();
    await expect(dashboard.banner).toBeVisible();
    await dashboard.expectNoPageScroll();
    await rpc.start();
    await expect(dashboard.banner).toHaveCount(0);

    await dashboard.startBackfill(EMPTY_WALLET);
    const wallet = dashboard.transfers.getByRole("combobox", { name: "지갑" });
    await expect(wallet.getByRole("option")).toHaveCount(2);
    await wallet.selectOption(EMPTY_WALLET);
    await expect(
      dashboard.transfers.getByText("읽은 구간에 전송 기록이 없습니다"),
    ).toBeVisible();
    await dashboard.expectNoPageScroll();
  });
});

test("블록 번호에 세 자리마다 쉼표를 넣고 커서를 지킨다", async ({
  dashboard,
  page,
}) => {
  await dashboard.open();
  const start = dashboard.field("시작 블록");

  await start.fill("");
  await start.pressSequentially("26753905");
  await expect(start).toHaveValue("26,753,905");

  // 앞쪽 숫자를 지우고 다시 넣어도 그 자리에서 이어서 고친다.
  await start.press("Home");
  await start.press("ArrowRight");
  await start.press("Delete");
  await page.keyboard.type("71");
  await expect(start).toHaveValue("271,753,905");
  await start.press("Backspace");
  await expect(start).toHaveValue("27,753,905");

  await start.fill("1,0 00");
  await expect(start).toHaveValue("1,000");
});

test("처음에는 라이트로 열리고, 고른 모드를 새로고침 뒤에도 지킨다", async ({
  dashboard,
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await dashboard.open();
  const root = page.locator("html");
  await expect(root).toHaveCSS("color-scheme", "light");

  await page.getByRole("button", { name: "다크 모드로 바꾸기" }).click();
  await expect(root).toHaveCSS("color-scheme", "dark");
  await page.reload();
  await expect(root).toHaveCSS("color-scheme", "dark");

  await page.getByRole("button", { name: "라이트 모드로 바꾸기" }).click();
  await expect(root).toHaveCSS("color-scheme", "light");
});
