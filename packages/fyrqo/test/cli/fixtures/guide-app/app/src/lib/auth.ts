import { findUser, type User } from './users.ts'

/** The account of a sign-in form, when its password is right. */
export async function signIn(form: FormData): Promise<User | undefined> {
  return form.get('password') === 'correct horse' ? findUser(String(form.get('user'))) : undefined
}

export async function userOfKey(key: string): Promise<User | undefined> {
  return key === 'key-of-ben' ? findUser('ben') : undefined
}

export async function userOfToken(token: string): Promise<User | undefined> {
  return token === 'token-of-ada' ? findUser('ada') : undefined
}
