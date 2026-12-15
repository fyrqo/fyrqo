import { defineService } from 'fyrqo/server'

/**
 * The web service: the pages, from `src/routes` (the default folder beside this file). It calls billing with the
 * typed client, which runs on the TypeScript runtime only.
 */
export default defineService({ portable: false })
