import type { APIRoute } from 'astro';
import { getInventory } from '../../lib/inventory-server';

// On demand: it proxies a live endpoint.
export const prerender = false;

/**
 * Public, read-only proxy to the dealer's inventory JSON.
 *
 * The editor preview calls this instead of the dealer site directly so it does
 * not depend on that site's CORS allow-list. The upstream URL is fixed on the
 * server; only `featured` and `limit` are accepted from the caller, and both are
 * validated, so this cannot be pointed at an arbitrary host.
 */
export const GET: APIRoute = async ({ url }) => {
	const featured = url.searchParams.get('featured') !== '0';

	const rawLimit = Number(url.searchParams.get('limit'));
	const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : undefined;

	try {
		const inventory = await getInventory({ featured, limit });

		return Response.json(inventory, {
			headers: { 'Cache-Control': 'public, max-age=60' },
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : 'No se pudo cargar el inventario';
		return Response.json({ ok: false, error: message }, { status: 502 });
	}
};
