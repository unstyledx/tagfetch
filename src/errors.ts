export class HttpError extends Error {
  override name = "HttpError"
  readonly status: number
  readonly body: unknown

  constructor(message: string, status: number, body: unknown) {
    super(message)
    this.status = status
    this.body = body
  }
}

export class NetworkError extends Error {
  override name = "NetworkError"
}

export class TimeoutError extends Error {
  override name = "TimeoutError"
}

export interface Issue {
  readonly path: readonly PropertyKey[]
  readonly message: string
}

export class ValidationError extends Error {
  override name = "ValidationError"
  readonly stage: "request" | "response"
  readonly issues: readonly Issue[]

  constructor(message: string, stage: "request" | "response", issues: readonly Issue[]) {
    super(message)
    this.stage = stage
    this.issues = issues
  }
}
