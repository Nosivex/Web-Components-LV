import { useEffect, useRef, useState } from 'react';
import { actions } from 'astro:actions';
import {
	PREVIEW_SANDBOX,
	buildPreviewDocument,
	isPreviewErrorMessage,
	type PreviewSettings,
} from '../../lib/preview';
import { inventoryRequestFor, mergeVariables, resolveAsp } from '../../lib/asp';
import { fetchInventoryViaApi, type InventoryResponse } from '../../lib/inventory';
import type { CompileError } from '../../lib/less-server';
import { button } from '@/components/starwind/button/variants';

/**
 * The code as it was when the author last pressed Compile. Variables are not
 * part of it: they render live, see `variables` below.
 *
 * The preview renders this, never the live editor state. Compiling is a server
 * round trip that can fail, so rebuilding on every keystroke meant errors
 * flashing up mid-word for code that was simply half-typed.
 */
export interface PreviewSnapshot {
	aspCode: string;
	lessCode: string;
	jsCode: string;
	mixinsCode: string;
}

interface Props {
	/** Null until the first compile. */
	snapshot: PreviewSnapshot | null;
	settings: PreviewSettings;
	globalVariables: Record<string, string>;
	/** The component's own variables, live from the panel rather than from the snapshot. */
	variables: Record<string, string>;
	/** True when the editor has changed since the snapshot was taken. */
	isStale: boolean;
	onCompile: () => void;
	/** Reports which referenced variables are undefined, for the editor to show. */
	onMissingVariables: (names: string[]) => void;
}

const REGION_LABELS: Record<string, string> = {
	less: 'LESS',
	mixins: 'Mixins',
	sitewide: 'Sitewide styles',
	'site-variables': 'Site variables',
	platform: 'Platform',
};

