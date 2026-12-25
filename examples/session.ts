// Your app owns the token. tagfetch only asks for it.
export const session = {
  accessToken: null as string | null,

  async refresh(): Promise<string | null> {
    // Plain fetch, never the client: a call through the client would wait for itself.
    const response = await fetch("https://api.example.com/auth/refresh", {
      method: "POST",
      credentials: "include",
    })
    if (response.status === 401) return null // the session is over
    if (!response.ok) throw new Error("The token refresh failed") // not over, so try again later
    const { accessToken } = await response.json()
    session.accessToken = accessToken
    return accessToken
  },
}
