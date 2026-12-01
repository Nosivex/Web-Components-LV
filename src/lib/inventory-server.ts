// SERVER ONLY: loads inventory from the dealer site's inventory-json.asp.
//
// Used by /api/inventory (which the editor island calls) and directly by
// <CodeComponent />. The endpoint itself lives in the dealer site's project; see
// inventory-json.asp there for the shape and the query parameters.

import { DEFAULT_INVENTORY_URL, type InventoryRequest, type InventoryResponse } from './inventory';

const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 8_000;

const cache = new Map<string, { value: InventoryResponse; at: number }>();

function inventoryUrl(): string {
	return (import.meta.env.INVENTORY_URL as string | undefined)?.trim() || DEFAULT_INVENTORY_URL;
}

/**
 * Same units the dealer site's featured carousel shows, in a stable order.
 *
 * Cached for a minute per request shape: the endpoint is public and cheap, but
 * a page with several components, or an editor recompiling repeatedly, would
 * otherwise hit the dealer site on every pass.
 */
export async function getInventory(request: InventoryRequest): Promise<InventoryResponse> {
	const key = `${request.featured ? 1 : 0}:${request.limit ?? 0}`;
	const hit = cache.get(key);

	if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
		return hit.value;
	}

	const url = new URL(inventoryUrl());
	if (!request.featured) url.searchParams.set('featured', '0');
	if (request.limit) url.searchParams.set('limit', String(request.limit));

	const response = await fetch(url, {
		headers: { Accept: 'application/json' },
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
	});

	if (!response.ok) {
		throw new Error(`El sitio del dealer respondió ${response.status}`);
	}

	const body = (await response.json()) as InventoryResponse;

	if (!body || body.ok !== true || !Array.isArray(body.units)) {
		throw new Error(body?.error ?? 'Respuesta de inventario no válida');
	}

	cache.set(key, { value: body, at: Date.now() });
	return body;
}
