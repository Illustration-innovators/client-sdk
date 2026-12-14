// Reading what `runtime.calculate` returns or throws. Templates may use these
// instead of reading `response_data.outputs` and error bodies themselves; they
// work for products that answer from Spark and for products that answer from
// their PDF product (`requestContract`), version 1 and version 2 releases.
// Nothing here calls the platform or changes what the runtime sends.

/** One result: Spark's answer, a version 1 PDF release's answer, or one run of a version 2 release. */
export interface CalculationRun {
  /** The answer's `status` as sent, such as `"Success"`. */
  status: string | null;
  /** True when `status` is `"success"` in any letter case. */
  succeeded: boolean;
  /** `response_data.outputs`, or null when the answer has none. */
  outputs: Record<string, unknown> | null;
  /** `response_data.warnings` (empty when absent). */
  warnings: unknown[];
  /** `response_data.errors` (empty when absent). */
  errors: unknown[];
  /** `response_meta.call_id`, or null. */
  callId: string | null;
}

/** The PDF of a `format: "pdf"` (sent as `both`) answer. */
export interface CalculationPdf {
  /** Base64 PDF bytes. */
  data: string;
  fileName: string | null;
  pageCount: number | null;
}

/**
 * The short `illustrata` header of an answer from a PDF product. Read it for
 * display or support only (request ID, release); fields may be added.
 */
export interface EngineAnswerHeader {
  requestId?: string;
  definition?: { key?: string; releaseNumber?: number; contractVersion?: string };
  preparedOn?: string;
  outputs?: unknown;
  /** Values the release lists for the screen, when it lists any. */
  data?: unknown;
  /** Version 2 releases: the order of `runs`. */
  runOrder?: string[];
}

