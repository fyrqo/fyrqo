import { defineConfig } from 'fyrqo/config'
import { sessions } from 'fyrqo/plugins'

export default defineConfig({ plugins: [sessions()] })
