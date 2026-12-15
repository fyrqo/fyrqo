import { defineConfig } from 'fyrqo/config'
import { tenant } from './src/tenant.ts'

export default defineConfig({ plugins: [tenant({ header: 'x-tenant' })] })
