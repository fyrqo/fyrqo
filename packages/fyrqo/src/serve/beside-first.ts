/** What Bun loads before the app's modules: one of their classes may extend `Response` when it is loaded. */
import { noteResponses } from './beside-response.ts'

noteResponses()
