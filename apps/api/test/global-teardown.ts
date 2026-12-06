export default async function () {
  await (globalThis as any).__RS__?.stop();
}
