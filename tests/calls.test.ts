import { describe, expect, it } from "vitest";
import { describeCalculationError, readCalculationAnswer, readOutputs, readPdf, RETRY_AFTER_DEFAULTS, retryAfterDefault } from "../src/calls/index";

// Answers as the platform sends them (the PDF engine's answer and error
// contract, version 1 and version 2 releases; Spark's answer through a Legacy
// product).
const legacy = { status: "Success", response_data: { outputs: { GuarLedger: [1, 2], AV: 100 } }, response_meta: { call_id: "c-1" } };
const v1 = {
  status: "Success",
  response_data: { outputs: { Ledger: [1], GuaranteedRate: 0.04 }, warnings: [{ message: "w" }] },
  response_meta: { call_id: "c-2" },
  illustrata: { requestId: "r-1", definition: { key: "example--next--myga", releaseNumber: 3, contractVersion: "1" }, preparedOn: "2026-12-14", outputs: ["Ledger"] },
  pdf: { fileName: "MYGA_2026-12-14.pdf", data: "JVBERi0=", pageCount: 6 },
};
const v2 = {
  status: "Success",
  runs: {
    current: { status: "Success", response_data: { outputs: { AV: 2 } }, response_meta: { call_id: "c-4" } },
    guaranteed: { status: "Success", response_data: { outputs: { AV: 1 } }, response_meta: { call_id: "c-3" } },
  },
  illustrata: { requestId: "r-2", runOrder: ["guaranteed", "current"] },
};

describe("readCalculationAnswer", () => {
  it("reads Spark's answer and a version 1 release's answer as one result", () => {
    const a = readCalculationAnswer(legacy)!;
    expect(a).toEqual({
      shape: "single", status: "Success", succeeded: true, pdf: null, illustrata: null, runs: {}, runOrder: [],
      result: { status: "Success", succeeded: true, outputs: { GuarLedger: [1, 2], AV: 100 }, warnings: [], errors: [], callId: "c-1" },
    });
    const b = readCalculationAnswer(v1)!;
    expect(b.shape).toBe("single");
    expect(b.result!.outputs).toEqual({ Ledger: [1], GuaranteedRate: 0.04 });
    expect(b.result!.warnings).toEqual([{ message: "w" }]);
    expect(b.illustrata!.definition!.key).toBe("example--next--myga");
    expect(b.pdf).toEqual({ fileName: "MYGA_2026-12-14.pdf", data: "JVBERi0=", pageCount: 6 });
  });

  it("reads a version 2 release's runs in the release's order", () => {
    const a = readCalculationAnswer(v2)!;
    expect(a.shape).toBe("runs");
    expect(a.runOrder).toEqual(["guaranteed", "current"]);
    expect(a.result).toBe(null);
    expect(a.runs.current).toEqual({ status: "Success", succeeded: true, outputs: { AV: 2 }, warnings: [], errors: [], callId: "c-4" });
    // A runOrder that does not name exactly the runs is ignored.
    expect(readCalculationAnswer({ ...v2, illustrata: { runOrder: ["guaranteed"] } })!.runOrder).toEqual(["current", "guaranteed"]);
    expect(readCalculationAnswer({ ...v2, illustrata: { runOrder: ["current", "current"] } })!.runOrder).toEqual(["current", "guaranteed"]);
    const one = readCalculationAnswer({ status: "Success", runs: { only: v2.runs.current } })!;
    expect(one.result!.outputs).toEqual({ AV: 2 });
  });

  it("is tolerant: not an object is null; a failed status is not succeeded", () => {
    for (const value of [null, undefined, "x", 3, []]) expect(readCalculationAnswer(value)).toBe(null);
    const failed = readCalculationAnswer({ status: "Error", response_data: { errors: [{ message: "bad" }] } })!;
    expect(failed.succeeded).toBe(false);
    expect(failed.result).toEqual({ status: "Error", succeeded: false, outputs: null, warnings: [], errors: [{ message: "bad" }], callId: null });
    expect(readCalculationAnswer({ status: "success" })!.succeeded).toBe(true);
    expect(readCalculationAnswer({})!.succeeded).toBe(false);
  });
});

