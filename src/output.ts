import type { Execution } from "./sandbox.ts";

export const RESULT_CAP = 20_000;
export const LOG_CAP = 4_000;
export const OUTPUT_BUDGET = 12_000;
const STRING_CAP = 3_000;
const ARRAY_CAP = 100;
const CUT_LIMIT = 5;
const count = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
/** api_notes keeps at most this many distinct notes, each at most API_NOTE_CAP characters of JSON. */
export const API_NOTE_LIMIT = 3;
const API_NOTE_CAP = 600;
const PATH_CAP = 120;
/** A suggested_monitor whose JSON runs longer than this is left out; the note beside it stays. */
const SUGGESTION_CAP = 1_500;

/** What the API said about one read of a program: the route, its note and any suggested_monitor. */
export interface ApiNote {
  path: string;
  note?: string;
  suggested_monitor?: Record<string, unknown>;
}

/** `text` cut so its JSON string, quotes aside, is at most `cap` characters: an escaped character can cost six. */
function capped(text: string, cap: number): string {
  const limit = Math.min(text.length, cap);
  let jsonLen = 0;
  let i = 0;
  while (i < limit) {
    const code = text.charCodeAt(i);
    let cost = 1;
    let step = 1;
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) {
      cost = 2;
    } else if (code < 0x20) {
      cost = 6;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < limit ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        cost = 2;
        step = 2;
      } else {
        cost = 6;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      cost = 6;
    }
    if (jsonLen + cost > cap) break;
    jsonLen += cost;
    i += step;
  }
  return i === text.length ? text : text.slice(0, i);
}

/**
 * The API notes a result carries, in the order the API sent them: distinct, capped in count and size, and kept apart
 * from the output budget. Past API_NOTE_LIMIT, notes with a suggested_monitor stay first, then the latest.
 */
export function apiNotes(raw: unknown): ApiNote[] {
  if (!Array.isArray(raw)) return [];
  const notes: ApiNote[] = [];
  for (const item of raw.slice(0, 100)) {
    if (item === null || typeof item !== "object") continue;
    const { path, note, suggested_monitor } = item as Record<string, unknown>;
    const text = typeof note === "string" && note.trim() !== "" ? capped(note, API_NOTE_CAP) : undefined;
    const suggestion =
      suggested_monitor !== null &&
      typeof suggested_monitor === "object" &&
      !Array.isArray(suggested_monitor) &&
      JSON.stringify(suggested_monitor).length <= SUGGESTION_CAP
        ? (suggested_monitor as Record<string, unknown>)
        : undefined;
    if (text === undefined && suggestion === undefined) continue;
    const same = text === undefined ? undefined : notes.find((kept) => kept.note === text);
    if (same) {
      if (suggestion && !same.suggested_monitor) same.suggested_monitor = suggestion;
      continue;
    }
    notes.push({
      path: typeof path === "string" ? capped(path, PATH_CAP) : "",
      ...(text === undefined ? {} : { note: text }),
      ...(suggestion ? { suggested_monitor: suggestion } : {}),
    });
  }
  if (notes.length <= API_NOTE_LIMIT) return notes;
  const suggestions = notes.filter((n) => n.suggested_monitor).slice(-API_NOTE_LIMIT);
  const room = API_NOTE_LIMIT - suggestions.length;
  const latest = room > 0 ? notes.filter((n) => !n.suggested_monitor).slice(-room) : [];
  const kept = new Set([...suggestions, ...latest]);
  return notes.filter((n) => kept.has(n));
}
/** What execute promises about its output, written from the caps renderExecution applies. */
export const OUTPUT_LIMITS = `${count(OUTPUT_BUDGET)} characters of output in total, ${count(STRING_CAP)} per string, and ${count(ARRAY_CAP)} items per array`;

/** Output truncation drops rows the API returned, so the page's own next_cursor would skip them. */
const RECOVERY =
  "The output budget cut this result; the API did not. truncated_arrays lists each cut array with its returned and total rows. Rerun the same call with the same cursor, limit and filters, and return fewer fields (map rows to the fields the answer needs). Do not follow next_cursor from this result: it points past rows that were not shown. If a smaller page is needed, restart pagination from the first page with the smaller limit.";

const CONTROL = [
  "state",
  "status",
  "error",
  "code",
  "message",
  "status_url",
  "next_cursor",
  "cursor",
  "has_more",
  "window",
  "request_id",
  "id",
  "video_id",
  "eta_seconds",
  "next_poll_seconds",
  "retry_after_seconds",
  "retry_after",
  "gate",
  "unlock",
  "doc_url",
  "param",
  "received",
  "allowed",
  "example",
  "retryable",
  "details",
  "job",
  "action",
  "premium_job",
  "existing",
  "quote",
  "charge",
  "rows_charged",
  "limit",
  "freshness",
];
const CONTROL_PRIORITY = new Map<string, number>(CONTROL.map((key, index) => [key, index]));
const DEFAULT_PRIORITY = CONTROL.length;
const priority = (key: string): number => CONTROL_PRIORITY.get(key) ?? DEFAULT_PRIORITY;

