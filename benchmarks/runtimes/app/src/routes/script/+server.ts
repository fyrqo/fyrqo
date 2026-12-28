import { type EndpointHandler, json } from 'fyrqo/server'

/**
 * An endpoint that stays JavaScript in every build: neither the Rust nor the Duoryn server has a form for
 * `Object.fromEntries` over a `Map`, so both pass the request on to the JavaScript beside them.
 */
export const GET: EndpointHandler = () => json(Object.fromEntries(new Map([['hello', 'script']])))
