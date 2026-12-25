import { createClient } from "tagfetch"
import { authRefresh } from "tagfetch/auth-refresh"
import { retry } from "tagfetch/retry"
import { session } from "./session.js"

export const client = createClient({
  baseURL: "https://api.example.com",
  plugins: [
    authRefresh({
      getToken: () => session.accessToken,
      refresh: session.refresh,
      onExpired: logOut,
    }),
    retry(),
  ],
})

export function logOut() {
  session.accessToken = null
  client.clear() // the next user must not see this user's data
  // Go to the login page here.
}
