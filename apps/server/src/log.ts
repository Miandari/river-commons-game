// A small logger: one line per message, with the time and the level. Tests pass a logger that
// keeps the lines instead of printing them.

export type LogLevel = 'info' | 'warn' | 'error';

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  /** `error` is printed with its stack, for the server's log only (never sent to a browser). */
  error(message: string, error?: unknown): void;
}

export interface LogLine {
  level: LogLevel;
  message: string;
}

export function consoleLogger(): Logger {
  const line = (level: LogLevel, message: string) => `${new Date().toISOString()} ${level.padEnd(5)} ${message}`;
  return {
    info: (message) => console.log(line('info', message)),
    warn: (message) => console.warn(line('warn', message)),
    error: (message, error) => console.error(line('error', message) + (error === undefined ? '' : `\n${describeError(error)}`)),
  };
}

/** A logger that keeps every line in `lines`, for tests. */
export function memoryLogger(): Logger & { lines: LogLine[] } {
  const lines: LogLine[] = [];
  return {
    lines,
    info: (message) => lines.push({ level: 'info', message }),
    warn: (message) => lines.push({ level: 'warn', message }),
    error: (message, error) => lines.push({ level: 'error', message: error === undefined ? message : `${message}: ${describeError(error)}` }),
  };
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`;
  return String(error);
}