export interface CalculationAnswer {
  /**
   * `"single"`: one result at `response_data` (a Spark answer or a version 1
   * PDF release). `"runs"`: a version 2 PDF release, one result per run under
   * `runs.<run>`, with no top-level `response_data`.
   */
  shape: "single" | "runs";
  /** The top-level `status`. */
  status: string | null;
  succeeded: boolean;
  /** `"single"`: the one result. `"runs"`: the only run when there is exactly one, else null. */
  result: CalculationRun | null;
  /** `"runs"` only: each run by name (empty for `"single"`). */
  runs: Record<string, CalculationRun>;
  /** `"runs"` only: run names in the release's order (`illustrata.runOrder` when it names exactly the runs, else as sent). */
  runOrder: string[];
  pdf: CalculationPdf | null;
  /** Present only on an answer from a PDF product. */
  illustrata: EngineAnswerHeader | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readRun(value: Record<string, unknown>): CalculationRun {
  const status = typeof value.status === "string" ? value.status : null;
  const data = isRecord(value.response_data) ? value.response_data : {};
  const meta = isRecord(value.response_meta) ? value.response_meta : {};
  return {
    status,
    succeeded: status !== null && status.toLowerCase() === "success",
    outputs: isRecord(data.outputs) ? data.outputs : null,
    warnings: Array.isArray(data.warnings) ? data.warnings : [],
    errors: Array.isArray(data.errors) ? data.errors : [],
    callId: typeof meta.call_id === "string" ? meta.call_id : null,
  };
}

/** The answer's PDF, or null when it has none (`pdf.data` must be a non-empty string). */
export function readPdf(answer: unknown): CalculationPdf | null {
  if (!isRecord(answer) || !isRecord(answer.pdf)) return null;
  const { data, fileName, pageCount } = answer.pdf;
  if (typeof data !== "string" || !data) return null;
  return {
    data,
    fileName: typeof fileName === "string" ? fileName : null,
    pageCount: typeof pageCount === "number" && Number.isInteger(pageCount) ? pageCount : null,
  };
}

/**
 * Reads a calculation answer of either shape. Returns null when `answer` is
 * not an object. Never throws.
 */
export function readCalculationAnswer(answer: unknown): CalculationAnswer | null {
  if (!isRecord(answer)) return null;
  const status = typeof answer.status === "string" ? answer.status : null;
  const illustrata = isRecord(answer.illustrata) ? (answer.illustrata as EngineAnswerHeader) : null;
  const common = {
    status,
    succeeded: status !== null && status.toLowerCase() === "success",
    pdf: readPdf(answer),
    illustrata,
  };
  if (isRecord(answer.runs)) {
    const runs: Record<string, CalculationRun> = {};
    for (const [name, value] of Object.entries(answer.runs)) {
      if (isRecord(value)) runs[name] = readRun(value);
    }
    const names = Object.keys(runs);
    const declared = illustrata?.runOrder;
    const runOrder = Array.isArray(declared) && declared.length === names.length && declared.every((name) => typeof name === "string" && name in runs)
      && new Set(declared).size === declared.length
      ? [...declared]
      : names;
    return { shape: "runs", ...common, result: names.length === 1 ? runs[names[0]!]! : null, runs, runOrder };
  }
  return { shape: "single", ...common, result: readRun(answer), runs: {}, runOrder: [] };
}

/**
 * The outputs of an answer. A single answer gives its `response_data.outputs`
 * when `run` is omitted. A version 2 answer gives `runs.<run>`'s outputs, or,
 * with `run` omitted, its only run's. Null otherwise: no outputs, an unknown
 * run, several runs and no `run`, or a `run` asked of a single answer.
 */
export function readOutputs(answer: unknown, run?: string): Record<string, unknown> | null {
  const read = readCalculationAnswer(answer);
  if (!read) return null;
  if (read.shape === "single") return run === undefined ? read.result?.outputs ?? null : null;
  if (run === undefined) return read.result?.outputs ?? null;
  return Object.prototype.hasOwnProperty.call(read.runs, run) ? read.runs[run]!.outputs : null;
}

/** What a failed `runtime.calculate` means, for a template to word in its own copy. */
export type CalculationErrorKind =
  /** 400 or 422: the request was refused; `fieldErrors` may name fields. */
  | "invalid-request"
  /** 413: the request body is too large. */
  | "too-large"
  /**
   * `PRODUCT_NOT_SUPPORTED` (409): this product cannot answer this tool or
   * this build, or the call's contract or channel does not match. Retrying
   * will not help.
   */
  | "not-supported"
  /** 429: too many calls; retry after `retryAfterSeconds`. */
  | "rate-limited"
  /** 503 other than not ready: busy or briefly unavailable; retry after `retryAfterSeconds`. */
  | "busy"
  /**
   * 503 `DEFINITION_NOT_READY`: the product has no connected PDF release. It
   * clears only when someone connects one (in production with the feature
   * off, never); do not retry in a loop.
   */
  | "not-ready"
  /** 502 `UPSTREAM_REFUSED`: the calculation service refused for a reason of its own setup. */
  | "upstream-refused"
  /**
   * `UPSTREAM_REJECTED` with a status other than 400/422: the calculation
   * service refused the call (a Spark-backed product passes Spark's 4xx on
   * with this code) or its answer could not be used (502).
   */
  | "upstream-rejected"
  /** 504: the calculation did not finish in time. */
  | "timeout"
  /** 500 or another 5xx. */
  | "server-error"
  /** 401: the session ended (a Hosted Tool shows its sign-in prompt). */
  | "session-expired"
  /**
   * 403 without a platform code. A browser usually reports a blocked embed
   * origin as a network error instead (the refusal carries no CORS headers).
   */
  | "origin-blocked"
  /** 404: the tool or product was not found. */
  | "not-found"
  /**
   * The call was cancelled through its `signal` before any answer arrived
   * (pass the signal to `describeCalculationError`).
   */
  | "aborted"
  /**
   * `RequestContractError`: the call declared a contract the product does
   * not have (none, another key or version, or a rates call), so the runtime
   * did not send it. A bug in the module, not something to word for a user.
   */
  | "contract-mismatch"
  /** No answer reached the browser (offline, blocked by the browser, or a blocked embed origin). */
  | "network"
  | "unknown";

export interface CalculationFieldError {
  /** The request field the problem is about, when the platform knows it. */
  field: string | null;
  /** The platform's text. It may come from the product's release; show it only where that is acceptable. */
  message: string;
}

export interface CalculationErrorInfo {
  kind: CalculationErrorKind;
  status: number | null;
  /** The public code, such as `PRODUCT_NOT_SUPPORTED` or `SERVICE_UNAVAILABLE`, or null. */
  code: string | null;
  /** True for rate-limited, busy, timeout and network. */
  retryable: boolean;
  /**
   * Seconds to wait before retrying: the error body's `retryAfterSeconds`
   * when the platform sends one, else the error's own `retryAfterSeconds`
   * (the preview reads `Retry-After`), else the default for the kind
   * (`retryAfterDefault`), else null. The released runtime does not read the
   * `Retry-After` header (a cross-origin embed cannot).
   */
  retryAfterSeconds: number | null;
  fieldErrors: CalculationFieldError[];
  requestId: string | null;
}

/**
 * Seconds to wait when neither the body nor the error carries a value:
 * `RATE_LIMITED` (a per-tool limit) 5; any other 429 (the platform's
 * per-minute request limit) 60; a busy or unavailable answer 30, the
 * platform's longest ordinary value. `not-ready` has none: it does not clear
 * by waiting.
 */
export const RETRY_AFTER_DEFAULTS = Object.freeze({
  rateLimited: 5,
  requestLimit: 60,
  busy: 30,
});

/** The default `retryAfterSeconds` for a kind and code, or null. */
export function retryAfterDefault(kind: CalculationErrorKind, code: string | null): number | null {
  if (kind === "rate-limited") return code === "RATE_LIMITED" ? RETRY_AFTER_DEFAULTS.rateLimited : RETRY_AFTER_DEFAULTS.requestLimit;
  if (kind === "busy") return RETRY_AFTER_DEFAULTS.busy;
  return null;
}

const RETRYABLE: ReadonlySet<CalculationErrorKind> = new Set(["rate-limited", "busy", "timeout", "network"]);

function kindOf(status: number | null, code: string | null): CalculationErrorKind {
  if (code === "PRODUCT_NOT_SUPPORTED") return "not-supported";
  if (status === null) return "unknown";
  if (status === 400 || status === 422) return "invalid-request";
  if (code === "UPSTREAM_REJECTED") return "upstream-rejected";
  if (code === "UPSTREAM_REFUSED") return "upstream-refused";
  if (code === "DEFINITION_NOT_READY") return "not-ready";
  if (status === 401) return "session-expired";
  if (status === 403) return "origin-blocked";
  if (status === 404) return "not-found";
  if (status === 413) return "too-large";
  if (status === 429) return "rate-limited";
  if (status === 503) return "busy";
  if (status === 504) return "timeout";
  if (status >= 500 && status <= 599) return "server-error";
  return "unknown";
}

function seconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Describes an error thrown by `runtime.calculate` (the released runtime's
 * error and the preview's) without reading its message. Pass the call's
 * `signal`: the released runtime reports a cancelled call as a network
 * error, and only the signal tells them apart. Anything else, including a
 * non-error value, is `"unknown"`. Never throws.
 */
export function describeCalculationError(error: unknown, options: { signal?: AbortSignal | null } = {}): CalculationErrorInfo {
  const source = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  const body = isRecord(source.rawBody) ? source.rawBody : {};
  const status = typeof source.status === "number" && Number.isInteger(source.status) ? source.status : null;
  const code = typeof source.code === "string" && source.code
    ? source.code
    : typeof body.code === "string" && body.code ? body.code : null;
  // Only a call that got no answer was aborted; a real answer keeps its kind.
  const aborted = status === null && (options.signal?.aborted === true || source.name === "AbortError");
  const kind: CalculationErrorKind = source.name === "RequestContractError"
    ? "contract-mismatch"
    : aborted
    ? "aborted"
    : status === null && code === null
      ? (source.category === "network" ? "network" : "unknown")
      : kindOf(status, code);
  const retryAfterSeconds = seconds(body.retryAfterSeconds) ?? seconds(source.retryAfterSeconds) ?? retryAfterDefault(kind, code);
  const fieldErrors: CalculationFieldError[] = [];
  if (Array.isArray(body.errors)) {
    for (const entry of body.errors) {
      if (!isRecord(entry) || typeof entry.message !== "string") continue;
      fieldErrors.push({ field: typeof entry.field === "string" && entry.field ? entry.field : null, message: entry.message });
    }
  }
  const requestId = typeof source.requestId === "string" && source.requestId
    ? source.requestId
    : typeof body.requestId === "string" && body.requestId ? body.requestId : null;
  return { kind, status, code, retryable: RETRYABLE.has(kind), retryAfterSeconds, fieldErrors, requestId };
}
