export type UsdaFood = {
  name: string;
  brand?: string;
  calories: number; // kcal per 100g
  proteinGram: number; // g per 100g
};

export type UsdaResult = {
  foods: UsdaFood[];
  source: 'usda' | 'fallback';
};

const FDC_SEARCH_URL = 'https://api.nal.usda.gov/fdc/v1/foods/search';

function nutrientValue(foodNutrients: any[], nutrientId: number): number {
  const n = foodNutrients.find((x) => x.nutrientId === nutrientId || x.nutrient?.id === nutrientId);
  return n ? Number(n.value || n.amount || 0) : 0;
}

function mapFdcFoods(foods: any[]): UsdaFood[] {
  return foods.map((f) => ({
    name: f.description || f.name || 'Unknown food',
    brand: f.brandOwner || f.brand || undefined,
    calories: Math.round(nutrientValue(f.foodNutrients, 1008)), // Energy
    proteinGram: Math.round(nutrientValue(f.foodNutrients, 1003) * 10) / 10, // Protein
  }));
}

async function fetchUsdaPage(apiKey: string, query: string): Promise<UsdaFood[]> {
  const url = `${FDC_SEARCH_URL}?api_key=${encodeURIComponent(apiKey)}&query=${encodeURIComponent(query)}&pageSize=5`;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`USDA FDC search ${res.status}`);
  const data = (await res.json()) as { foods?: any[] };
  return mapFdcFoods(data.foods ?? []);
}

/**
 * Search USDA FDC for a dish, with retry + graceful fallback.
 * Never throws to the caller: on key missing / network / HTTP error returns
 * { foods: [], source: 'fallback' }.
 */
export async function searchFoods(query: string): Promise<UsdaResult> {
  const apiKey = process.env.USDA_FDC_KEY;
  if (!apiKey || !query.trim()) {
    return { foods: [], source: 'fallback' };
  }
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const foods = await fetchUsdaPage(apiKey, query.trim());
      return { foods, source: 'usda' };
    } catch (err) {
      lastErr = err;
      // small backoff before retry
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    }
  }
  // eslint-disable-next-line no-console
  console.warn('[usdaClient] FDC search failed, falling back to empty:', lastErr);
  return { foods: [], source: 'fallback' };
}