describe("readOutputs", () => {
  it("reads either shape", () => {
    expect(readOutputs(legacy)).toEqual({ GuarLedger: [1, 2], AV: 100 });
    expect(readOutputs(v1)).toEqual({ Ledger: [1], GuaranteedRate: 0.04 });
    expect(readOutputs(v2, "guaranteed")).toEqual({ AV: 1 });
    expect(readOutputs({ runs: { only: v2.runs.current } })).toEqual({ AV: 2 });
  });
  it("is null when it cannot tell which result is meant", () => {
    expect(readOutputs(v2)).toBe(null);
    expect(readOutputs(v2, "missing")).toBe(null);
    expect(readOutputs(v2, "toString")).toBe(null);
    expect(readOutputs(v1, "guaranteed")).toBe(null);
    expect(readOutputs({ status: "Success" })).toBe(null);
    expect(readOutputs(null)).toBe(null);
  });
});

describe("readPdf", () => {
  it("needs pdf.data", () => {
    expect(readPdf({ pdf: { data: "JVBERi0=" } })).toEqual({ data: "JVBERi0=", fileName: null, pageCount: null });
    expect(readPdf({ pdf: { data: "" } })).toBe(null);
    expect(readPdf({ pdf: "x" })).toBe(null);
    expect(readPdf(legacy)).toBe(null);
  });
});

// The runtime's error: EmbedApiError { status, category, requestId, rawBody }.
function runtimeError(status: number | null, body: unknown, category = "unknown") {
  return Object.assign(new Error("server text"), { name: "EmbedApiError", status, category, requestId: null, rawBody: body });
}
const body = (code: string, extra: Record<string, unknown> = {}) => ({ success: false, error: "server text", message: "server text", code, requestId: "r-9", ...extra });

