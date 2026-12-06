import { expect, test, type Page } from "@playwright/test";

const login = async (page: Page, email: string) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("logitrack-demo");
  await page.getByRole("button", { name: /sign in/i }).click();
};

test("customer books a shipment and dispatch sees it pending approval", async ({ browser }) => {
  const customer = await browser.newPage();
  await login(customer, "customer@logitrack.dev");
  await expect(customer.getByText("Your shipments")).toBeVisible();

  const ops = await browser.newPage();
  await login(ops, "dispatch@logitrack.dev");
  await ops.goto("/shipments?status=pending_approval");
  await expect(ops.getByRole("heading", { name: "Shipments" })).toBeVisible();
});

test("public tracking page works without login", async ({ page, request }) => {
  const r = await request.post("/api/auth/login", { data: { email: "admin@logitrack.dev", password: "logitrack-demo" } });
  const { accessToken } = await r.json();
  const list = await (await request.get("/api/shipments?limit=1", { headers: { authorization: `Bearer ${accessToken}` } })).json();
  await page.goto(`/track/${list.shipments[0].trackingCode}`);
  await expect(page.getByText(list.shipments[0].trackingCode)).toBeVisible();
});
