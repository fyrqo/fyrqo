import { expect, spyOn, test } from 'bun:test'
import { parseArgs, withDeployArgs } from '../../src/serve/args.ts'

test('--jobs, then FYRQO_JOBS, then server.jobs, then on', () => {
  expect(parseArgs(['--jobs', 'only'])).toEqual({ jobs: 'only' })
  expect(parseArgs(['--jobs=off'])).toEqual({ jobs: 'off' })
  expect(() => parseArgs(['--jobs', 'sometimes'])).toThrow('--jobs must be on, off or only')
  const saved = process.env.FYRQO_JOBS
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    delete process.env.FYRQO_JOBS
    expect(withDeployArgs({}).jobs).toBe('on')
    expect(withDeployArgs({ jobs: 'off' }).jobs).toBe('off')
    process.env.FYRQO_JOBS = 'only'
    expect(withDeployArgs({ jobs: 'off' }).jobs).toBe('only')
    expect(withDeployArgs({ jobs: 'off' }, ['--jobs', 'on']).jobs).toBe('on')
    process.env.FYRQO_JOBS = 'never'
    expect(withDeployArgs({ jobs: 'off' }).jobs).toBe('off')
    expect(String(warn.mock.calls[0]?.[0])).toContain('FYRQO_JOBS="never" is not on, off or only')
  } finally {
    warn.mockRestore()
    if (saved === undefined) delete process.env.FYRQO_JOBS
    else process.env.FYRQO_JOBS = saved
  }
})
