/**
 * Structured logs (SPEC 16). In production every console line becomes one JSON object
 * ({ level, time, msg }), which log tools can filter; in development nothing changes.
 */
import { format } from "util";

type Level = "info" | "warn" | "error";

export function jsonLine(level: Level, args: unknown[], now = new Date()): string {
  const [first, ...rest] = args;
  const err = args.find((a): a is Error => a instanceof Error);
  return JSON.stringify({
    level,
    time: now.toISOString(),
    msg: err && first === err ? err.message : format(...(args as [unknown, ...unknown[]])),
    ...(err ? { stack: err.stack } : {}),
    ...(rest.length === 0 && typeof first === "object" && first !== null && !(first instanceof Error)
      ? { data: first }
      : {}),
  });
}

export function installJsonConsole(target: Pick<Console, "log" | "info" | "warn" | "error"> = console): void {
  target.log = (...args: unknown[]) => process.stdout.write(jsonLine("info", args) + "\n");
  target.info = target.log;
  target.warn = (...args: unknown[]) => process.stdout.write(jsonLine("warn", args) + "\n");
  target.error = (...args: unknown[]) => process.stderr.write(jsonLine("error", args) + "\n");
}
