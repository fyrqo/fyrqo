/** Fields of forms with a value, for an app whose server is in Duoryn (`duoryn-around.test.ts`). */
export const FORM_FILES = {
  'src/routes/+page.tsx': `import type { PageProps } from 'fyrqo'
import { For, Show } from 'fyrqo'
const PLACES = [
  { id: 'th', name: 'Thailand <b>' },
  { id: 'in', name: 'India' },
  { id: 'a&b', name: 'A & B' },
]
const Places = (props: { of?: string | undefined; many: string[] }) => (
  <select name="place" value={props.of} class="pick">
    <option value="">Choose “one”</option>
    <For each={PLACES}>{(place) => <option value={place.id} disabled={place.id === 'in'}>{place.name}</option>}</For>
    <optgroup label="More">
      {props.many.map((one) => <option>{one}</option>)}
      <Show when={props.many.length > 1}><option value={props.many.length}>{props.many.length} of them</option></Show>
    </optgroup>
    <option> none
      <b>of</b> these &amp; those </option>
  </select>
)
export default function Page({ url }: PageProps) {
  const of = url.searchParams.get('of') ?? undefined
  const all = url.searchParams.getAll('all')
  const n = Number(url.searchParams.get('n') ?? 2)
  return (
    <form>
      <Places of={of} many={all} />
      <select value={of}><option selected>th</option><option value="in" selected={n > 2}>in</option><option value={of}>of</option></select>
      <select multiple value={all}><option value="a">A</option><option value="b">B</option><option>{all[0]}</option><option value={all[1]}>second {n} {' x  y '}</option></select>
      <select value={n}><option value={1}>1</option><option value="2">2</option><option value={n * 2}>{n}</option></select>
      <select value="b"><option value="a" selected>A</option><option value={'b'}>B</option></select>
      <select name="plain"><option selected={n === 2}>A</option><option value={of}>{of}</option></select>
      <select value={String(n > 2)}><option>true</option><option value="false">no</option></select>
      <textarea name="a" value={of} rows={3}>else {n}</textarea>
      <textarea value={n} />
      <textarea value={'\\n' + (of ?? '')} />
      <textarea value="</textarea>" />
    </form>
  )
}
`,
}

export const FORM_PATHS = [
  '/',
  '/?of=',
  '/?of=th&n=1',
  '/?of=in&all=a&n=2',
  '/?of=a%26b&all=b&all=2&n=3',
  '/?of=A+%26+B&all=a&all=b&all=c',
  '/?of=none+of+these+%26+those&n=0',
  '/?of=%0Aline&all=%3Cb%3E&all=x+y',
  '/?of=%3Cb%3E&all=%3Cb%3E',
  '/?of=second+2+x+y&all=second+2+x+y&all=%26amp%3B',
]
