import { ValidationError, type Issue } from "./errors.js"

// Copied from the Standard Schema specification, which allows it, to avoid a dependency.
export type Schema<Input = unknown, Output = Input> = {
  readonly "~standard": {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) => SchemaResult<Output> | Promise<SchemaResult<Output>>
    readonly types?: { readonly input: Input; readonly output: Output } | undefined
  }
}

type SchemaResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | {
      readonly issues: readonly {
        readonly message: string
        readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined
      }[]
    }

export function type<T>(): Schema<T> {
  return {
    "~standard": {
      version: 1,
      vendor: "tagfetch",
      validate: (value) => ({ value: value as T }),
    },
  }
}

export async function check(
  schema: Schema | undefined,
  value: unknown,
  stage: "request" | "response",
  what: string,
): Promise<unknown> {
  if (!schema) return value
  const result = await schema["~standard"].validate(value)
  if (!result.issues) return result.value

  const issues: Issue[] = result.issues.map((issue) => ({
    path: (issue.path ?? []).map((part) => (typeof part === "object" ? part.key : part)),
    message: issue.message,
  }))
  const details = issues.map((issue) =>
    issue.path.length ? `${issue.path.map(String).join(".")}: ${issue.message}` : issue.message,
  )
  throw new ValidationError(`${what} is not valid. ${details.join("; ")}`, stage, issues)
}
