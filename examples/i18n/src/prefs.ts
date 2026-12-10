import { preference } from 'fyrqo/store'

export const textSize = preference('textSize', { values: ['normal', 'large'], default: 'normal' })
