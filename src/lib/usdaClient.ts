export type UsdaFood = {
  name: string;
  brand?: string;
  calories: number; // kcal per 100g
  proteinGram: number; // g per 100g
};

export type UsdaResult = {
  foods: UsdaFood[];
  source: 'usda' | 'off' | 'fallback';
};

/**
 * Search USDA FDC via the same-origin /api/usda/foods proxy (server holds the
 * FDC key; client never sees it). Never throws: on empty query / network /
 * HTTP error returns { foods: [], source: 'fallback' }.
 */
export async function searchFoods(query: string): Promise<UsdaResult> {
  const q = query.trim();
  if (!q) return { foods: [], source: 'fallback' };
  try {
    const res = await fetch(`/api/usda/foods?q=${encodeURIComponent(q)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`USDA proxy ${res.status}`);
    const data = (await res.json()) as Partial<UsdaResult>;
    const source = data.source === 'usda' || data.source === 'off' ? data.source : 'fallback';
    return {
      foods: Array.isArray(data.foods) ? data.foods : [],
      source,
    };
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[usdaClient] proxy search failed, falling back to empty:', err);
    return { foods: [], source: 'fallback' };
  }
}
