import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { clients } from "../src/clients.js";
import type { TestContext } from "node:test";

export interface Request {
  path: string;
  headers: IncomingHttpHeaders;
  body: any;
  query: URLSearchParams;
  method: string;
}
export async function loopback(
  t: TestContext,
  respond: (request: Request) => unknown,
) {
  const requests: Request[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const url = new URL(req.url!, "http://127.0.0.1");
    const body = raw.startsWith("{")
      ? JSON.parse(raw)
      : Object.fromEntries(new URLSearchParams(raw));
    const request = {
      path: url.pathname,
      query: url.searchParams,
      method: req.method!,
      headers: req.headers,
      body,
    };
    requests.push(request);
    const response = respond(request);
    res.setHeader("content-type", "application/json");
    if (response === undefined) {
      t.diagnostic("Unexpected endpoint " + request.path);
      res.statusCode = 404;
    }
    res.end(JSON.stringify(response ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return {
    sdk: clients("http://127.0.0.1:" + (server.address() as AddressInfo).port),
    requests,
  };
}

export const meta = {
  universe: [{ name: "BTC", szDecimals: 5, maxLeverage: 20 }],
};
export const hyper: Record<string, unknown> = {
  allPerpMetas: [meta],
  perpDexs: [null],
  spotMeta: { tokens: [], universe: [] },
  maxBuilderFee: 100,
};
export const rpc = (result: unknown) => ({ jsonrpc: "2.0", id: 1, result });
