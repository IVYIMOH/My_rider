<script lang="ts">
	import BottomNav from '$lib/components/BottomNav.svelte';
	import TopBar from '$lib/components/TopBar.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import ErrorState from '$lib/components/ErrorState.svelte';
	import { getGuides } from '$lib/api';
	import { session } from '$lib/auth';
	import { ApiError, apiUrl } from '$lib/http';
	import type { GuideFilters, GuideSummary } from '$lib/api';

	let activeTab = $state('');
	let guides = $state<GuideSummary[]>([]);
	let filters = $state<GuideFilters>({ countries: [], regions: [], languages: [] });
	let country = $state('');
	let region = $state('');
	let language = $state('');
	let loading = $state(true);
	let error = $state<string | null>(null);
	let errorCode = $state('');

	async function load() {
		loading = true;
		error = null;
		errorCode = '';
		try {
			const res = await getGuides({
				country: country || undefined,
				region: region || undefined,
				language: language || undefined
			});
			guides = res.guides;
			filters = res.filters;
		} catch (e) {
			error = (e as Error).message;
			errorCode = e instanceof ApiError ? e.code : '';
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		country;
		region;
		language;
		$session?.token;
		load();
	});

	const hasFilters = $derived(!!(country || region || language));

	function clearFilters() {
		country = '';
		region = '';
		language = '';
	}

	function countryName(code: string): string {
		return code === 'UG' ? 'Uganda' : 'Kenya';
	}

	function formatRate(rate: { amount: number; currency: string }): string {
		return `${rate.currency} ${rate.amount.toLocaleString('en-US')}`;
	}
</script>

<svelte:head>
	<title>Request a guide — SipiRider</title>
	<meta name="description" content="Browse verified local tour guides in Uganda and Kenya, and request one for your trip." />
</svelte:head>

