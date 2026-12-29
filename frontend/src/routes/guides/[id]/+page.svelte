<script lang="ts">
	import { page } from '$app/state';
	import { tick } from 'svelte';
	import TopBar from '$lib/components/TopBar.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import ErrorState from '$lib/components/ErrorState.svelte';
	import PhoneGate from '$lib/components/PhoneGate.svelte';
	import MapWrapper from '$lib/components/MapWrapper.svelte';
	import { getGuide, createGuideRequest } from '$lib/api';
	import { session } from '$lib/auth';
	import { ApiError, apiUrl } from '$lib/http';
	import type { GuideDetail } from '$lib/api';

	const guideId = $derived(Number(page.params.id));

	let guide = $state<GuideDetail | null>(null);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let errorCode = $state('');
	let photoIndex = $state(0);

	let showForm = $state(false);
	let formEl = $state<HTMLDivElement | null>(null);

	function isoDate(offsetDays: number): string {
		const date = new Date();
		date.setDate(date.getDate() + offsetDays);
		return date.toISOString().slice(0, 10);
	}

	let startDate = $state(isoDate(1));
	let endDate = $state(isoDate(2));
	let groupSize = $state(2);
	let meetingPoint = $state('');
	let meetingLat = $state<number | null>(null);
	let meetingLng = $state<number | null>(null);
	let preferredLanguage = $state('');
	let notes = $state('');
	let submitting = $state(false);
	let submitError = $state<string | null>(null);
	let submitted = $state(false);

	async function load() {
		if (!Number.isFinite(guideId)) {
			error = 'Guide not found.';
			loading = false;
			return;
		}
		loading = true;
		error = null;
		errorCode = '';
		try {
			guide = await getGuide(guideId);
			photoIndex = 0;
			preferredLanguage = guide.languages[0] ?? '';
		} catch (e) {
			error = (e as Error).message;
			errorCode = e instanceof ApiError ? e.code : '';
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		guideId;
		$session?.token;
		load();
	});

	async function openForm() {
		showForm = true;
		await tick();
		formEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	async function submitRequest(event: SubmitEvent) {
		event.preventDefault();
		submitError = null;
		if (!guide) return;
		if (!meetingPoint.trim()) {
			submitError = 'Tell the guide where to meet you.';
			return;
		}
		if (endDate < startDate) {
			submitError = 'End date must be on or after the start date.';
			return;
		}
		submitting = true;
		try {
			await createGuideRequest(guide.id, {
				startDate,
				endDate,
				groupSize: Number(groupSize),
				meetingPoint: meetingPoint.trim(),
				meetingLat: meetingLat ?? undefined,
				meetingLng: meetingLng ?? undefined,
				preferredLanguage: preferredLanguage || guide.languages[0] || 'English',
				notes: notes.trim() || undefined
			});
			submitted = true;
		} catch (e) {
			submitError = (e as Error).message;
		} finally {
			submitting = false;
		}
	}

	const mapCenter = $derived(
		guide?.country === 'KE' ? { lat: -1.2921, lng: 36.8219 } : { lat: 1.3996, lng: 34.4495 }
	);
	const mapMarkers = $derived(
		meetingLat !== null && meetingLng !== null
			? [{ lat: meetingLat, lng: meetingLng, label: 'Meeting point' }]
			: []
	);

	function countryName(code: string): string {
		return code === 'UG' ? 'Uganda' : 'Kenya';
	}

	function formatRate(rate: { amount: number; currency: string }): string {
		return `${rate.currency} ${rate.amount.toLocaleString('en-US')}`;
	}
</script>

<svelte:head>
	<title>{guide ? `${guide.name} — SipiRider Guide` : 'Guide — SipiRider'}</title>
</svelte:head>

<div class="app-frame flex flex-col bg-white">
	<TopBar title="Guide profile" onBack={() => history.back()} />

	<div class="flex-1 overflow-y-auto px-5 pb-8">
		{#if loading}
			<div class="space-y-4">
				<div class="h-60 animate-pulse rounded-2xl bg-slate-100"></div>
				<div class="h-6 w-1/2 animate-pulse rounded bg-slate-100"></div>
				<div class="h-4 w-2/3 animate-pulse rounded bg-slate-100"></div>
				<div class="h-24 animate-pulse rounded-2xl bg-slate-100"></div>
			</div>
		{:else if error || !guide}
			<ErrorState message={error ?? 'Guide not found.'} code={errorCode} retry={load} />
		{:else}
			<div class="overflow-hidden rounded-2xl bg-slate-100">
				{#if guide.photos.length > 0}
					<img
						src={apiUrl(guide.photos[Math.min(photoIndex, guide.photos.length - 1)].url)}
						alt={`${guide.name} — photo ${photoIndex + 1}`}
						class="h-64 w-full object-cover"
					/>
				{:else}
					<div class="flex h-60 items-center justify-center text-text-muted">
						<Icon name="camera" size={32} />
					</div>
				{/if}
			</div>

			{#if guide.photos.length > 1}
				<div class="no-scrollbar mt-2 flex gap-2 overflow-x-auto">
					{#each guide.photos as photo, index (photo.id)}
						<button
							type="button"
							class="h-16 w-16 shrink-0 overflow-hidden rounded-xl border-2 {index === photoIndex
								? 'border-primary-teal'
								: 'border-transparent'}"
							aria-label={`Show photo ${index + 1}`}
							onclick={() => (photoIndex = index)}
						>
							<img src={apiUrl(photo.url)} alt="" class="h-full w-full object-cover" />
						</button>
					{/each}
				</div>
			{/if}

			<div class="mt-4 flex items-start justify-between gap-3">
				<div class="min-w-0">
					<h1 class="text-h1 text-text-primary">{guide.name}</h1>
					<p class="mt-1 flex items-center gap-1.5 text-body-rg text-text-muted">
						<Icon name="pin" size={15} />
						{guide.region}, {countryName(guide.country)}
					</p>
				</div>
				<div class="shrink-0 text-right">
					<p class="text-body-lg font-bold text-deep-teal">{formatRate(guide.dayRate)}</p>
					<p class="text-[10px] text-text-muted">per day</p>
				</div>
			</div>

			<div class="mt-3 flex flex-wrap items-center gap-2">
				<span class="inline-flex items-center gap-1.5 rounded-full bg-light-teal px-2.5 py-1 text-[11px] font-semibold text-deep-teal">
					<Icon name="shield" size={13} /> License verified
				</span>
				{#if guide.available}
					<span class="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
						<span class="h-1.5 w-1.5 rounded-full bg-emerald-500"></span> Available
					</span>
				{:else}
					<span class="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">
						Not taking requests
					</span>
				{/if}
			</div>

			{#if guide.phone}
				<div class="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3">
					<div class="flex items-center justify-between gap-3">
						<div class="min-w-0">
							<p class="text-[10px] font-semibold uppercase tracking-wide text-emerald-700">Phone</p>
							<p class="truncate text-body-lg font-semibold text-emerald-900">{guide.phone}</p>
						</div>
						<a
							href={`tel:${guide.phone}`}
							class="shrink-0 rounded-xl bg-emerald-600 px-4 py-2.5 text-caption font-semibold text-white"
						>
							Call
						</a>
					</div>
					<p class="mt-2 text-[11px] leading-snug text-emerald-800">
						Book through the app so your trip is recorded
					</p>
				</div>
			{/if}

			<section class="mt-5">
				<h2 class="text-body-lg font-semibold text-text-primary">About</h2>
				<p class="mt-2 whitespace-pre-line text-body-rg leading-relaxed text-text-muted">{guide.bio}</p>
			</section>

			<section class="mt-5 grid gap-4 rounded-2xl border border-border bg-bg p-4">
				<div>
					<p class="field-label">Languages</p>
					<div class="flex flex-wrap gap-1.5">
						{#each guide.languages as lang}
							<span class="chip">{lang}</span>
						{/each}
					</div>
				</div>
				<div>
					<p class="field-label">Specialties</p>
					<div class="flex flex-wrap gap-1.5">
						{#each guide.specialties as specialty}
							<span class="chip">{specialty}</span>
						{/each}
					</div>
				</div>
			</section>

			{#if guide.socials.length > 0}
				<section class="mt-5">
					<h2 class="text-body-lg font-semibold text-text-primary">Follow along</h2>
					<div class="mt-2 flex flex-wrap gap-2">
						{#each guide.socials as social (social.platform)}
							<a
								href={social.url}
								target="_blank"
								rel="noopener noreferrer"
								class="inline-flex items-center gap-2 rounded-full border border-border bg-white px-3 py-1.5 text-caption font-semibold capitalize text-text-primary transition hover:border-primary-teal hover:text-deep-teal"
							>
								<Icon name={social.platform} size={15} />
								{social.platform}
							</a>
						{/each}
					</div>
				</section>
			{/if}

			{#if !showForm}
				<div class="mt-6">
					<button
						type="button"
						class="btn-primary"
						disabled={!guide.available}
						onclick={openForm}
					>
						<Icon name="calendar" size={18} />
						{guide.available ? 'Request this guide' : 'Guide is not accepting requests'}
					</button>
					<p class="mt-2 text-center text-[11px] text-text-muted">
						Payment is arranged directly with your guide.
					</p>
				</div>
			{:else}
				<div bind:this={formEl} class="mt-6 scroll-mt-4">
					{#if submitted}
						<div class="card flex flex-col items-center py-8 text-center">
							<div class="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-light-teal text-deep-teal">
								<Icon name="check" size={24} />
							</div>
							<h2 class="text-body-lg font-semibold text-text-primary">Request sent</h2>
							<p class="mt-1 max-w-[260px] text-caption text-text-muted">
								{guide.name} will accept or decline your request in the app. You can follow the decision in My requests.
							</p>
							<a href="/guides/requests" class="btn-primary mt-5 w-auto px-5 py-2.5 text-caption">
								View my requests
							</a>
						</div>
					{:else}
						<PhoneGate role="tourist" title="Sign in to request this guide">
							<form class="flex flex-col gap-4" onsubmit={submitRequest}>
								<div>
									<h2 class="text-h2 text-text-primary">Request {guide.name}</h2>
									<p class="mt-1 text-caption text-text-muted">
										Share your dates and meeting point. The guide accepts or declines in the app, and your booking is recorded.
									</p>
								</div>

								<div class="grid grid-cols-2 gap-3">
									<div>
										<label class="field-label" for="start-date">Start date</label>
										<input id="start-date" class="field-input py-2.5 text-body-rg" type="date" min={isoDate(0)} bind:value={startDate} required />
									</div>
									<div>
										<label class="field-label" for="end-date">End date</label>
										<input id="end-date" class="field-input py-2.5 text-body-rg" type="date" min={startDate} bind:value={endDate} required />
									</div>
								</div>

								<div class="grid grid-cols-2 gap-3">
									<div>
										<label class="field-label" for="group-size">Group size</label>
										<input id="group-size" class="field-input py-2.5 text-body-rg" type="number" min="1" max="20" bind:value={groupSize} required />
									</div>
									<div>
										<label class="field-label" for="preferred-language">Language</label>
										<select id="preferred-language" class="field-input py-2.5 text-body-rg" bind:value={preferredLanguage}>
											{#each guide.languages as lang}
												<option value={lang}>{lang}</option>
											{/each}
										</select>
									</div>
								</div>

								<div>
									<label class="field-label" for="meeting-point">Meeting point</label>
									<input
										id="meeting-point"
										class="field-input py-2.5 text-body-rg"
										type="text"
										placeholder="e.g. Sipi Falls main gate"
										bind:value={meetingPoint}
										required
									/>
									<p class="mt-1.5 text-[11px] text-text-muted">Tap the map to drop a pin on the exact spot.</p>
									<div class="mt-2 h-44 overflow-hidden rounded-2xl border border-border">
										<MapWrapper
											center={mapCenter}
											zoom={11}
											markers={mapMarkers}
											onPick={(lat, lng) => {
												meetingLat = lat;
												meetingLng = lng;
											}}
										/>
									</div>
									{#if meetingLat !== null && meetingLng !== null}
										<p class="mt-1.5 text-[11px] font-medium text-deep-teal">
											Pin set: {meetingLat.toFixed(4)}, {meetingLng.toFixed(4)}
										</p>
									{/if}
								</div>

								<div>
									<label class="field-label" for="notes">Notes for the guide</label>
									<textarea
										id="notes"
										class="field-input min-h-20 py-2.5 text-body-rg"
										placeholder="What would you like to see or do?"
										bind:value={notes}
									></textarea>
								</div>

								{#if submitError}
									<p class="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-caption font-medium text-red-700">
										{submitError}
									</p>
								{/if}

								<div class="flex gap-2">
									<button type="submit" class="btn-primary flex-1" disabled={submitting}>
										{submitting ? 'Sending request…' : 'Send request'}
									</button>
									<button
										type="button"
										class="rounded-xl border border-border bg-white px-4 py-2 text-caption font-semibold text-text-primary hover:bg-slate-50"
										onclick={() => (showForm = false)}
									>
										Cancel
									</button>
								</div>
							</form>
						</PhoneGate>
					{/if}
				</div>
			{/if}
		{/if}
	</div>
</div>
