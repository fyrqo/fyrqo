export interface Product {
  id: string
  name: string
  price: number
}

/** What anybody may see of a product. */
export async function publicProduct(id: string): Promise<Pick<Product, 'name' | 'price'>> {
  return { name: `Product ${id}`, price: 29 }
}
