import { type EndpointHandler, json } from 'fyrqo/server'

/** The smallest answer: what a request costs before the app does anything. */
export const GET: EndpointHandler = () => json({ hello: 'world' })
