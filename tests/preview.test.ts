import { describe, expect, it } from "vitest";
import { createLiveRuntime, parsePreviewProducts } from "../src/preview/live-runtime";
import { describeCalculationError } from "../src/calls/index";
import type { CalculatorManifest, CalculatorProduct } from "../src/contract/index";

const manifest = { integration: { type: "illustrata-products", productBinding: "multiple", productContractKeys: ["p"], endpointRoles: ["primary", "rates"], compatibleProductTypes: ["illustration-demo"] } } as unknown as CalculatorManifest;
const variant = { id: "v1", displayName: "V", sparkProductCode: "C1", kind: "myga", displayOrder: 1, allowedStates: null };
const engine: CalculatorProduct = { slug: "engine", name: "Engine", allowedStates: null, variants: [variant], requestContract: { definitionKey: "example--next--myga", contractVersion: "1" } };
const legacy: CalculatorProduct = { slug: "legacy", name: "Legacy", allowedStates: null, variants: [{ ...variant, id: "v2" }] };

function recorder(answer: (url: string) => Response = () => Response.json({ status: "Success", pdf: { data: "JVBERi0=" } })) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const transport = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return answer(url); }) as unknown as typeof fetch;
  return { calls, transport };
}

describe("preview live runtime", () => {
  const connected = () => ({ apiKey: "k", environment: "staging" as const });
  const declared = { contract: engine.requestContract };

  it("sends pdf as both, like the released runtime", async () => {
    const { calls, transport } = recorder();
    const runtime = createLiveRuntime(manifest, connected, undefined, () => [engine, legacy], transport);
    const answer = await runtime.calculate<{ pdf: { data: string } }>("legacy", { a: 1 }, { format: "pdf" });
    expect(answer.pdf.data).toBe("JVBERi0=");
    expect(calls.map((call) => call.url)).toEqual(["/__illustrata/api/legacy?format=both"]);
    expect(calls[0]!.init.body).toBe(JSON.stringify({ a: 1 }));
  });

  it("with requestContracts, adds contract and contractVersion only to calls that declare the product's contract", async () => {
    const { calls, transport } = recorder();
    const runtime = createLiveRuntime(manifest, connected, undefined, () => [engine, legacy], transport, { requestContracts: true });
    await runtime.calculate("engine", { a: 1 }, { ...declared, format: "pdf" });
    await runtime.calculate("engine", { a: 1 }, declared);
    await runtime.calculate("engine", { a: 1 }, { format: "json" });
    await runtime.calculate("engine", { a: 1 }, { endpoint: "rates", format: "json" });
    await runtime.calculate("legacy", { a: 1 }, { format: "json", contract: null });
    // A destructured calculate works too.
    const { calculate } = runtime;
    await calculate("engine", { a: 1 }, { ...declared, format: "json" });
    expect(calls.map((call) => call.url)).toEqual([
      "/__illustrata/api/engine?format=both&contract=example--next--myga&contractVersion=1",
      "/__illustrata/api/engine?contract=example--next--myga&contractVersion=1",
      "/__illustrata/api/engine?format=json",
      "/__illustrata/api/engine?endpoint=rates&format=json",
      "/__illustrata/api/legacy?format=json",
      "/__illustrata/api/engine?format=json&contract=example--next--myga&contractVersion=1",
    ]);
  });

  it("with requestContracts, rejects a declared contract the product does not have, before sending; also without a key", async () => {
    const { calls, transport } = recorder();
    let connection: ReturnType<typeof connected> | null = connected();
    const sample = { products: [engine, legacy], calculate: async () => ({ sample: true }) as never, reportError() {} };
    const runtime = createLiveRuntime(manifest, () => connection, sample, () => [engine, legacy], transport, { requestContracts: true });
    const refused = [
      runtime.calculate("legacy", {}, declared),
      runtime.calculate("engine", {}, { ...declared, endpoint: "rates" }),
      runtime.calculate("engine", {}, { ...declared, endpoint: "Rates" }),
      runtime.calculate("engine", {}, { ...declared, endpoint: " rates " }),
      runtime.calculate("engine", {}, { ...declared, endpoint: "RATES" }),
      runtime.calculate("engine", {}, { contract: { definitionKey: "example--next--myga", contractVersion: "2" } }),
    ];
    for (const call of refused) await expect(call).rejects.toMatchObject({ name: "RequestContractError", message: expect.stringMatching(/It was not sent\.$/) });
    connection = null;
    await expect(runtime.calculate("legacy", {}, declared)).rejects.toMatchObject({ name: "RequestContractError" });
    expect(await runtime.calculate("engine", {}, declared)).toEqual({ sample: true });
    expect(calls).toEqual([]);
  });

  it("without requestContracts, ignores a declared contract, as a release without the option does", async () => {
    const { calls, transport } = recorder();
    const runtime = createLiveRuntime(manifest, connected, undefined, () => [engine, legacy], transport);
    await runtime.calculate("engine", { a: 1 }, declared);
    await runtime.calculate("legacy", { a: 1 }, declared);
    expect(calls.map((call) => call.url)).toEqual(["/__illustrata/api/engine", "/__illustrata/api/legacy"]);
  });

  it("throws errors describeCalculationError can read, with Retry-After", async () => {
    const { transport } = recorder(() => Response.json(
      { success: false, error: "busy", message: "busy", code: "SERVICE_UNAVAILABLE", requestId: "r-1" },
      { status: 503, headers: { "retry-after": "5" } },
    ));
    const runtime = createLiveRuntime(manifest, () => ({ apiKey: "k", environment: "staging" }), undefined, () => [engine], transport, { requestContracts: true });
    const error = await runtime.calculate("engine", {}, { contract: engine.requestContract }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("busy");
    expect(describeCalculationError(error)).toEqual({ kind: "busy", status: 503, code: "SERVICE_UNAVAILABLE", retryable: true, retryAfterSeconds: 5, fieldErrors: [], requestId: "r-1" });
  });

  it("still explains a non-JSON answer", async () => {
    const { transport } = recorder(() => new Response("%PDF", { status: 200, headers: { "content-type": "application/pdf" } }));
    const runtime = createLiveRuntime(manifest, () => ({ apiKey: "k", environment: "staging" }), undefined, () => [legacy], transport);
    await expect(runtime.calculate("legacy", {})).rejects.toThrow("Illustrata returned a non-JSON response (200). Choose JSON or both in the product configuration.");
  });
});

describe("parsePreviewProducts", () => {
  it("accepts products with and without a request contract", () => {
    expect(parsePreviewProducts(JSON.stringify([engine, legacy]))).toEqual([engine, legacy]);
  });
  it("refuses a malformed request contract", () => {
    expect(() => parsePreviewProducts(JSON.stringify([{ ...engine, requestContract: { definitionKey: "k" } }]))).toThrow("A requestContract needs a definitionKey and a contractVersion (non-empty strings), or leave it out.");
  });
});

describe("development bridge", () => {
  it("passes the query through unchanged and forwards Retry-After", async () => {
    const { illustrataDevelopmentBridge } = await import("../src/preview/bridge");
    const handlers = new Map<string, (request: unknown, response: unknown) => Promise<void> | void>();
    const plugin = illustrataDevelopmentBridge({ stagingKey: "" });
    (plugin.configureServer as (server: unknown) => void)({ middlewares: { use: (path: string, handler: never) => handlers.set(path, handler) } });
    const upstream: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      upstream.push(String(url));
      return Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503, headers: { "retry-after": "5" } });
    }) as typeof fetch;
    try {
      const headers: Record<string, string> = {};
      let ended: unknown;
      const response = { statusCode: 200, setHeader: (name: string, value: string) => { headers[name.toLowerCase()] = value; }, end: (body: unknown) => { ended = body; } };
      const request = Object.assign((async function* () { yield Buffer.from("{}"); })(), {
        method: "POST", url: "/api/engine?format=both&contract=example--next--myga&contractVersion=1",
        headers: { "x-illustrata-environment": "staging", "x-illustrata-test-key": "k", "content-type": "application/json" },
      });
      await handlers.get("/__illustrata")!(request, response);
      expect(upstream).toEqual(["https://staging-api.cloud.illustrata.io/api/engine?format=both&contract=example--next--myga&contractVersion=1"]);
      expect(response.statusCode).toBe(503);
      expect(headers["retry-after"]).toBe("5");
      expect(String(ended)).toContain("SERVICE_UNAVAILABLE");
    } finally {
      globalThis.fetch = original;
    }
  });
});
