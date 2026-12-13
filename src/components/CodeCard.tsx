import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import type { CodeEntry } from '@/lib/api'

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime()
  const now = Date.now()
  const diff = Math.max(0, Math.round((now - then) / 1000))
  if (diff < 5) return 'gerade eben'
  if (diff < 60) return `vor ${diff} s`
  const mins = Math.floor(diff / 60)
  if (mins < 60) return `vor ${mins} min`
  const hours = Math.floor(mins / 60)
  return `vor ${hours} h`
}

export function CodeCard({ entry }: { entry: CodeEntry }) {
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(entry.code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard unavailable (e.g. non-HTTPS context) — ignore.
    }
  }

  return (
    <Card className="w-full">
      <CardContent className="flex items-center justify-between gap-4 p-4 pt-4">
        <div className="flex flex-col">
          <span className="font-mono text-4xl font-bold tabular-nums tracking-[0.3em]">
            {entry.code}
          </span>
          <span className="mt-1 text-sm text-muted-foreground">
            {relativeTime(entry.receivedAt)}
          </span>
        </div>
        <Button variant="outline" size="icon" onClick={copy} aria-label="Code kopieren">
          {copied ? <Check className="text-green-600" /> : <Copy />}
        </Button>
      </CardContent>
    </Card>
  )
}