describe("describeCalculationError", () => {
  it("maps the platform's answers to kinds without reading server text", () => {
    const cases: Array<[number | null, string | null, string, boolean, number | null]> = [
      [400, "INVALID_REQUEST", "invalid-request", false, null],
      // Spark refused the inputs (a PDF product's path or a Spark-backed product).
      [400, "UPSTREAM_REJECTED", "invalid-request", false, null],
      [422, "UPSTREAM_REJECTED", "invalid-request", false, null],
      // A Spark-backed product passes Spark's other 4xx on with UPSTREAM_REJECTED.
      [403, "UPSTREAM_REJECTED", "upstream-rejected", false, null],
      [404, "UPSTREAM_REJECTED", "upstream-rejected", false, null],
      [409, "UPSTREAM_REJECTED", "upstream-rejected", false, null],
      [502, "UPSTREAM_REJECTED", "upstream-rejected", false, null],
      [413, "INVALID_REQUEST", "too-large", false, null],
      [409, "PRODUCT_NOT_SUPPORTED", "not-supported", false, null],
      [409, null, "unknown", false, null],
      [429, "RATE_LIMITED", "rate-limited", true, 5],
      // The per-minute request limit answers 429 without RATE_LIMITED.
      [429, null, "rate-limited", true, 60],
      [503, "SERVICE_UNAVAILABLE", "busy", true, 30],
      [503, "UPSTREAM_UNAVAILABLE", "busy", true, 30],
      [503, "DEFINITION_NOT_READY", "not-ready", false, null],
      [500, "INTERNAL_ERROR", "server-error", false, null],
      [502, "UPSTREAM_REFUSED", "upstream-refused", false, null],
      [502, null, "server-error", false, null],
      [504, "UPSTREAM_TIMEOUT", "timeout", true, null],
      [401, "AUTHENTICATION_FAILED", "session-expired", false, null],
      [403, null, "origin-blocked", false, null],
      [403, "ACCESS_DENIED", "origin-blocked", false, null],
      [404, "RESOURCE_NOT_FOUND", "not-found", false, null],
      [418, null, "unknown", false, null],
    ];
    for (const [status, code, kind, retryable, retryAfterSeconds] of cases) {
      const info = describeCalculationError(runtimeError(status, code ? body(code) : null));
      expect({ status, kind: info.kind, code: info.code, retryable: info.retryable, retryAfterSeconds: info.retryAfterSeconds }).toEqual({ status, kind, code, retryable, retryAfterSeconds });
    }
    expect(RETRY_AFTER_DEFAULTS).toEqual({ rateLimited: 5, requestLimit: 60, busy: 30 });
    expect(retryAfterDefault("not-ready", "DEFINITION_NOT_READY")).toBe(null);
  });

  it("prefers the body's retryAfterSeconds, then the error's own, then the default", () => {
    const both = Object.assign(runtimeError(503, body("SERVICE_UNAVAILABLE", { retryAfterSeconds: 5 })), { retryAfterSeconds: 12 });
    expect(describeCalculationError(both).retryAfterSeconds).toBe(5);
    expect(describeCalculationError(Object.assign(runtimeError(503, body("SERVICE_UNAVAILABLE")), { retryAfterSeconds: 12 })).retryAfterSeconds).toBe(12);
    expect(describeCalculationError(runtimeError(503, body("SERVICE_UNAVAILABLE", { retryAfterSeconds: "5" }))).retryAfterSeconds).toBe(30);
    expect(describeCalculationError(Object.assign(runtimeError(429, null), { retryAfterSeconds: -1 })).retryAfterSeconds).toBe(60);
    // A refusal that is not retryable keeps the platform's value for display, still not retryable.
    const notSupported = describeCalculationError(runtimeError(409, body("PRODUCT_NOT_SUPPORTED", { retryAfterSeconds: 0 })));
    expect([notSupported.kind, notSupported.retryable, notSupported.retryAfterSeconds]).toEqual(["not-supported", false, 0]);
  });

  it("reads field errors and the request ID", () => {
    const info = describeCalculationError(runtimeError(400, body("INVALID_REQUEST", { errors: [{ field: "IssueAge", message: "Must be 0 to 90" }, { message: "Coherent: bad" }, { field: 3 }, "x"] })));
    expect(info.fieldErrors).toEqual([{ field: "IssueAge", message: "Must be 0 to 90" }, { field: null, message: "Coherent: bad" }]);
    expect(info.requestId).toBe("r-9");
  });

  it("tells a cancelled call from a network failure by the signal", () => {
    // The released runtime reports an abort as a network error.
    const abortedCall = runtimeError(null, null, "network");
    const controller = new AbortController();
    expect(describeCalculationError(abortedCall, { signal: controller.signal }).kind).toBe("network");
    controller.abort();
    expect(describeCalculationError(abortedCall, { signal: controller.signal })).toEqual({ kind: "aborted", status: null, code: null, retryable: false, retryAfterSeconds: null, fieldErrors: [], requestId: null });
    // The preview rethrows the browser's AbortError.
    expect(describeCalculationError(Object.assign(new Error("aborted"), { name: "AbortError" })).kind).toBe("aborted");
    // An answer that arrived keeps its kind, even if the signal was aborted afterwards.
    expect(describeCalculationError(runtimeError(503, body("SERVICE_UNAVAILABLE")), { signal: controller.signal }).kind).toBe("busy");
    expect(describeCalculationError(runtimeError(409, body("PRODUCT_NOT_SUPPORTED")), { signal: controller.signal }).kind).toBe("not-supported");
  });

  it("handles network failures and anything that is not the runtime's error", () => {
    expect(describeCalculationError(runtimeError(null, null, "network"))).toEqual({ kind: "network", status: null, code: null, retryable: true, retryAfterSeconds: null, fieldErrors: [], requestId: null });
    for (const value of [undefined, null, "boom", new Error("x"), 42]) expect(describeCalculationError(value).kind).toBe("unknown");
    // A declared contract the product does not have was never sent.
    expect(describeCalculationError(Object.assign(new Error("x"), { name: "RequestContractError" }))).toEqual({ kind: "contract-mismatch", status: null, code: null, retryable: false, retryAfterSeconds: null, fieldErrors: [], requestId: null });
  });
});
