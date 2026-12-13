import 'dotenv/config'
import path from 'path'
import crypto from 'crypto'
import fs from 'fs'
import fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import rateLimit from '@fastify/rate-limit'
import cors from '@fastify/cors'

const PORT = Number(process.env.PORT) || 3050
const INGEST_SECRET = process.env.INGEST_SECRET || ''
const PUBLIC_TOKEN = process.env.PUBLIC_TOKEN || ''

const DIST_DIR = path.join(__dirname, '..', 'dist')
const DATA_DIR = path.join(__dirname, '..', 'data')
const CONFIG_DIR = path.join(__dirname, '..', 'config')
const CODES_FILE = process.env.DATA_FILE || path.join(DATA_DIR, 'codes.json')
const RULES_FILE = process.env.RULES_FILE || path.join(CONFIG_DIR, 'rules.json')

// ---------- rules ----------

interface Rules {
  senders: { allow: string[]; allowDomains: string[] }
  typeAllow: { subject: string[]; body: string[] }
  resetBlocklist: { subject: string[]; body: string[] }
  code: { pattern: string; normalize: string[] }
  expireMinutes: number
}

const DEFAULT_RULES: Rules = {
  senders: {
    allow: ['disneyplus@trx.mail2.disneyplus.com'],
    allowDomains: [],
  },
  typeAllow: {
    subject: ['passcode', 'code', 'bestatigung', 'haushalt'],
    body: ['einmaliger passcode', 'passcode', 'verifiziere', 'dein code'],
  },
  resetBlocklist: {
    subject: ['reset', 'password', 'passwort', 'forgot', 'vergessen', 'change-password', 'recover', 'wiederherstellen'],
    body: ['reset', 'password', 'passwort', 'forgot', 'vergessen', 'change-password', 'recover', 'wiederherstellen'],
  },
  code: {
    pattern: '\\b\\d{6}\\b',
    normalize: [' ', '-'],
  },
  expireMinutes: 15,
}

function loadRules(): Rules {
  try {
    const raw = fs.readFileSync(RULES_FILE, 'utf8')
    return { ...DEFAULT_RULES, ...(JSON.parse(raw) as Partial<Rules>) }
  } catch {
    return DEFAULT_RULES
  }
}

// ---------- safety filter ----------

interface IngestPayload {
  from: string
  subject: string
  text: string
}

type FilterResult = { ok: true; code: string } | { ok: false; reason: string }

function extractAddress(from: string): string {
  const m = from.match(/<?([^<>@\s]+@[^<>\s]+)>?/)
  return m ? m[1].toLowerCase().trim() : from.toLowerCase().trim()
}

function containsAny(haystack: string, needles: string[]): boolean {
  const h = haystack.toLowerCase()
  return needles.some((n) => h.includes(n.toLowerCase()))
}

function extractCode(text: string, rules: Rules): string | null {
  const pattern = new RegExp(rules.code.pattern)
  const first = text.match(pattern)
  if (first) return first[0]

  if (rules.code.normalize.length) {
    const escaped = rules.code.normalize
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('')
    const collapsed = text.replace(new RegExp(`(\\d)[${escaped}](?=\\d)`, 'g'), '$1')
    const second = collapsed.match(pattern)
    if (second) return second[0]
  }
  return null
}

function filterMail(rules: Rules, payload: IngestPayload): FilterResult {
  const from = extractAddress(payload.from || '')
  const subject = payload.subject || ''
  const text = payload.text || ''

  // 1. sender allowlist (From header address)
  const senderOk =
    rules.senders.allow.some((a) => a.toLowerCase() === from) ||
    rules.senders.allowDomains.some((d) => {
      const dom = d.toLowerCase().replace(/^\*\./, '')
      return from === dom || from.endsWith('.' + dom)
    })
  if (!senderOk) return { ok: false, reason: 'sender-not-allowed' }

  // 2. type allowlist (subject OR body)
  const typeOk =
    containsAny(subject, rules.typeAllow.subject) ||
    containsAny(text, rules.typeAllow.body)
  if (!typeOk) return { ok: false, reason: 'type-not-allowed' }

  // 3. reset blocklist (second layer)
  const reset =
    containsAny(subject, rules.resetBlocklist.subject) ||
    containsAny(text, rules.resetBlocklist.body)
  if (reset) return { ok: false, reason: 'reset-term' }

  // 4. code extraction
  const code = extractCode(text, rules)
  if (!code) return { ok: false, reason: 'no-code-found' }

  return { ok: true, code }
}

