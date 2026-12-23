import { job } from 'fyrqo/jobs'

export default job({ schedule: '0 2 * * *', run: (ctx) => ctx.kv.set('nightly', Date.now()) })
