// Only compiled, never run.
import { HttpError, ValidationError } from "tagfetch"

export function describe(error: unknown): string | number {
  if (error instanceof HttpError) return error.status
  if (error instanceof ValidationError) {
    const stage: "request" | "response" = error.stage
    return `${stage} ${error.issues.map((issue) => issue.message).join()}`
  }
  // @ts-expect-error anything can be thrown, so it has no message yet
  return error.message
}
