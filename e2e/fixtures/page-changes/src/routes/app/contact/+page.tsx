import type { PageProps, RequestContext } from 'fyrqo'

export const head = { title: 'Contact' }

export async function action(ctx: RequestContext) {
  const form = await ctx.request.formData()
  const email = String(form.get('email') ?? '')
  return email.includes('@') ? { error: '', sent: email } : { error: 'Enter an e-mail address' }
}

export default function Contact(props: PageProps & { form?: { error: string; sent?: string } }) {
  return (
    <>
      <h1>Contact</h1>
      {props.form?.sent ? <p role="status">Sent as {props.form.sent}</p> : null}
      <form method="post">
        <input name="email" aria-label="E-mail" />
        {props.form?.error ? <p role="alert">{props.form.error}</p> : null}
        <textarea name="message" aria-label="Message" />
        <button type="submit">Send</button>
      </form>
    </>
  )
}
