/** The server answered with an error status such as 404 or 500. */
export class HttpError extends Error {
  override name = "HttpError"
  readonly status: number
  /** The response body: parsed when it is JSON, otherwise text. */
  readonly body: unknown

  constructor(message: string, status: number, body: unknown) {
    super(message)
    this.status = status
    this.body = body
  }
}

/** No answer arrived, for example because the device is offline. */
export class NetworkError extends Error {
  override name = "NetworkError"
}

/** The answer took longer than `timeout`. */
export class TimeoutError extends Error {
  override name = "TimeoutError"
}

export interface Issue {
  readonly path: readonly PropertyKey[]
  readonly message: string
}

/** The data did not match its schema, or a path or query value cannot be used. */
export class ValidationError extends Error {
  override name = "ValidationError"
  /** "request": nothing was sent. "response": the server sent something unexpected. */
  readonly stage: "request" | "response"
  readonly issues: readonly Issue[]

  constructor(message: string, stage: "request" | "response", issues: readonly Issue[]) {
    super(message)
    this.stage = stage
    this.issues = issues
  }
}
