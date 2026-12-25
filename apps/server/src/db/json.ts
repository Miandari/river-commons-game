// JSON columns: text in the database, values in TypeScript.

export function toJson(value: unknown): string | null {
  return value === undefined || value === null ? null : JSON.stringify(value);
}

export function fromJson<T>(text: string | null): T | null {
  return text === null ? null : (JSON.parse(text) as T);
}

export const bit = (value: boolean): 0 | 1 => (value ? 1 : 0);
