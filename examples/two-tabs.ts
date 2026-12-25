import { authRefresh } from "tagfetch/auth-refresh"

const getToken = () => localStorage.getItem("token")

/** For servers that accept each refresh token only once: only one tab at a time refreshes. */
export const oneRefreshForAllTabs = authRefresh({
  getToken,
  refresh: () => {
    const oldToken = getToken()
    return navigator.locks.request("token-refresh", async () => {
      const token = getToken()
      if (token !== oldToken) return token // another tab was faster

      const response = await fetch("https://api.example.com/auth/refresh", { method: "POST" })
      if (response.status === 401) return null
      if (!response.ok) throw new Error("The token refresh failed")
      const { accessToken } = await response.json()
      localStorage.setItem("token", accessToken)
      return accessToken as string
    })
  },
})
