import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ adapter: cloudflareAdapter() })
