import { useCallback, useEffect, useState } from 'react'
import { fetchCodes, type CodeEntry } from '@/lib/api'
import { CodeCard } from '@/components/CodeCard'

const POLL_MS = 5000

export default function App() {
  const [codes, setCodes] = useState<CodeEntry[]>([])
  const [error, setError] = useState(false)

  const load = useCallback(async () => {
    try {
      setCodes(await fetchCodes())
      setError(false)
    } catch {
      setError(true)
    }
  }, [])

  useEffect(() => {
    load()
    const id = setInterval(load, POLL_MS)
    return () => clearInterval(id)
  }, [load])

  return (
    <div className="min-h-screen bg-muted/40">
      <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-4 px-4 py-8">
        <header className="text-center">
          <h1 className="text-xl font-semibold">Disney+ Code</h1>
          <p className="text-sm text-muted-foreground">
            {codes.length === 0
              ? 'Kein aktiver Code'
              : `${codes.length} aktiver Code${codes.length > 1 ? 's' : ''}`}
          </p>
        </header>

        {error && (
          <p className="text-center text-sm text-destructive">Konnte Codes nicht laden.</p>
        )}

        {codes.length > 0 && (
          <div className="flex flex-col gap-3">
            {codes.map((c) => (
              <CodeCard key={c.id} entry={c} />
            ))}
          </div>
        )}
      </main>
    </div>
  )
}