// ---------- storage ----------

interface CodeEntry {
  id: string
  code: string
  receivedAt: string
  expiresAt: string
}

let codes: CodeEntry[] = []

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
}

function loadCodes() {
  try {
    const raw = fs.readFileSync(CODES_FILE, 'utf8')
    const parsed = JSON.parse(raw) as CodeEntry[]
    const now = Date.now()
    codes = parsed.filter((c) => new Date(c.expiresAt).getTime() > now)
  } catch {
    codes = []
  }
}

function saveCodes() {
  ensureDataDir()
  const tmp = CODES_FILE + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(codes, null, 2))
  fs.renameSync(tmp, CODES_FILE)
}

function sweep() {
  const now = Date.now()
  const next = codes.filter((c) => new Date(c.expiresAt).getTime() > now)
  if (next.length !== codes.length) {
    codes = next
    saveCodes()
  }
}

function addCode(code: string, expireMinutes: number): CodeEntry {
  const now = new Date()
  const entry: CodeEntry = {
    id: crypto.randomUUID(),
    code,
    receivedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + expireMinutes * 60_000).toISOString(),
  }
  codes.push(entry)
  saveCodes()
  return entry
}

function activeCodes(): CodeEntry[] {
  sweep()
  return [...codes].sort((a, b) => (a.receivedAt < b.receivedAt ? 1 : -1))
}

// ---------- helpers ----------

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest()
  const hb = crypto.createHash('sha256').update(b).digest()
  return crypto.timingSafeEqual(ha, hb)
}

// ---------- server ----------

async function main() {
  if (!PUBLIC_TOKEN) console.error('[code-inbox] WARNING: PUBLIC_TOKEN is not set — every page will 404.')
  if (!INGEST_SECRET) console.error('[code-inbox] WARNING: INGEST_SECRET is not set — ingest will reject everything.')

  const rules = loadRules()
  const app = fastify({ logger: true })

  await app.register(cors, { origin: true })
  await app.register(rateLimit, { global: true, max: 100, timeWindow: '1 minute' })

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Robots-Tag', 'noindex, nofollow')
    reply.header('Referrer-Policy', 'no-referrer')
    reply.header('X-Content-Type-Options', 'nosniff')
  })

  // Frontend bundle assets (served publicly — they contain no secrets).
  if (fs.existsSync(DIST_DIR)) {
    await app.register(fastifyStatic, {
      root: path.join(DIST_DIR, 'assets'),
      prefix: '/assets/',
      decorateReply: false,
    })
  }

  // Keep the JSON body as a raw string so we can HMAC the exact bytes.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    done(null, body as string)
  })

  app.get('/health', async () => ({ ok: true }))

  app.post('/ingest', async (req, reply) => {
    const raw = req.body as string
    const provided = String(req.headers['x-ingest-signature'] ?? '')

    const expected =
      'sha256=' + crypto.createHmac('sha256', INGEST_SECRET).update(raw).digest('hex')

    const okSig =
      provided.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))

    if (!okSig) {
      return reply.code(401).send({ error: 'unauthorized' })
    }

    let payload: IngestPayload
    try {
      payload = JSON.parse(raw) as IngestPayload
    } catch {
      return reply.code(400).send({ error: 'invalid json' })
    }

    const result = filterMail(rules, payload)
    if (!result.ok) {
      app.log.info({ reason: result.reason, from: payload.from }, 'mail dropped')
      return reply.send({ stored: false, reason: result.reason })
    }

    addCode(result.code, rules.expireMinutes)
    return reply.send({ stored: true })
  })

  app.get('/:token', async (req, reply) => {
    const { token } = req.params as { token: string }
    if (!safeEqual(token, PUBLIC_TOKEN)) return reply.code(404).send()

    const indexFile = path.join(DIST_DIR, 'index.html')
    if (!fs.existsSync(indexFile)) return reply.code(404).send()
    return reply.type('text/html').send(fs.readFileSync(indexFile, 'utf8'))
  })

  app.get('/:token/api/codes', async (req, reply) => {
    const { token } = req.params as { token: string }
    if (!safeEqual(token, PUBLIC_TOKEN)) return reply.code(404).send()
    return reply.send(activeCodes())
  })

  app.setNotFoundHandler((_req, reply) => {
    reply.code(404).send({ error: 'not found' })
  })

  loadCodes()
  setInterval(sweep, 60_000)

  await app.listen({ port: PORT, host: '0.0.0.0' })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
