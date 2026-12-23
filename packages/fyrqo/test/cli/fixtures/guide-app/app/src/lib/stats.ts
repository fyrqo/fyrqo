export async function getShop(): Promise<{ name: string }> {
  return { name: 'Tees' }
}

/** Visits a day: slow, so pages show it when it is there. */
export async function getStats(): Promise<{ date: string; visits: number }[]> {
  return [
    { date: '2026-12-01', visits: 120 },
    { date: '2026-12-02', visits: 180 },
  ]
}

export async function getWeather(city: string): Promise<{ temp: number }> {
  return { temp: city === 'Oslo' ? -3 : 12 }
}
