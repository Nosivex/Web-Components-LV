// Real dealer-site data for component previews (calendar events, testimonials).
//
// On a dealer site, some widgets are the platform's own jQuery plugins
// (/js/ds-events-Pro.js, /js/ds-testimonials-widget.min.js). They do not receive
// data from the server: in the browser they call a RELATIVE url, e.g.
//
//   GET /default.asp?page=xjsEventsJson&calendarIDs=12589&startdate=9/4/2026
//   GET /src/util/xxFeaturedSurveys.asp?amount=4
//
// and print the result with the template the component's JS gives them. That
// url works on the dealer's own domain. Inside a preview it resolves against
// THIS site (a 404), so the widget never gets any data.
//
// This does not change the component. Its JS stays exactly what the dealer
// site runs, so the author keeps full control of the plugin's options. The
// preview only redirects the widget's request to a small endpoint on the
// dealer site (events-json.asp, testimonials-json.asp) that forwards that same
// data with CORS headers.
//
// The request is made FROM THE BROWSER, never from this app's server, for the
// same reason as the inventory (see inventory.ts): the dealer site is behind
// Cloudflare, which refuses requests from Vercel's datacenter network but
// serves the very same url to a visitor's browser.

interface BridgeRoute {
	/** Name shown in the editor when the request fails. */
	label: string;
	/** Matches the component's JS when it talks to this platform endpoint. */
	usedBy: RegExp;
	/** Source of the regex (string, for the iframe) matching the widget's relative url. */
	request: string;
	/** Field of the endpoint's `{ ok, ... }` wrapper that holds the platform's original body. */
	field: string;
	/** Endpoint used when its PUBLIC_ env var is not set. */
	defaultUrl: string;
	/** Optional override from the environment (PUBLIC_ so Astro ships it to the browser). */
	envUrl: string | undefined;
}

const DEALER_ORIGIN = 'https://fedtraining1.clients.dealerspike.net';

/** Where the preview reads events from when PUBLIC_EVENTS_URL is not set. */
export const DEFAULT_EVENTS_URL = `${DEALER_ORIGIN}/events-json.asp`;

/** Where the preview reads testimonials from when PUBLIC_TESTIMONIALS_URL is not set. */
export const DEFAULT_TESTIMONIALS_URL = `${DEALER_ORIGIN}/testimonials-json.asp`;

/** Where the preview reads slideshows from when PUBLIC_SLIDESHOW_URL is not set. */
export const DEFAULT_SLIDESHOW_URL = `${DEALER_ORIGIN}/slideshow-html.asp`;

function routes(): BridgeRoute[] {
	return [
		{
			label: 'Events',
			usedBy: /dsEventsPro|xjsEventsJson/,
			// "/default.asp?page=xjsEventsJson&calendarIDs=..." -> the query after the page name.
			request: '^\\/?default\\.asp\\?page=xjsEventsJson&?(.*)$',
			field: 'calendars',
			defaultUrl: DEFAULT_EVENTS_URL,
			envUrl: import.meta.env.PUBLIC_EVENTS_URL as string | undefined,
		},
		{
			label: 'Testimonials',
			usedBy: /SurveyWidget|xxFeaturedSurveys/,
			// "/src/util/xxFeaturedSurveys.asp?amount=4" (the query is optional).
			request: '^\\/?src\\/util\\/xxFeaturedSurveys\\.asp\\??(.*)$',
			field: 'testimonials',
			defaultUrl: DEFAULT_TESTIMONIALS_URL,
			envUrl: import.meta.env.PUBLIC_TESTIMONIALS_URL as string | undefined,
		},
	];
}

/** Dealer events endpoint. */
export function eventsUrl(): string {
	return routes()[0].envUrl?.trim() || DEFAULT_EVENTS_URL;
}

/** Dealer testimonials endpoint. */
export function testimonialsUrl(): string {
	return routes()[1].envUrl?.trim() || DEFAULT_TESTIMONIALS_URL;
}

/** Whether a component's JS talks to the events endpoint (the plugin or a hand-written call). */
export function usesEvents(jsCode: string): boolean {
	return routes()[0].usedBy.test(jsCode);
}

