import { getLogs } from "../src/console-client";

describe("console getLogs pagination", () => {
  it("maps offset 0 to page 1", async () => {
    const pages: number[] = [];
    const original = global.fetch;
    global.fetch = (async (_url: string | URL, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      const page = Number(new URLSearchParams(body).get("Page"));
      pages.push(page);
      return new Response(JSON.stringify({ data: [{ __time__: 1 }] }), { status: 200 });
    }) as typeof fetch;

    try {
      await getLogs(
        { cookie: "a=b", secToken: "tok" },
        {
          projectName: "p",
          logStoreName: "ls",
          from: 1,
          to: 2,
          query: "*",
          line: 20,
          offset: 0,
          reverse: true,
        }
      );
      expect(pages).toEqual([1]);
    } finally {
      global.fetch = original;
    }
  });
});
