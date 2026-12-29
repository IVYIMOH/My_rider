<script lang="ts">
	import Icon from '$lib/components/Icon.svelte';
	import ErrorState from '$lib/components/ErrorState.svelte';
	import { getAdminGuideRequests } from '$lib/api';
	import { ApiError } from '$lib/http';
	import type { AdminGuideRequest, GuideRequestStatus } from '$lib/types';

	type Filter = 'all' | GuideRequestStatus;

	const tabs: Array<{ id: Filter; label: string }> = [
		{ id: 'all', label: 'All' },
		{ id: 'pending', label: 'Pending' },
		{ id: 'accepted', label: 'Accepted' },
		{ id: 'declined', label: 'Declined' },
		{ id: 'cancelled', label: 'Cancelled' },
		{ id: 'completed', label: 'Completed' }
	];

	let requests = $state<AdminGuideRequest[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let errorCode = $state('');
	let filter = $state<Filter>('all');

	const visible = $derived(
		filter === 'all' ? requests : requests.filter((request) => request.status === filter)
	);

	function countFor(status: Filter): number {
		return status === 'all'
			? requests.length
			: requests.filter((request) => request.status === status).length;
	}

	async function load() {
		loading = true;
		error = null;
		errorCode = '';
		try {
			requests = await getAdminGuideRequests();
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

	function formatDate(value: string): string {
		const date = new Date(`${value}T00:00:00`);
		if (Number.isNaN(date.getTime())) return value;
		return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
	}

	function dateRange(request: AdminGuideRequest): string {
		if (request.startDate === request.endDate) return formatDate(request.startDate);
		return `${formatDate(request.startDate)} – ${formatDate(request.endDate)}`;
	}

	function statusBadge(status: GuideRequestStatus): string {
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

	function titleCase(value: string): string {
		return value.charAt(0).toUpperCase() + value.slice(1);
	}

	function formatDateTime(value: string): string {
		return new Date(value).toLocaleString('en-GB', {
			day: 'numeric',
			month: 'short',
			year: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	}

	function eventLabel(from: GuideRequestStatus | null, to: GuideRequestStatus): string {
		return from ? `${titleCase(from)} → ${titleCase(to)}` : 'Request created';
	}
</script>

{#if loading}
	<div class="grid gap-3">
		{#each Array(3) as _}
			<div class="h-44 animate-pulse rounded-2xl bg-slate-100"></div>
		{/each}
	</div>
{:else if error}
	<ErrorState message={error} code={errorCode} retry={load} />
{:else}
	<div class="mb-5 flex flex-wrap gap-2">
		{#each tabs as tab}
			<button
				type="button"
				class="rounded-full border px-3.5 py-1.5 text-caption font-semibold transition {filter === tab.id
					? 'border-primary-teal bg-light-teal text-deep-teal'
					: 'border-border bg-white text-text-muted hover:text-text-primary'}"
				onclick={() => (filter = tab.id)}
			>
				{tab.label} ({countFor(tab.id)})
			</button>
		{/each}
	</div>

	{#if visible.length === 0}
		<div class="card flex flex-col items-center justify-center py-12 text-center">
			<div class="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-light-teal text-deep-teal">
				<Icon name="bookings" size={22} />
			</div>
			<h2 class="text-body-lg font-semibold text-text-primary">
				{filter === 'all' ? 'No guide requests yet' : 'No requests in this view'}
			</h2>
			<p class="mt-1 text-caption text-text-muted">Tourist guide requests will appear here.</p>
		</div>
	{:else}
		<div class="flex flex-col gap-4">
			{#each visible as request (request.id)}
				<article class="card space-y-4">
					<div class="flex flex-wrap items-start justify-between gap-3">
						<div class="flex min-w-0 items-start gap-3">
							<div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-light-teal text-caption font-semibold text-deep-teal">
								#{request.id}
							</div>
							<div class="min-w-0">
								<h2 class="text-body-lg font-semibold text-text-primary">{request.guide.name}</h2>
								<p class="text-caption text-text-muted">
									{request.guide.region} · requested by {request.tourist.name}
								</p>
							</div>
						</div>
						<span class="rounded-full px-2.5 py-1 text-caption font-semibold {statusBadge(request.status)}">
							{titleCase(request.status)}
						</span>
					</div>

					<div class="grid gap-3 text-body-rg sm:grid-cols-2">
						<div class="flex items-start gap-2">
							<Icon name="calendar" size={17} class="mt-0.5 shrink-0 text-primary-teal" />
							<div>
								<p class="text-caption text-text-muted">Dates</p>
								<p class="font-medium text-text-primary">{dateRange(request)}</p>
							</div>
						</div>
						<div class="flex items-start gap-2">
							<Icon name="users" size={17} class="mt-0.5 shrink-0 text-primary-teal" />
							<div>
								<p class="text-caption text-text-muted">Group size</p>
								<p class="font-medium text-text-primary">{request.groupSize} {request.groupSize === 1 ? 'person' : 'people'}</p>
							</div>
						</div>
						<div class="flex items-start gap-2">
							<Icon name="pin" size={17} class="mt-0.5 shrink-0 text-primary-teal" />
							<div>
								<p class="text-caption text-text-muted">Meeting point</p>
								<p class="font-medium text-text-primary">{request.meetingPoint}</p>
								{#if request.meetingLat !== null && request.meetingLng !== null}
									<p class="text-caption text-text-muted">
										{request.meetingLat.toFixed(5)}, {request.meetingLng.toFixed(5)}
									</p>
								{/if}
							</div>
						</div>
						<div class="flex items-start gap-2">
							<Icon name="globe" size={17} class="mt-0.5 shrink-0 text-primary-teal" />
							<div>
								<p class="text-caption text-text-muted">Preferred language</p>
								<p class="font-medium text-text-primary">{request.preferredLanguage}</p>
							</div>
						</div>
					</div>

					<div class="grid gap-3 rounded-xl bg-bg p-3 text-caption sm:grid-cols-2">
						<div>
							<p class="font-semibold uppercase tracking-wide text-text-muted">Guide contact</p>
							<p class="mt-1 text-body-rg text-text-primary">{request.guide.name}</p>
							<p class="text-text-muted">{request.guide.phone ?? 'No phone on file'}</p>
						</div>
						<div>
							<p class="font-semibold uppercase tracking-wide text-text-muted">Tourist contact</p>
							<p class="mt-1 text-body-rg text-text-primary">{request.tourist.name}</p>
							<p class="text-text-muted">{request.tourist.phone ?? 'No phone on file'}</p>
						</div>
					</div>

					{#if request.notes}
						<div>
							<p class="text-caption font-semibold uppercase tracking-wide text-text-muted">Notes</p>
							<p class="mt-1 whitespace-pre-wrap text-body-rg text-text-primary">{request.notes}</p>
						</div>
					{/if}

					{#if request.declineReason}
						<p class="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-caption text-red-700">
							<span class="font-semibold">Decline reason:</span> {request.declineReason}
						</p>
					{/if}

						{#if request.events.length > 0}
							<details class="rounded-xl border border-border bg-bg px-3 py-2" open>
								<summary class="cursor-pointer text-caption font-semibold text-text-primary">
									Status history ({request.events.length})
								</summary>
								<ol class="mt-2 space-y-2 border-l-2 border-border pl-3">
									{#each request.events as event (event.id)}
										<li class="text-caption leading-snug text-text-muted">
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
				</article>
			{/each}
		</div>
	{/if}
{/if}