/** Whether a component's JS talks to the testimonials endpoint. */
export function usesTestimonials(jsCode: string): boolean {
	return routes()[1].usedBy.test(jsCode);
}

function jsonForScript(value: unknown): string {
	return JSON.stringify(value).replace(/</g, '\\u003c');
}

/**
 * The <script> that redirects the widgets' requests, or '' when the component's
 * JS uses none of them.
 *
 * Each endpoint wraps the platform's array as `{ ok, <field>: [...] }`; the
 * widgets expect the bare array, so the response is unwrapped before jQuery
 * parses it. If the request fails (the endpoints answer a non-200 status with
 * `{ ok: false, error }`) the widget stays silent, so the failure is also
 * reported to the editor, like any other error in the preview.
 */
function ajaxBridge(jsCode: string): string {
	const active = routes()
		.filter((route) => route.usedBy.test(jsCode))
		.map((route) => ({
			label: route.label,
			request: route.request,
			field: route.field,
			endpoint: route.envUrl?.trim() || route.defaultUrl,
		}));

	if (active.length === 0) return '';

	return `<script>
(function () {
	var ROUTES = ${jsonForScript(active)};
	var $ = window.jQuery;
	if (!$ || !$.ajaxPrefilter) return;

	ROUTES.forEach(function (route) {
		route.pattern = new RegExp(route.request, 'i');
	});

	$.ajaxPrefilter(function (options, original, jqXHR) {
		var url = options.url || '';
		var route = null;
		var match = null;
		for (var i = 0; i < ROUTES.length && !match; i++) {
			match = ROUTES[i].pattern.exec(url);
			if (match) route = ROUTES[i];
		}
		if (!match) return;

		options.url = route.endpoint + (match[1] ? '?' + match[1] : '');

		// jQuery decides "cross-domain" from the ORIGINAL (relative) url, before
		// prefilters run, so it believes this request is same-origin: it adds
		// X-Requested-With (which forces a CORS preflight the endpoint does not
		// answer) and, because a srcdoc page counts as "local", reports the
		// failure as a 404. The request is cross-domain now, so say so.
		options.crossDomain = true;

		// Keep a dataFilter the component set (the site's $.ajaxSetup may strip HTML comments).
		var previous = options.dataFilter;
		options.dataFilter = function (data, type) {
			if (previous) data = previous.call(this, data, type);
			try {
				var body = JSON.parse(data);
				if (body && body[route.field]) return JSON.stringify(body[route.field]);
			} catch (error) {
				// Not JSON: hand it to jQuery untouched.
			}
			return data;
		};

		jqXHR.fail(function (xhr, status, error) {
			parent.postMessage({
				source: 'ds-preview',
				kind: 'runtime-error',
				message: route.label + ': could not load the data (' + (xhr.status || status) + ' ' + (error || '') + ')',
				line: null,
			}, '*');
		});
	});
})();
</script>`;
}

// ---------------------------------------------------------------------------
// Slideshows
//
// A different kind of widget: there is no JS plugin and no relative url to
// redirect. The dealer's index prints the slideshow on the SERVER, with
//
//   <div class="slideshow-promo"> <GetSlideShowResponsive("Promo-SlideShow")> </div>
//
// (an ASP call, see resolveAsp in asp.ts), and the platform answers with a
// Bootstrap carousel whose slides are `background-image: url(/images/...)`.
// Nothing here can run that call, so resolveAsp leaves a slot where it was and
// the preview fills it in the browser from slideshow-html.asp, an endpoint on
// the dealer site that runs the very same call and returns its HTML with CORS.
//
// The component keeps its own markup and LESS, so any number of designs can
// style the same slideshow; only the slides come from the dealer.
// ---------------------------------------------------------------------------

const SLOT_ATTRIBUTE = 'data-ds-slideshow';

/** Dealer slideshow endpoint. */
export function slideshowUrl(): string {
	return (import.meta.env.PUBLIC_SLIDESHOW_URL as string | undefined)?.trim() || DEFAULT_SLIDESHOW_URL;
}

/**
 * What resolveAsp prints in place of `GetSlideShowResponsive("<name>")`. Hidden
 * and removed once the real HTML arrives, so the component ends up with exactly
 * the DOM the platform would have printed. `name` is already validated.
 */
