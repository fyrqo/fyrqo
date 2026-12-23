import { contract, s } from 'fyrqo/openapi'

const Item = s.object({ id: s.string(), name: s.string() }).named('Item')

export const listItems = contract({
  method: 'GET',
  path: '/api/items',
  responses: { 200: s.array(Item) },
})

export const createItem = contract({
  method: 'POST',
  path: '/api/items',
  body: Item,
  responses: { 201: Item },
})
