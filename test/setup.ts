/* The shared test preload (protocol 2.104.0): the running app's environment never reaches a test. */
import 'kehikot-module-protocol/testing/setup'

import { GlobalRegistrator } from '@happy-dom/global-registrator'

/* Bun's own networking, kept: a test that serves and fetches over loopback (the speed test's) needs Bun's
   fetch, Response and abort signals, not the DOM's stand-ins, which Bun's server and fetch refuse. */
const NET = ['fetch', 'Request', 'Response', 'Headers', 'AbortController', 'AbortSignal'] as const
const bun = Object.fromEntries(NET.map((name) => [name, globalThis[name]]))

/* A document for the tests that render one; the pure tests do not care. */
GlobalRegistrator.register()

Object.assign(globalThis, bun)

/*
 * The page's own streams, where no server is: a page rendered here has nobody at `/api/…/events`. The
 * protocol reads a stream with `fetch` since 2.152.0, and a stream that cannot connect asks `/healthz`
 * and puts up "Monitor's own server is not answering", which is true of a test but is not what a
 * rendering test is about. So a page's own stream door (a relative `…/events`) is answered with a held
 * stream that has said nothing yet. A test that serves a real stream assigns its own `fetch`.
 */
import { afterEach } from 'bun:test'
import { resetServerStanding } from 'kehikot-module-protocol/client'

const network = globalThis.fetch
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input)
  if (url.startsWith('/') && new URL(url, 'http://127.0.0.1').pathname.endsWith('/events')) {
    const body = new ReadableStream<Uint8Array>({ start: () => {} })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  }
  return network(input, init)
}) as typeof fetch

/* What a page learnt of its server is that test's, not the next file's. */
afterEach(() => resetServerStanding())
