import type { PageProps, RequestContext } from 'fyrqo'
import { error } from 'fyrqo/server'

interface Row {
  name: string
  subscribed: boolean
  plan: string
  tags: string[]
  tier: string
}

/** Record 3 has record 1's defaults (apart from its name): a field's default alone cannot tell them apart. */
const RECORDS: Record<string, Row> = {
  '1': { name: 'Ada', subscribed: false, plan: 'free', tags: ['a'], tier: 'basic' },
  '2': { name: 'Bea', subscribed: true, plan: 'pro', tags: ['b', 'c'], tier: 'plus' },
  '3': { name: 'Cy', subscribed: false, plan: 'free', tags: ['a'], tier: 'basic' },
}

export function loader(ctx: RequestContext) {
  const id = ctx.params.id ?? ''
  const row = RECORDS[id]
  if (!row) throw error(404, 'No such record')
  return { id, ...row }
}

/** Answers with what it was asked to save: what a database would have been given. */
export async function action(ctx: RequestContext) {
  const data = await ctx.request.formData()
  const text = (name: string): string => String(data.get(name) ?? '')
  const proof = data.get('proof')
  return {
    received: {
      name: text('name'),
      nick: text('nick'),
      notes: text('notes'),
      memo: text('memo'),
      subscribed: data.has('subscribed'),
      news: data.has('news'),
      plan: text('plan'),
      tags: data.getAll('tags').map(String),
      tier: text('tier'),
      // An empty file field arrives as a file without a name.
      proof: proof instanceof File ? (proof.name ?? '') : '',
    },
  }
}

type Data = Row & { id: string }

export default function RecordPage(props: PageProps<Data> & { form?: { received: unknown } }) {
  const r = props.data
  return (
    <>
      <h1>Record {r.id}</h1>
      <p class="records">
        {['1', '2', '3'].map((id) => (
          <a id={`to-${id}`} href={`/records/${id}`} data-no-prefetch>
            Record {id}
          </a>
        ))}
      </p>
      <form method="post" enctype="multipart/form-data">
        <input name="name" aria-label="Name" value={r.name} />
        <input name="nick" aria-label="Nickname" />
        <textarea name="notes" aria-label="Notes">
          {r.name}
        </textarea>
        <textarea name="memo" aria-label="Memo" />
        <input type="checkbox" name="subscribed" aria-label="Subscribed" checked={r.subscribed} />
        <input type="checkbox" name="news" aria-label="News" checked />
        <select name="plan" aria-label="Plan">
          {['free', 'pro', 'team'].map((plan) => (
            <option value={plan} selected={plan === r.plan}>
              {plan}
            </option>
          ))}
        </select>
        <select name="tags" aria-label="Tags" multiple>
          {['a', 'b', 'c'].map((tag) => (
            <option value={tag} selected={r.tags.includes(tag)}>
              {tag}
            </option>
          ))}
        </select>
        {['basic', 'plus', 'max'].map((tier) => (
          <input
            type="radio"
            name="tier"
            aria-label={tier}
            value={tier}
            checked={tier === r.tier}
          />
        ))}
        <input type="file" name="proof" aria-label="Proof" />
        <button type="submit">Save</button>
      </form>
      {props.form ? <pre id="received">{JSON.stringify(props.form.received)}</pre> : null}
      {/* Something to read: the page is several screens long. */}
      <div style="block-size: 3000px" />
    </>
  )
}
