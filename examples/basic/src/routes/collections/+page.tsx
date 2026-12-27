import type { HeadData, PageProps } from 'fyrqo'

export const head: HeadData = { title: 'Collections' }

const LABELS = new Map([['a', 'First']])

export const loader = async () => ({ xs: ['a', 'b', 'a'] })

export default function Page({ data }: PageProps<'/collections'>) {
  const once = new Set(data.xs)
  const at = new Map(data.xs.map((x, i) => [x, i] as const))
  return (
    <ul class={once.has('a') ? 'all' : ''}>
      {[...once].map((x) => (
        <li title={LABELS.get(x)}>
          {x} {at.get(x)} {once.size}
        </li>
      ))}
    </ul>
  )
}
