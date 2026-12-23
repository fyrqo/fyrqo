import { sessions } from 'fyrqo/plugins'
import { defineService } from 'fyrqo/server'

export default defineService({ plugins: [sessions()] })
