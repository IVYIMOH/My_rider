<script lang="ts">
	import Icon from '$lib/components/Icon.svelte';
	import ErrorState from '$lib/components/ErrorState.svelte';
	import AuthImage from '$lib/components/AuthImage.svelte';
	import { getAdminGuides, moderateGuide } from '$lib/api';
	import { session } from '$lib/auth';
	import { ApiError, httpBlob } from '$lib/http';
	import type { AdminGuide, GuideStatus } from '$lib/types';

	type Filter = 'all' | GuideStatus;

	const tabs: Array<{ id: Filter; label: string }> = [
		{ id: 'pending', label: 'Pending' },
		{ id: 'approved', label: 'Approved' },
		{ id: 'rejected', label: 'Rejected' },
		{ id: 'suspended', label: 'Suspended' },
		{ id: 'all', label: 'All' }
	];

	let guides = $state<AdminGuide[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let errorCode = $state('');
	let actionError = $state<string | null>(null);
	let filter = $state<Filter>('pending');
	let busy = $state<number | null>(null);
	let rejectId = $state<number | null>(null);
	let rejectReason = $state('');

	let licenseModal = $state<{ name: string; url: string; mime: string } | null>(null);

	const token = $derived($session?.token ?? null);
	const visible = $derived(
		filter === 'all'
			? guides
			: filter === 'pending'
				? guides.filter((g) => g.status === 'pending' || (g.status === 'approved' && g.pendingReview))
				: filter === 'approved'
					? guides.filter((g) => g.status === 'approved' && !g.pendingReview)
					: guides.filter((g) => g.status === filter)
	);

	function countFor(status: Filter): number {
		if (status === 'all') return guides.length;
		if (status === 'pending') {
			return guides.filter((g) => g.status === 'pending' || (g.status === 'approved' && g.pendingReview)).length;
		}
		if (status === 'approved') return guides.filter((g) => g.status === 'approved' && !g.pendingReview).length;
		return guides.filter((g) => g.status === status).length;
	}

	async function load() {
		loading = true;
		error = null;
		errorCode = '';
		try {
			guides = await getAdminGuides();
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

	async function act(guide: AdminGuide, action: 'approve' | 'reject' | 'suspend', reason?: string) {
		busy = guide.id;
		actionError = null;
		try {
			await moderateGuide(guide.id, action, reason);
			rejectId = null;
			rejectReason = '';
			await load();
		} catch (e) {
			actionError = (e as Error).message;
		} finally {
			busy = null;
		}
	}

	async function openLicense(guide: AdminGuide) {
		const document = guide.pendingLicense ?? guide.license;
		if (!document || !token) return;
		busy = guide.id;
		actionError = null;
		try {
			const blob = await httpBlob(document.url, token);
			licenseModal = {
				name: guide.name,
				url: URL.createObjectURL(blob),
				mime: document.mime ?? blob.type
			};
		} catch (e) {
			actionError = (e as Error).message;
		} finally {
			busy = null;
		}
	}

	function closeLicense() {
		if (licenseModal) URL.revokeObjectURL(licenseModal.url);
		licenseModal = null;
	}

	function statusBadge(status: GuideStatus): string {
		switch (status) {
			case 'approved':
				return 'bg-emerald-50 text-emerald-700';
			case 'pending':
				return 'bg-amber-50 text-amber-700';
			case 'rejected':
				return 'bg-red-50 text-red-700';
			default:
				return 'bg-slate-100 text-slate-600';
		}
	}

	function countryName(code: string): string {
		return code === 'UG' ? 'Uganda' : 'Kenya';
	}

	function initials(name: string): string {
		return name
			.split(' ')
			.map((part) => part[0])
			.join('')
			.slice(0, 2)
			.toUpperCase();
	}
</script>

{#if loading}
	<div class="grid gap-3">
		{#each Array(3) as _}
			<div class="h-40 animate-pulse rounded-2xl bg-slate-100"></div>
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

	{#if actionError}
		<p class="mb-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-caption font-medium text-red-700">
			{actionError}
		</p>
	{/if}

	{#if visible.length === 0}
		<div class="card flex flex-col items-center justify-center py-12 text-center">
			<div class="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-light-teal text-deep-teal">
				<Icon name="compass" size={22} />
			</div>
			<h2 class="text-body-lg font-semibold text-text-primary">
				{filter === 'pending' ? 'No guides waiting for review' : 'No guides in this view'}
			</h2>
			<p class="mt-1 text-caption text-text-muted">Guide applications will appear here.</p>
		</div>
	{:else}
		<div class="flex flex-col gap-4">
			{#each visible as guide (guide.id)}
				<article class="card space-y-4">
					<div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
						<div class="flex min-w-0 items-start gap-3">
							<div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-light-teal text-body-rg font-semibold text-deep-teal">
								{initials(guide.name)}
							</div>
							<div class="min-w-0">
								<div class="flex flex-wrap items-center gap-2">
									<p class="truncate text-body-lg font-semibold text-text-primary">{guide.name}</p>
									<span class="rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize {statusBadge(guide.status)}">
										{guide.status}
									</span>
									{#if guide.pendingReview}
										<span class="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700">
											Changes pending
										</span>
									{/if}
									{#if !guide.available && guide.status === 'approved'}
										<span class="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">Unavailable</span>
									{/if}
								</div>
								<p class="mt-0.5 truncate text-caption text-text-muted">
									{guide.email ?? 'No email'}
									{#if guide.phone}· {guide.phone}{/if}
									{#if guide.phone && !guide.phoneVerified}
										<span class="text-amber-700">(unverified)</span>
									{/if}
								</p>
								{#if guide.status === 'approved' && guide.approvedPhone && guide.approvedPhone !== guide.phone}
									<p class="mt-0.5 text-caption text-amber-700">
										Public phone: {guide.approvedPhone} · Pending phone: {guide.phone ?? 'none'}
									</p>
								{/if}
								<p class="mt-0.5 text-caption text-text-muted">
									{guide.region}, {countryName(guide.country)} · {guide.dayRate.currency}
									{guide.dayRate.amount.toLocaleString('en-US')}/day
								</p>
							</div>
						</div>
						<div class="flex flex-wrap gap-2">
								{#if guide.status !== 'approved' || guide.pendingReview}
								<button
									type="button"
									class="btn-primary shrink-0 px-3.5 py-2 text-caption"
									disabled={busy === guide.id}
									onclick={() => act(guide, 'approve')}
								>
										{guide.status === 'approved' ? 'Approve changes' : 'Approve'}
								</button>
							{/if}
								{#if guide.status !== 'rejected' && (guide.status !== 'approved' || guide.pendingReview)}
								<button
									type="button"
									class="btn-secondary shrink-0 px-3.5 py-2 text-caption text-red-600"
									disabled={busy === guide.id}
									onclick={() => {
										rejectId = rejectId === guide.id ? null : guide.id;
										rejectReason = '';
									}}
								>
										{guide.status === 'approved' ? 'Reject changes' : 'Reject'}
								</button>
							{/if}
							{#if guide.status !== 'suspended'}
								<button
									type="button"
									class="btn-secondary shrink-0 px-3.5 py-2 text-caption"
									disabled={busy === guide.id}
									onclick={() => act(guide, 'suspend')}
								>
									Suspend
								</button>
							{/if}
						</div>
					</div>

					{#if rejectId === guide.id}
						<div class="flex flex-col gap-2 rounded-xl border border-red-200 bg-red-50 p-3 sm:flex-row">
							<input
								class="field-input flex-1 py-2 text-body-rg"
								type="text"
								placeholder="Reason for rejection (required)"
								bind:value={rejectReason}
							/>
							<button
								type="button"
								class="rounded-xl bg-red-600 px-4 py-2 text-caption font-semibold text-white"
								disabled={busy === guide.id || rejectReason.trim().length < 2}
								onclick={() => act(guide, 'reject', rejectReason.trim())}
							>
								{guide.status === 'approved' ? 'Confirm rejecting changes' : 'Confirm rejection'}
							</button>
						</div>
					{/if}

					{#if guide.rejectionReason}
						<p class="rounded-xl border border-border bg-bg px-3 py-2 text-caption text-text-muted">
							<span class="font-semibold text-text-primary">Moderation reason:</span> {guide.rejectionReason}
						</p>
					{/if}
				{#if guide.changeRejectionReason}
					<p class="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-caption text-amber-800">
						<span class="font-semibold">Last change rejected:</span> {guide.changeRejectionReason}
					</p>
				{/if}

					{#if guide.photos.length > 0}
						<div class="flex flex-wrap gap-2">
							{#each guide.photos as photo (photo.id)}
								<div class="relative h-20 w-20 overflow-hidden rounded-xl bg-slate-100">
									<AuthImage
										src={photo.url}
										token={token}
										alt={`${guide.name} photo`}
										class="h-full w-full object-cover"
									/>
									{#if photo.status !== 'approved'}
										<span class="absolute bottom-1 left-1 rounded-full bg-black/70 px-1.5 py-0.5 text-[9px] font-semibold text-white">
											{photo.status === 'pending' ? 'Pending' : 'Removal pending'}
										</span>
									{/if}
								</div>
							{/each}
						</div>
					{/if}

					<p class="text-body-rg leading-relaxed text-text-muted">{guide.bio}</p>

					<div class="grid gap-3 rounded-xl bg-bg p-3 text-caption sm:grid-cols-2">
						<div>
							<p class="font-semibold uppercase tracking-wide text-text-muted">Languages</p>
							<p class="mt-1 text-text-primary">{guide.languages.join(', ')}</p>
						</div>
						<div>
							<p class="font-semibold uppercase tracking-wide text-text-muted">Specialties</p>
							<p class="mt-1 text-text-primary">{guide.specialties.join(', ')}</p>
						</div>
						<div>
							<p class="font-semibold uppercase tracking-wide text-text-muted">License</p>
							<div class="mt-1 flex flex-wrap items-center gap-2">
								<span class="text-text-primary">{guide.licenseNumber}</span>
									{#if guide.status === 'approved' && guide.approvedLicenseNumber && guide.approvedLicenseNumber !== guide.licenseNumber}
										<span class="text-amber-700">Public: {guide.approvedLicenseNumber}</span>
									{/if}
									{#if guide.license || guide.pendingLicense}
									<button
										type="button"
										class="rounded-lg border border-border bg-white px-2 py-0.5 text-[11px] font-semibold text-deep-teal"
										disabled={busy === guide.id}
										onclick={() => openLicense(guide)}
									>
										View document
									</button>
								{:else}
									<span class="text-text-muted">No document</span>
								{/if}
							</div>
								{#if guide.pendingLicense}
									<p class="mt-1 text-[11px] font-medium text-amber-700">New license document pending review</p>
								{/if}
						</div>
						<div>
							<p class="font-semibold uppercase tracking-wide text-text-muted">Consent</p>
							<p class="mt-1 text-text-primary">
									{guide.consentPublish ? 'Phone, photos & socials publish consent given' : 'Consent missing'}
							</p>
						</div>
					</div>

						{#if guide.socials.length > 0}
							<div class="rounded-xl bg-bg p-3">
								<p class="text-caption font-semibold uppercase tracking-wide text-text-muted">Social links</p>
								<div class="mt-2 flex flex-col gap-1.5">
									{#each guide.socials as social (`${social.platform}-${social.status}`)}
										<div class="flex flex-wrap items-center gap-2 text-caption">
											<span class="font-semibold capitalize text-text-primary">{social.platform}</span>
											{#if social.status !== 'approved'}
												<span class="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
													{social.status === 'pending' ? 'Pending' : 'Removal pending'}
												</span>
											{/if}
											<a
												href={social.url}
												target="_blank"
												rel="noopener noreferrer"
												class="min-w-0 truncate text-deep-teal underline"
											>
												{social.url}
											</a>
										</div>
									{/each}
								</div>
							</div>
						{/if}
				</article>
			{/each}
		</div>
	{/if}
{/if}

{#if licenseModal}
	<button type="button" class="fixed inset-0 z-40 bg-black/50" aria-label="Close license" onclick={closeLicense}></button>
	<div class="fixed inset-0 z-50 flex items-center justify-center p-4">
		<div class="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
			<div class="flex items-center justify-between border-b border-border px-4 py-3">
				<p class="text-body-rg font-semibold text-text-primary">License — {licenseModal.name}</p>
				<button type="button" class="text-text-muted" onclick={closeLicense}>✕</button>
			</div>
			<div class="min-h-0 flex-1 overflow-auto bg-slate-100">
				{#if licenseModal.mime === 'application/pdf'}
					<iframe src={licenseModal.url} title="Guide license document" class="h-[75vh] w-full"></iframe>
				{:else}
					<img src={licenseModal.url} alt="Guide license document" class="mx-auto max-h-[75vh] object-contain" />
				{/if}
			</div>
		</div>
	</div>
{/if}
