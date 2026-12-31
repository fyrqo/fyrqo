import { afterAll, expect, test } from 'bun:test'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { islandLines } from '../../src/cli/island-report.ts'
import { LoadingReport } from '../../src/cli/loading-report.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const words = (n: number, seed: string) =>
  JSON.stringify(Array.from({ length: n }, (_, i) => Bun.hash(`${seed}${i}`).toString(36)))

test('each island module with its reason, its routes, and the JavaScript that only it brings', async () => {
  const root = create({
    'package.json': JSON.stringify({ dependencies: { charts: '1' } }),
    'node_modules/charts/package.json': JSON.stringify({ name: 'charts', main: './index.js' }),
    'node_modules/charts/index.js': `export const all = ${words(900, 'chart')}`,
    'src/words.ts': `export const both = ${words(300, 'both')}`,
    'src/Chart.tsx': `import { all } from 'charts'
import { both } from './words.ts'
export function Chart() {
  return <button onClick={() => alert(all[both.length])}>Draw</button>
}`,
    'src/Small.tsx': `import { signal } from 'fyrqo'
import { both } from './words.ts'
export const Small = () => {
  const n = signal(0)
  return <p>{both[n()]}</p>
}`,
    'src/routes/+page.tsx': `import { Chart } from '../Chart.tsx'
import { Small } from '../Small.tsx'
export default function Home() { return <main><Chart /><Small /></main> }`,
    'src/routes/small/+page.tsx': `import { Small } from '../../Small.tsx'
export default function Page() { return <Small /> }`,
  })
  const loading = new LoadingReport()
  await build(await loadConfig(root, 'production'), { loading })
  const [chart, small, ...more] = loading.islands ?? []
  expect(more).toEqual([])
  expect(chart).toMatchObject({
    file: 'src/Chart.tsx',
    components: [{ component: 'Chart', by: 'onClick', line: 4 }],
    routes: ['/'],
  })
  expect(small).toMatchObject({
    file: 'src/Small.tsx',
    components: [{ component: 'Small', by: 'signal()', line: 4 }],
    routes: ['/', '/small'],
  })
  // The package is in the chart's own part. What both use is in neither, and the size of each still counts it.
  expect(chart?.parts[0]?.from).toBe('charts')
  for (const island of [chart, small]) {
    expect(island?.parts.map((p) => p.from)).not.toContain('src/words.ts')
    expect((island?.brotli ?? 0) - (island?.own ?? 0)).toBeGreaterThan(1000)
  }
  expect(chart?.own).toBeGreaterThan(5 * (small?.own ?? 0))
  const lines = islandLines(loading.islands ?? [])
  expect(lines[1]).toMatch(
    /^ {2}src\/Chart\.tsx · adds [\d.]+ KiB of [\d.]+ KiB · most from charts$/,
  )
  expect(lines[2]).toBe('    Chart · onClick, line 4')
  // Most of the small one is its own file: nothing else is to blame.
  expect(small?.parts[0]?.from).toBe('src/Small.tsx')
  expect(lines[3]).toMatch(/^ {2}src\/Small\.tsx · adds [\d.]+ KiB of [\d.]+ KiB$/)
})
