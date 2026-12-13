import PostalMime from 'postal-mime'

/**
 * Code Inbox — Cloudflare Email Worker
 *
 * Thin relay: parse the incoming mail with postal-mime, sign the JSON body
 * with HMAC-SHA256, and POST it to the Fastify backend over the tunnel.
 *
 * IMPORTANT: use `mail.from.address` (the From HEADER), not `message.from`
 * (the envelope sender). Disney+ sends via Amazon SES with a unique
 * per-message Return-Path, so the envelope sender can never be allowlisted.
 */
export default {
  async email(message, env, ctx) {
    const parser = new PostalMime()
    const mail = await parser.parse(message.raw)

    const body = JSON.stringify({
      from: mail.from?.address ?? '',
      subject: mail.subject ?? '',
      text: mail.text ?? '',
    })

    const enc = new TextEncoder()
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(env.INGEST_SECRET),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body))
    const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')

    await fetch(env.INGEST_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Ingest-Signature': `sha256=${hex}`,
      },
      body,
    })
  },
}
