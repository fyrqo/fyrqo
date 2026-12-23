import { preference } from 'fyrqo/store'

export const theme = preference('theme', { values: ['light', 'dark', 'sepia'], default: 'light' })