/** An empty answer: nothing, or an object whose every top-level array came back empty. */
function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value !== "object") return false;
  const values = Object.values(value);
  if (values.length === 0) return true;
  const arrays = values.filter(Array.isArray);
  return arrays.length > 0 && arrays.every((array) => array.length === 0);
}

/** A resolve ask the program handed back for the user to pick from. */
function isAsk(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Boolean((value as { ask?: unknown }).ask);
}

export interface RenderOptions {
  callId?: string;
  /** Key name for execution log lines in the rendered JSON envelope. Defaults to `'logs'`. */
  logsKey?: "logs" | "lines";
  /** Optional sink filled with the rendered truncation flag so callers avoid re-parsing the JSON string. */
  out?: { truncated: boolean };
}

/**
 * Bound data without slicing JSON, retaining outcome and continuation fields before bulk arrays.
 * `call_id` names the call when the outcome is an error, empty, truncated or a resolve ask, the cases arcmira_feedback is for.
 */
export function renderExecution(execution: Execution, options: RenderOptions = {}): string {
  let budget = OUTPUT_BUDGET;
  let truncated = execution.truncated ?? false;
  let cuts = [...(execution.truncated_arrays ?? [])];
  function bounded(value: unknown, depth = 0, path = ""): unknown {
    if (
      value === null ||
      value === undefined ||
      typeof value === "boolean" ||
      typeof value === "number"
    )
      return value ?? null;
    if (typeof value === "string") {
      const size = Math.max(0, Math.min(budget, STRING_CAP));
      const text = value.slice(0, size);
      budget -= text.length;
      if (text.length < value.length) truncated = true;
      return text;
    }
    if (depth > 8 || budget <= 0) {
      truncated = true;
      return null;
    }
    if (Array.isArray(value)) {
      const items = [];
      for (const item of value) {
        if (budget <= 0 || items.length >= ARRAY_CAP) {
          truncated = true;
          if (cuts.length < CUT_LIMIT)
            cuts.push({ path, returned: items.length, total: value.length });
          break;
        }
        budget -= 4;
        items.push(bounded(item, depth + 1, `${path}[${items.length}]`));
      }
      return items;
    }
    if (typeof value === "object") {
      const rec = value as Record<string, unknown>;
      const keys = Object.keys(rec);
      let hasControl = false;
      for (let i = 0; i < keys.length; i++) {
        if (CONTROL_PRIORITY.has(keys[i]!)) {
          hasControl = true;
          break;
        }
      }
      if (hasControl) keys.sort((a, b) => priority(a) - priority(b));
      const result: Record<string, unknown> = {};
      let kept = 0;
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        if (key.length > 120) {
          truncated = true;
          continue;
        }
        if (budget <= 0 || kept >= 100) {
          truncated = true;
          break;
        }
        budget -= key.length + 4;
        result[key] = bounded(rec[key], depth + 1, `${path}.${key}`);
        kept += 1;
      }
      return result;
    }
    return bounded(String(value), depth, path);
  }
  const outcome = execution.ok
    ? { value: bounded(execution.value, 0, "value") }
    : { error: bounded(execution.error, 0, "error") };
  // Outside the output budget, so a large value never cuts what the API said; the RESULT_CAP fallback keeps it too.
  const notes = apiNotes(execution.api_notes);
  const logsKey = options.logsKey ?? "logs";
  const envelope: Record<string, unknown> = {
    ok: execution.ok,
    ...outcome,
    ...(notes.length ? { api_notes: notes } : {}),
    calls: execution.calls,
    ...(execution.calls_started === undefined ? {} : { calls_started: execution.calls_started, in_flight: execution.in_flight }),
    outcome_uncertain: execution.outcome_uncertain,
    rate_limit: execution.rate_limit,
    api_build: execution.api_build,
    truncated,
    ...(truncated ? { truncated_arrays: cuts, recovery: RECOVERY } : {}),
    ...(options.callId && (!execution.ok || truncated || isEmpty(execution.value) || isAsk(execution.value)) ? { call_id: options.callId } : {}),
    [logsKey]: execution.lines,
    logs_truncated: execution.logs_truncated,
  };
  // Escaped strings can cost six JSON characters per source character.
  let text = JSON.stringify(envelope);
  if (text.length > RESULT_CAP) {
    budget = 1_500;
    cuts = [...(execution.truncated_arrays ?? [])];
    if (execution.ok) envelope.value = bounded(execution.value, 0, "value");
    else envelope.error = bounded(execution.error, 0, "error");
    envelope.truncated_arrays = cuts;
    envelope.recovery = RECOVERY;
    envelope[logsKey] = [];
    envelope.logs_truncated =
      execution.lines.length > 0 || execution.logs_truncated;
    envelope.truncated = true;
    truncated = true;
    if (options.callId) envelope.call_id = options.callId;
    text = JSON.stringify(envelope);
  }
  if (options.out) options.out.truncated = truncated;
  return text;
}
