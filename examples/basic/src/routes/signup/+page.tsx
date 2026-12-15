import type { PageProps } from 'fyrqo'
import { implement } from 'fyrqo/openapi'
import { signup } from '../../contracts/users.ts'

export const head = { title: 'Sign up · Fyrqo' }

/**
 * A typed form that works without JavaScript: the contract validates the post on either runtime. Invalid input
 * renders this page again with a 400, the values as typed and an error next to each field.
 */
export const action = implement(signup, async (_ctx, { body }) => ({
  welcome: `Welcome, ${body.name} (${body.age})`,
}))

export default function Signup(props: PageProps<'/signup'>) {
  const form = props.form
  return (
    <>
      <h1>Sign up</h1>
      {form?.welcome && <p role="status">{form.welcome}</p>}
      <form method="post" novalidate>
        <label>
          Name <input name="name" value={form?.values?.name ?? ''} />
        </label>
        {form?.errors?.name && <p class="error">{form.errors.name}</p>}
        <label>
          Email <input name="email" type="email" value={form?.values?.email ?? ''} />
        </label>
        {form?.errors?.email && <p class="error">{form.errors.email}</p>}
        <label>
          Age <input name="age" inputmode="numeric" value={form?.values?.age ?? ''} />
        </label>
        {form?.errors?.age && <p class="error">{form.errors.age}</p>}
        <button type="submit">Sign up</button>
      </form>
    </>
  )
}
