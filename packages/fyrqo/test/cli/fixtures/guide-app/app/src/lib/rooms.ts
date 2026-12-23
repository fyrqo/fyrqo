import type { User } from './users.ts'

/** The lobby is for everybody, `staff` for admins. */
export async function mayJoin(user: User, room: string): Promise<boolean> {
  return room === 'lobby' || (room === 'staff' && user.role === 'admin')
}
