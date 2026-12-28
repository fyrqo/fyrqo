/** What Bun loads before the app's modules: one of their classes may extend `Response` when it is loaded. */
import { noteResponses, standardText } from '#config/made'

noteResponses({ typeOf: standardText })