<div class="app-frame flex flex-col bg-white">
	<TopBar title="Request a guide" onBack={() => history.back()} />

	<div class="flex-1 overflow-y-auto px-5 pb-6">
		<div class="mb-4 flex items-center justify-between gap-2">
			<p class="text-caption text-text-muted">Verified local guides in Uganda &amp; Kenya.</p>
			<a href="/guides/requests" class="shrink-0 text-caption font-semibold text-deep-teal">My requests</a>
		</div>

		<div class="mb-4 flex flex-col gap-2">
			<div class="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1">
				<button type="button" class="chip shrink-0" class:chip-active={!country} onclick={() => (country = '')}>All countries</button>
				{#each filters.countries as option}
					<button
						type="button"
						class="chip shrink-0"
						class:chip-active={country === option.code}
						onclick={() => (country = country === option.code ? '' : option.code)}
					>
						{option.name}
					</button>
				{/each}
			</div>
			<div class="grid grid-cols-2 gap-2">
				<label class="sr-only" for="filter-region">Region</label>
				<select id="filter-region" class="field-input py-2.5 text-body-rg" bind:value={region}>
					<option value="">All regions</option>
					{#each filters.regions as option}
						<option value={option}>{option}</option>
					{/each}
				</select>
				<label class="sr-only" for="filter-language">Language</label>
				<select id="filter-language" class="field-input py-2.5 text-body-rg" bind:value={language}>
					<option value="">All languages</option>
					{#each filters.languages as option}
						<option value={option}>{option}</option>
					{/each}
				</select>
			</div>
		</div>

		{#if loading}
			<div class="flex flex-col gap-4">
				{#each Array(3) as _}
					<div class="overflow-hidden rounded-2xl border border-border bg-white">
						<div class="h-44 animate-pulse bg-slate-100"></div>
						<div class="space-y-2 p-4">
							<div class="h-4 w-1/2 animate-pulse rounded bg-slate-100"></div>
							<div class="h-3 w-2/3 animate-pulse rounded bg-slate-100"></div>
							<div class="h-3 w-1/3 animate-pulse rounded bg-slate-100"></div>
						</div>
					</div>
				{/each}
			</div>
		{:else if error}
			<ErrorState message={error} code={errorCode} retry={load} />
		{:else if guides.length === 0}
			<div class="flex flex-col items-center justify-center py-12 text-center">
				<div class="mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-light-teal text-deep-teal">
					<Icon name="compass" size={24} class="text-primary-teal" />
				</div>
				<h2 class="text-body-lg font-semibold text-text-primary">
					{hasFilters ? 'No guides match those filters' : 'No guides yet'}
				</h2>
				<p class="mt-1 max-w-[260px] text-caption text-text-muted">
					{hasFilters
						? 'Try a different country, region or language.'
						: 'Approved local guides will appear here as soon as they join.'}
				</p>
				{#if hasFilters}
					<button type="button" class="btn-primary mt-4 w-auto px-5 py-2.5 text-caption" onclick={clearFilters}>
						Clear filters
					</button>
				{/if}
			</div>
		{:else}
			<div class="flex flex-col gap-4">
				{#each guides as guide (guide.id)}
					<article class="overflow-hidden rounded-2xl border border-border bg-white shadow-sm">
						<a href={`/guides/${guide.id}`} class="block">
							<div class="relative h-44 w-full bg-slate-100">
								{#if guide.photoUrl}
									<img
										src={apiUrl(guide.photoUrl)}
										alt={`${guide.name}, local guide in ${guide.region}`}
										class="h-full w-full object-cover"
										loading="lazy"
									/>
								{:else}
									<div class="flex h-full items-center justify-center text-text-muted">
										<Icon name="camera" size={28} />
									</div>
								{/if}
								<span class="absolute left-3 top-3 rounded-full bg-white/95 px-2.5 py-1 text-[10px] font-semibold text-deep-teal shadow-sm">
									{countryName(guide.country)}
								</span>
								{#if !guide.available}
									<span class="absolute right-3 top-3 rounded-full bg-slate-900/70 px-2.5 py-1 text-[10px] font-semibold text-white">
										Unavailable
									</span>
								{/if}
							</div>
						</a>

						<div class="p-4">
							<div class="flex items-start justify-between gap-3">
								<div class="min-w-0">
									<a href={`/guides/${guide.id}`} class="block truncate text-body-lg font-semibold text-text-primary">
										{guide.name}
									</a>
									<p class="mt-0.5 flex items-center gap-1 text-caption text-text-muted">
										<Icon name="pin" size={13} />
										<span class="truncate">{guide.region}, {countryName(guide.country)}</span>
									</p>
								</div>
								<div class="shrink-0 text-right">
									<p class="text-body-rg font-bold text-deep-teal">{formatRate(guide.dayRate)}</p>
									<p class="text-[10px] text-text-muted">per day</p>
								</div>
							</div>

							<div class="mt-3 flex flex-wrap gap-1.5">
								{#each guide.languages as lang}
									<span class="chip">{lang}</span>
								{/each}
							</div>

							{#if guide.specialties.length > 0}
								<p class="mt-2.5 text-caption text-text-muted">{guide.specialties.join(' · ')}</p>
							{/if}

							{#if guide.phone}
								<div class="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5">
									<div class="flex items-center justify-between gap-2">
										<div class="min-w-0">
											<p class="text-[10px] font-semibold uppercase tracking-wide text-emerald-700">Phone</p>
											<p class="truncate text-body-rg font-semibold text-emerald-900">{guide.phone}</p>
										</div>
										<a
											href={`tel:${guide.phone}`}
											class="shrink-0 rounded-xl bg-emerald-600 px-3.5 py-2 text-caption font-semibold text-white"
										>
											Call
										</a>
									</div>
									<p class="mt-1.5 text-[10px] leading-snug text-emerald-800">
										Book through the app so your trip is recorded
									</p>
								</div>
							{/if}

							<div class="mt-3 flex items-center justify-between border-t border-border pt-3">
								<div class="flex items-center gap-2">
									{#each guide.socials as social (social.platform)}
										<a
											href={social.url}
											target="_blank"
											rel="noopener noreferrer"
											aria-label={`${guide.name} on ${social.platform}`}
											class="flex h-8 w-8 items-center justify-center rounded-full border border-border text-text-muted transition hover:border-primary-teal hover:text-deep-teal"
										>
											<Icon name={social.platform} size={15} />
										</a>
									{/each}
								</div>
								<a href={`/guides/${guide.id}`} class="inline-flex items-center gap-1 text-caption font-semibold text-deep-teal">
									View profile <Icon name="chevron" size={13} />
								</a>
							</div>
						</div>
					</article>
				{/each}
			</div>
		{/if}

		<a
			href="/guides/apply"
			class="mt-6 flex items-center justify-between gap-3 rounded-2xl border border-border bg-light-teal px-4 py-3.5"
		>
			<div>
				<p class="text-[10px] font-semibold uppercase tracking-wide text-deep-teal">Know the trails?</p>
				<p class="text-body-rg font-semibold text-text-primary">Become a SipiRider guide</p>
			</div>
			<Icon name="arrow-right" size={18} class="text-deep-teal" />
		</a>
	</div>

	<BottomNav bind:activeTab />
</div>
