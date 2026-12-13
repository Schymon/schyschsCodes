export interface CodeEntry {
  id: string
  code: string
  receivedAt: string
  expiresAt: string
}

// In dev the frontend runs on Vite (:5173) and the API on Fastify (:3000).
// In production both are same-origin behind the tunnel, so use relative paths.
const API_BASE = import.meta.env.DEV ? 'http://localhost:3050' : ''

function getToken(): string {
  // The page is served at /<token> or /<token>/…
  return window.location.pathname.split('/').filter(Boolean)[0] ?? ''
}

export async function fetchCodes(): Promise<CodeEntry[]> {
  const token = getToken()
  if (!token) return []
  const res = await fetch(`${API_BASE}/${encodeURIComponent(token)}/api/codes`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as CodeEntry[]
}