export function slideshowSlot(name: string): string {
	return `<div hidden ${SLOT_ATTRIBUTE}="${name}"></div>`;
}

/** Whether the resolved markup has slideshow slots to fill. */
export function usesSlideshow(markup: string): boolean {
	return markup.includes(SLOT_ATTRIBUTE);
}

/**
 * The platform's base CSS for `.carousel-slideshow` (platform/slideshow.less).
 *
 * The preview compiles a component's LESS against the platform only by
 * reference, so none of the platform's own rules reach the page. On a dealer
 * site this block is already there, under the theme's rules: without it the
 * slides would not cover their box. It goes BEFORE the component's CSS, as it
 * does on the site, so the component can override any of it.
 */
export function slideshowBaseCss(markup: string): string {
	if (!usesSlideshow(markup)) return '';

	return `.carousel-slideshow{position:relative;z-index:1;width:100%;height:100%}
.carousel-slideshow .carousel-inner{width:100%;height:100%}
.carousel-slideshow .carousel-inner .item{width:100%;height:100%;background-size:cover;background-position:center center;background-repeat:no-repeat}
.carousel-slideshow .carousel-inner .item>a{display:block;width:100%;height:100%}
.carousel-slideshow .carousel-inner .item .carousel-caption{display:none}
.carousel-slideshow .carousel-control{z-index:2}
`;
}

/**
 * The <script> that replaces each slot with the dealer's slideshow, or ''
 * when the markup has none.
 *
 * - The slides' images are root-relative (`/images/slideshow/...`), which in a
 *   preview would resolve against this site, so they are made absolute.
 * - Bootstrap starts `data-ride="carousel"` once, when the window loads; the
 *   slideshow usually arrives after that, so it is started here.
 * - A failure is reported to the editor; otherwise the slot would just stay
 *   empty and nobody would know why.
 *
 * It runs before the component's JS, but the slideshow arrives later (it is a
 * request), so a component script that looks for `#Promo-SlideShow` right away
 * will not find it yet.
 */
function slideshowBridge(markup: string): string {
	if (!usesSlideshow(markup)) return '';

	const endpoint = slideshowUrl();
	const origin = new URL(endpoint).origin;

	return `<script>
(function () {
	var ENDPOINT = ${jsonForScript(endpoint)};
	var ORIGIN = ${jsonForScript(origin)};

	function report(message) {
		parent.postMessage({ source: 'ds-preview', kind: 'runtime-error', message: message, line: null }, '*');
	}

	function fill(slot) {
		var name = slot.getAttribute('${SLOT_ATTRIBUTE}');

		fetch(ENDPOINT + '?name=' + encodeURIComponent(name))
			.then(function (response) {
				if (!response.ok) throw new Error(response.status + ' ' + response.statusText);
				return response.text();
			})
			.then(function (html) {
				if (!html.trim()) throw new Error('it came back empty');

				// url(/images/...) -> url(https://dealer/images/...)
				html = html.replace(/url\\((['"]?)\\//g, function (match, quote) {
					return 'url(' + quote + ORIGIN + '/';
				});

				var template = document.createElement('template');
				template.innerHTML = html;
				var added = Array.prototype.slice.call(template.content.children);
				slot.parentNode.replaceChild(template.content, slot);

				var $ = window.jQuery;
				if (!$ || !$.fn || !$.fn.carousel) return;
				added.forEach(function (element) {
					var carousel = $(element).is('.carousel') ? $(element) : $(element).find('.carousel');
					carousel.carousel();
				});
			})
			.catch(function (error) {
				report('Slideshow "' + name + '": could not load (' + error.message + ')');
			});
	}

	Array.prototype.forEach.call(document.querySelectorAll('[${SLOT_ATTRIBUTE}]'), fill);
})();
</script>`;
}

/**
 * Everything the preview adds for dealer data, or '' when the component uses
 * none of it (its preview stays byte-identical). It goes right after the
 * preview's own scripts (jQuery and Bootstrap are loaded there) and before the
 * component's JS.
 *
 * `markup` is the ASP after resolveAsp(): that is where the slideshow slots are.
 */
export function dealerPreviewBridge(jsCode: string, markup = ''): string {
	return ajaxBridge(jsCode) + slideshowBridge(markup);
}