export default function ComponentPreview({
	snapshot,
	settings,
	globalVariables,
	variables,
	isStale,
	onCompile,
	onMissingVariables,
}: Props) {
	const iframeRef = useRef<HTMLIFrameElement>(null);
	const [srcDoc, setSrcDoc] = useState('');
	const [lessError, setLessError] = useState<CompileError | null>(null);
	const [runtimeError, setRuntimeError] = useState<string | null>(null);
		const [placeholders, setPlaceholders] = useState<string[]>([]);
		const [isCompiling, setIsCompiling] = useState(false);
		// The real units for PromosNG / RenderFeatured blocks, tagged with the
		// snapshot they were requested for, like `compiled` below.
		const [inventory, setInventory] = useState<{
			key: string;
			units: InventoryResponse | null;
			error: string | null;
		} | null>(null);
		const [inventoryNote, setInventoryNote] = useState<{ ok: boolean; text: string } | null>(null);

	// Depend on the contents of these, not their object identity: this effect
	// calls setState, so a caller that rebuilt an object on each render would
	// drive it into an endless rebuild loop.
	const settingsKey = [settings.previewCssUrls.join('|'), settings.previewJsUrls.join('|')].join(
		' ',
	);
	const snapshotKey = snapshot === null ? null : JSON.stringify(snapshot);
	const variablesKey = JSON.stringify(mergeVariables(globalVariables, variables));

	// The CSS the last compile produced, tagged with the snapshot it belongs to
	// so the render below never pairs new markup with a stale stylesheet.
	const [compiled, setCompiled] = useState<{ key: string; css: string } | null>(null);

	useEffect(() => {
		if (snapshot === null || snapshotKey === null) return;

		let cancelled = false;
		setIsCompiling(true);

			(async () => {
				// Started before the compile so both run side by side. A failure only
				// costs the units, never the preview, so it resolves instead of rejecting.
				const inventoryRequest = inventoryRequestFor(snapshot.aspCode);
				const inventoryLoad = inventoryRequest
					? fetchInventoryViaApi(inventoryRequest).then(
							(units) => ({ units, error: null as string | null }),
							(error: unknown) => ({
								units: null,
								error: error instanceof Error ? error.message : String(error),
							}),
						)
					: Promise.resolve({ units: null, error: null as string | null });

				// Compiled on the server so the component's LESS can use the real
				// platform mixins, which live in 112 files on disk.
				const { data, error: compileError } = await actions.preview.compileLess({
					lessCode: snapshot.lessCode,
					mixinsCode: snapshot.mixinsCode,
				});

				// A slower earlier request must not overwrite a newer result.
				if (cancelled) return;

				setIsCompiling(false);
				setLessError(compileError ? { message: compileError.message, line: null } : data.error);
				setCompiled({ key: snapshotKey, css: data?.css ?? '' });

				const loaded = await inventoryLoad;
				if (cancelled) return;
				setInventory({ key: snapshotKey, ...loaded });
			})();

		return () => {
			cancelled = true;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps -- the *Key values stand in for the objects
	}, [snapshotKey]);

	// Rendering the ASP is local and instant, so unlike the LESS it does not
	// wait for Compile: a variable typed in the panel shows up straight away.
		useEffect(() => {
			if (snapshot === null || compiled === null || compiled.key !== snapshotKey) return;
			if (inventory === null || inventory.key !== snapshotKey) return;

			const resolved = resolveAsp(
				snapshot.aspCode,
				mergeVariables(globalVariables, variables),
				inventory.units,
			);
			setPlaceholders(resolved.placeholders);
			onMissingVariables(resolved.missing);

			setInventoryNote(
				inventory.error
					? {
							ok: false,
							text: `Could not load the real inventory (${inventory.error}). Unit blocks are shown as placeholders.`,
						}
					: inventory.units && resolved.usedInventory
						? {
								ok: true,
								text: `Real inventory: ${inventory.units.count} unit${inventory.units.count === 1 ? '' : 's'}${inventory.units.dealer.name ? ` from ${inventory.units.dealer.name}` : ''}.`,
							}
						: null,
			);

		// A previous run's error must not stick around and be blamed on
		// the code the author just fixed.
		setRuntimeError(null);

		setSrcDoc(
			buildPreviewDocument(
				{ markup: resolved.code, css: compiled.css, jsCode: snapshot.jsCode },
				settings,
			),
		);
			// eslint-disable-next-line react-hooks/exhaustive-deps -- the *Key values stand in for the objects
		}, [compiled, inventory, variablesKey, settingsKey]);

	// The sandboxed document reports its own uncaught errors by postMessage,
	// because its console is invisible from here and a component that throws
	// on load would otherwise just look like an empty preview.
	useEffect(() => {
		function onMessage(event: MessageEvent) {
			// The frame has an opaque origin, so identity is established by
			// comparing the source window rather than by checking event.origin.
			if (event.source !== iframeRef.current?.contentWindow) return;
			if (!isPreviewErrorMessage(event.data)) return;

			setRuntimeError(
				event.data.line ? `${event.data.message} (line ${event.data.line})` : event.data.message,
			);
		}

		window.addEventListener('message', onMessage);
		return () => window.removeEventListener('message', onMessage);
	}, []);

	return (
		<div className="preview">
			<div className="preview-header">
				<h2>Preview</h2>
				<div className="preview-controls">
					{snapshot !== null && isStale && (
						<span className="preview-stale">Code changed</span>
					)}
					<button
						type="button"
						className={button({ size: 'sm' })}
						onClick={onCompile}
						disabled={isCompiling}
					>
						{isCompiling ? 'Compiling…' : 'Compile'}
					</button>
				</div>
			</div>

			{lessError && (
				<p className="preview-error" role="alert">
					<strong>{REGION_LABELS[lessError.region ?? 'less'] ?? 'LESS'}:</strong>{' '}
					{lessError.message}
					{lessError.line !== null && ` (line ${lessError.line})`}
				</p>
			)}

			{runtimeError && (
				<p className="preview-error" role="alert">
					<strong>JS:</strong> {runtimeError}
				</p>
			)}

			{inventoryNote && (
				<p
					className={inventoryNote.ok ? 'preview-note' : 'preview-error'}
					role={inventoryNote.ok ? undefined : 'alert'}
				>
					{inventoryNote.text}
				</p>
			)}

			{placeholders.length > 0 && (
				<p className="preview-note">
					ASP functions shown as placeholder:{' '}
					{placeholders.map((name) => `[${name}]`).join(', ')}
				</p>
			)}

			{snapshot === null ? (
				<p className="preview-empty">
					Press <strong>Compile</strong> to view the component.
				</p>
			) : (
				<iframe
					ref={iframeRef}
					title="Component preview"
					className="preview-frame"
					sandbox={PREVIEW_SANDBOX}
					srcDoc={srcDoc}
				/>
			)}
		</div>
	);
}
