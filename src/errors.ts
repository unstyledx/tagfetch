export class HttpError extends Error {
  override name = "HttpError"

  constructor(message: string, readonly status: number, readonly body: unknown) {
    super(message)
  }
}

export class NetworkError extends Error {
  override name = "NetworkError"
}

export class TimeoutError extends Error {
  override name = "TimeoutError"
}

export type Issue = {
  readonly path: readonly PropertyKey[]
  readonly message: string
}

export class ValidationError extends Error {
  override name = "ValidationError"

  constructor(message: string, readonly stage: "request" | "response", readonly issues: readonly Issue[]) {
    super(message)
  }
}
