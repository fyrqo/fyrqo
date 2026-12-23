export interface User {
  id: string
  name: string
  role: 'admin' | 'member'
}

const users: User[] = [
  { id: 'ada', name: 'Ada', role: 'admin' },
  { id: 'ben', name: 'Ben', role: 'member' },
]

export async function findUser(id: string): Promise<User | undefined> {
  return users.find((user) => user.id === id)
}
