/** Run fn, expect it to fail, and return every message in the error chain joined together. */
export async function errorText(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (e) {
    const parts: string[] = [];
    let cur: unknown = e;
    while (cur instanceof Error) {
      parts.push(cur.message);
      cur = (cur as Error & { cause?: unknown }).cause;
    }
    return parts.join(" | ");
  }
  throw new Error("Expected the call to fail, but it succeeded");
}
