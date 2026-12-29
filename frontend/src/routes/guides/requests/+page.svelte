<script lang="ts">
	import TopBar from '$lib/components/TopBar.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import ErrorState from '$lib/components/ErrorState.svelte';
	import PhoneGate from '$lib/components/PhoneGate.svelte';
	import { getMyGuideRequests, cancelGuideRequest } from '$lib/api';
	import { isAuthenticated } from '$lib/auth';
	import { ApiError, apiUrl } from '$lib/http';
	import type { GuideRequest, GuideRequestStatus } from '$lib/api';

	let requests = $state<GuideRequest[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let errorCode = $state('');
	let actionId = $state<number | null>(null);
	let actionError = $state<string | null>(null);

	async function load() {
		if (!isAuthenticated()) return;
		loading = true;
		error = null;
		errorCode = '';
		try {
			requests = await getMyGuideRequests();
		} catch (e) {
			error = (e as Error).message;
			errorCode = e instanceof ApiError ? e.code : '';
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		load();
	});

	async function cancel(id: number) {
		actionId = id;
		actionError = null;
		try {
			await cancelGuideRequest(id);
			await load();
		} catch (e) {
			actionError = (e as Error).message;
		} finally {
			actionId = null;
		}
	}

	function statusLabel(status: GuideRequestStatus): string {
		switch (status) {
			case 'pending':
				return 'Pending';
			case 'accepted':
				return 'Accepted';
			case 'declined':
				return 'Declined';
			case 'cancelled':
				return 'Cancelled';
			case 'completed':
				return 'Completed';
		}
	}

	function statusClass(status: GuideRequestStatus): string {
		switch (status) {
			case 'accepted':
				return 'bg-emerald-50 text-emerald-700';
			case 'pending':
				return 'bg-amber-50 text-amber-700';
			case 'declined':
				return 'bg-red-50 text-red-700';
			case 'completed':
				return 'bg-light-teal text-deep-teal';
			default:
				return 'bg-slate-100 text-slate-600';
		}
	}

	function formatDate(value: string): string {
		return new Date(`${value}T00:00:00`).toLocaleDateString(undefined, {
			month: 'short',
			day: 'numeric',
			year: 'numeric'
		});
	}

	function formatDateTime(value: string): string {
		return new Date(value).toLocaleString(undefined, {
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		});
	}

	function eventLabel(from: GuideRequestStatus | null, to: GuideRequestStatus): string {
		return from ? `${statusLabel(from)} → ${statusLabel(to)}` : 'Request created';
	}
</script>

<svelte:head>
	<title>My guide requests — SipiRider</title>
</svelte:head>

<PhoneGate role="tourist" title="Sign in to view your guide requests" onSuccess={load}>
	<div class="app-frame flex flex-col bg-white">
		<TopBar title="My guide requests" onBack={() => history.back()} />

		<div class="flex-1 overflow-y-auto px-5 pb-8">
			<div class="mb-4 flex items-center justify-between">
				<p class="text-caption text-text-muted">Requests you've sent to local guides.</p>
				<a href="/guides" class="text-caption font-semibold text-deep-teal">Browse guides</a>
			</div>

			{#if actionError}
				<p class="mb-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-caption font-medium text-red-700">
					{actionError}
				</p>
			{/if}

			{#if loading}
				<div class="space-y-3">
					{#each Array(3) as _}
						<div class="h-32 animate-pulse rounded-2xl bg-slate-100"></div>
					{/each}
				</div>
			{:else if error}
				<ErrorState message={error} code={errorCode} retry={load} />
			{:else if requests.length === 0}
				<div class="flex flex-col items-center justify-center py-14 text-center">
					<div class="mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-light-teal text-deep-teal">
						<Icon name="compass" size={24} class="text-primary-teal" />
					</div>
					<h2 class="text-body-lg font-semibold text-text-primary">No guide requests yet</h2>
					<p class="mt-1 max-w-[240px] text-caption text-text-muted">
						Browse verified local guides and send your first request.
					</p>
					<a href="/guides" class="btn-primary mt-5 w-auto px-5 py-2.5 text-caption">Find a guide</a>
				</div>
			{:else}
				<div class="flex flex-col gap-3">
					{#each requests as request (request.id)}
						<article class="card space-y-3">
							<div class="flex items-center gap-3">
								<a href={`/guides/${request.guide.id}`} class="h-11 w-11 shrink-0 overflow-hidden rounded-full bg-slate-100">
									{#if request.guide.photoUrl}
										<img src={apiUrl(request.guide.photoUrl)} alt={request.guide.name} class="h-full w-full object-cover" />
									{:else}
										<span class="flex h-full w-full items-center justify-center text-caption font-semibold text-deep-teal">
											{request.guide.name.slice(0, 1)}
										</span>
									{/if}
								</a>
								<div class="min-w-0 flex-1">
									<a href={`/guides/${request.guide.id}`} class="block truncate text-body-lg font-semibold text-text-primary">
										{request.guide.name}
									</a>
									<p class="truncate text-caption text-text-muted">
										{request.guide.region}, {request.guide.country === 'UG' ? 'Uganda' : 'Kenya'}
									</p>
								</div>
								<span class="shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold {statusClass(request.status)}">
									{statusLabel(request.status)}
								</span>
							</div>

							<div class="grid grid-cols-2 gap-2 rounded-xl bg-bg p-3 text-caption">
								<div>
									<p class="text-[10px] font-semibold uppercase tracking-wide text-text-muted">Dates</p>
									<p class="mt-0.5 text-text-primary">
										{formatDate(request.startDate)}{#if request.endDate !== request.startDate} – {formatDate(request.endDate)}{/if}
									</p>
								</div>
								<div>
									<p class="text-[10px] font-semibold uppercase tracking-wide text-text-muted">Group</p>
									<p class="mt-0.5 text-text-primary">{request.groupSize} {request.groupSize === 1 ? 'person' : 'people'}</p>
								</div>
								<div class="col-span-2">
									<p class="text-[10px] font-semibold uppercase tracking-wide text-text-muted">Meeting point</p>
									<p class="mt-0.5 text-text-primary">{request.meetingPoint}</p>
								</div>
								<div>
									<p class="text-[10px] font-semibold uppercase tracking-wide text-text-muted">Language</p>
									<p class="mt-0.5 text-text-primary">{request.preferredLanguage}</p>
								</div>
							</div>

							{#if request.notes}
								<p class="text-caption text-text-muted">“{request.notes}”</p>
							{/if}

							{#if request.status === 'declined' && request.declineReason}
								<p class="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-caption font-medium text-red-700">
									Declined: {request.declineReason}
								</p>
							{/if}

							{#if request.guidePhone}
								<div class="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5">
									<div>
										<p class="text-[10px] font-semibold uppercase tracking-wide text-emerald-700">Guide contact</p>
										<p class="text-body-rg font-semibold text-emerald-900">{request.guidePhone}</p>
									</div>
									<a
										href={`tel:${request.guidePhone}`}
										class="rounded-xl bg-emerald-600 px-3.5 py-2 text-caption font-semibold text-white"
									>
										Call
									</a>
								</div>
								<p class="text-[10px] leading-snug text-emerald-800">
									Book through the app so your trip is recorded
								</p>
							{/if}

							{#if request.events.length > 0}
								<details class="rounded-xl border border-border bg-bg px-3 py-2">
									<summary class="cursor-pointer text-caption font-semibold text-text-primary">
										Status history ({request.events.length})
									</summary>
									<ol class="mt-2 space-y-2 border-l-2 border-border pl-3">
										{#each request.events as event (event.id)}
											<li class="text-[11px] leading-snug text-text-muted">
												<span class="font-semibold text-text-primary">{eventLabel(event.fromStatus, event.toStatus)}</span>
												· {formatDateTime(event.createdAt)}
												{#if event.actorName}
													<br />by {event.actorName} ({event.actorRole})
												{/if}
												{#if event.note}
													<br />“{event.note}”
												{/if}
											</li>
										{/each}
									</ol>
								</details>
							{/if}

							{#if request.status === 'pending' || request.status === 'accepted'}
								<button
									type="button"
									class="w-full rounded-xl border border-border bg-white py-2.5 text-caption font-semibold text-red-600 transition hover:bg-red-50"
									disabled={actionId === request.id}
									onclick={() => cancel(request.id)}
								>
									{actionId === request.id ? 'Cancelling…' : 'Cancel request'}
								</button>
							{/if}
						</article>
					{/each}
				</div>
			{/if}
		</div>
	</div>
</PhoneGate>
