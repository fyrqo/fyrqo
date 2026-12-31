import type { HeadData } from 'fyrqo'
import { Read } from '../../components/Read.tsx'

export const head: HeadData = { title: 'Values read by functions' }

export default function Reads({ url }: { url: URL }) {
  return (
    <main>
      <Read rows={Number(url.searchParams.get('rows'))} />
    </main>
  )
}
