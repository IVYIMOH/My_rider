<script lang="ts">
	import { httpBlob } from '$lib/http';

	let {
		src,
		token = null,
		alt = '',
		class: className = ''
	} = $props<{ src: string; token?: string | null; alt?: string; class?: string }>();

	let objectUrl = $state<string | null>(null);
	let failed = $state(false);
	let loading = $state(true);

	$effect(() => {
		const currentSrc = src;
		const currentToken = token;
		let cancelled = false;
		let created: string | null = null;
		failed = false;
		loading = true;
		objectUrl = null;

		httpBlob(currentSrc, currentToken)
			.then((blob) => {
				if (cancelled) return;
				created = URL.createObjectURL(blob);
				objectUrl = created;
			})
			.catch(() => {
				if (!cancelled) failed = true;
			})
			.finally(() => {
				if (!cancelled) loading = false;
			});

		return () => {
			cancelled = true;
			if (created) URL.revokeObjectURL(created);
		};
	});
</script>

{#if objectUrl}
	<img src={objectUrl} alt={alt} class={className} />
{:else}
	<div
		class="flex items-center justify-center bg-slate-100 text-[10px] font-medium text-text-muted {className}"
		aria-label={alt}
	>
		{#if loading}
			<span class="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-deep-teal"></span>
		{:else if failed}
			Unavailable
		{/if}
	</div>
{/if}
