<script lang="ts">
	import { goto } from '$app/navigation';
	import TopBar from '$lib/components/TopBar.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import ErrorState from '$lib/components/ErrorState.svelte';
	import PhoneGate from '$lib/components/PhoneGate.svelte';
	import AuthImage from '$lib/components/AuthImage.svelte';
	import {
		getGuideMe,
		getGuideMeRequests,
		sendGuidePhoneCode,
		updateGuideMe,
		updateGuideSocials,
		uploadGuidePhoto,
		deleteGuidePhoto,
		uploadGuideLicense,
		resubmitGuide,
		acceptGuideRequest,
		declineGuideRequest,
		completeGuideRequest
	} from '$lib/api';
	import { session, isAuthenticated } from '$lib/auth';
	import { ApiError, httpBlob } from '$lib/http';
	import type { GuideMe, GuideMeRequest, GuideRequestStatus, GuideSocial, SocialPlatform } from '$lib/api';

	const MAX_PHOTOS = 6;
	const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
	const MAX_LICENSE_BYTES = 5 * 1024 * 1024;

	const socialPlatforms: SocialPlatform[] = ['instagram', 'facebook', 'tiktok', 'x', 'youtube'];

	let guide = $state<GuideMe | null>(null);
	let requests = $state<GuideMeRequest[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let errorCode = $state('');
	let actionError = $state<string | null>(null);
	let busy = $state<string | null>(null);

	let editName = $state('');
	let editPhone = $state('');
	let phoneCode = $state('');
	let phoneCodeSent = $state(false);
	let sentPhoneInput = $state('');
	let phoneCodeMessage = $state<string | null>(null);
	let devPhoneCode = $state<string | null>(null);
	let editBio = $state('');
	let editCountry = $state<'UG' | 'KE'>('UG');
	let editRegion = $state('');
	let editLanguages = $state('');
	let editSpecialties = $state('');
	let editRate = $state<number | ''>('');
	let editLicenseNumber = $state('');
	let editAvailable = $state(false);

	let socialValues = $state<Record<SocialPlatform, string>>({
		instagram: '',
		facebook: '',
		tiktok: '',
		x: '',
		youtube: ''
	});

	let declineId = $state<number | null>(null);
	let declineReason = $state('');

	let licensePreviewUrl = $state<string | null>(null);
	let licensePreviewMime = $state('');

	const token = $derived($session?.token ?? null);

	function syncForm(g: GuideMe) {
		editName = g.name;
		editPhone = g.phone ?? '';
		editBio = g.bio;
		editCountry = g.country;
		editRegion = g.region;
		editLanguages = g.languages.join(', ');
		editSpecialties = g.specialties.join(', ');
		editRate = g.dayRate.amount;
		editLicenseNumber = g.licenseNumber;
		editAvailable = g.available;
		const next: Record<SocialPlatform, string> = {
			instagram: '',
			facebook: '',
			tiktok: '',
			x: '',
			youtube: ''
		};
		for (const social of g.socials) next[social.platform] = social.url;
		socialValues = next;
	}

	function resetPhoneCode() {
		phoneCode = '';
		phoneCodeSent = false;
		sentPhoneInput = '';
		phoneCodeMessage = null;
		devPhoneCode = null;
	}

	function onEditPhoneInput(event: Event) {
		editPhone = (event.currentTarget as HTMLInputElement).value;
		if (phoneCodeSent && editPhone.trim() !== sentPhoneInput) resetPhoneCode();
	}

	async function sendPhoneCode() {
		if (editPhone.trim().length < 8) {
			actionError = 'Enter a valid phone number.';
			return;
		}
		await run('phone-code', async () => {
			const result = await sendGuidePhoneCode(editPhone.trim());
			sentPhoneInput = editPhone.trim();
			phoneCodeSent = true;
			phoneCodeMessage = `Code sent to ${result.phone}.`;
			devPhoneCode = result.devCode ?? null;
		});
	}

	async function load() {
		if (!isAuthenticated()) return;
		loading = true;
		error = null;
		errorCode = '';
		try {
			const [profile, incoming] = await Promise.all([getGuideMe(), getGuideMeRequests()]);
			guide = profile;
			requests = incoming;
			syncForm(profile);
		} catch (e) {
			if (e instanceof ApiError && (e.status === 404 || e.status === 403)) {
				guide = null;
				requests = [];
			} else {
				error = (e as Error).message;
				errorCode = e instanceof ApiError ? e.code : '';
			}
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		$session?.token;
		load();
	});

	function splitList(value: string): string[] {
		return value
			.split(',')
			.map((item) => item.trim())
			.filter(Boolean);
	}

	async function run(key: string, action: () => Promise<void>) {
		busy = key;
		actionError = null;
		try {
			await action();
		} catch (e) {
			actionError = (e as Error).message;
		} finally {
			busy = null;
		}
	}

	async function saveProfile(event: SubmitEvent) {
		event.preventDefault();
		const currentGuide = guide;
		if (!currentGuide) return;
		await run('profile', async () => {
			const languages = splitList(editLanguages);
			const specialties = splitList(editSpecialties);
			const amount = Number(editRate);
			if (!languages.length || !specialties.length) {
				throw new Error('Add at least one language and one specialty.');
			}
			if (!Number.isFinite(amount) || amount <= 0) {
				throw new Error('Enter a valid day rate.');
			}
			const payload: Parameters<typeof updateGuideMe>[0] = {
				name: editName.trim(),
				bio: editBio.trim(),
				country: editCountry,
				region: editRegion.trim(),
				languages,
				specialties,
				dayRateAmount: Math.round(amount),
				dayRateCurrency: editCountry === 'UG' ? 'UGX' : 'KES',
				licenseNumber: editLicenseNumber.trim()
			};
			const nextPhone = editPhone.trim();
			if (nextPhone !== (currentGuide.phone ?? '')) {
				if (nextPhone.length < 8) throw new Error('Enter a valid phone number.');
				if (!phoneCodeSent) throw new Error('Send a verification code to your new phone number first.');
				if (!/^[0-9]{6}$/.test(phoneCode.trim())) throw new Error('Enter the 6-digit verification code.');
				payload.phone = nextPhone;
				payload.phoneCode = phoneCode.trim();
			}
			if (currentGuide.status === 'approved') payload.available = editAvailable;
			const updated = await updateGuideMe(payload);
			guide = updated;
			syncForm(updated);
			resetPhoneCode();
		});
	}

	async function toggleAvailability() {
		if (!guide) return;
		await run('availability', async () => {
			const updated = await updateGuideMe({ available: !guide!.available });
			guide = updated;
			editAvailable = updated.available;
		});
	}

	async function saveSocials() {
		await run('socials', async () => {
			const links: GuideSocial[] = socialPlatforms
				.map((platform) => ({ platform, url: socialValues[platform].trim() }))
				.filter((link) => link.url.length > 0);
			const updated = await updateGuideSocials(links);
			guide = updated;
			syncForm(updated);
		});
	}

	async function addPhoto(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
			actionError = 'Photos must be JPEG, PNG or WebP images.';
			return;
		}
		if (file.size > MAX_PHOTO_BYTES) {
			actionError = 'Each photo must be 2 MB or smaller.';
			return;
		}
		await run('photo', async () => {
			const updated = await uploadGuidePhoto(file);
			guide = updated;
		});
	}

	async function removePhoto(id: number) {
		await run(`photo-${id}`, async () => {
			const updated = await deleteGuidePhoto(id);
			guide = updated;
		});
	}

	async function replaceLicense(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		const allowed = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
		if (!allowed.includes(file.type)) {
			actionError = 'License must be a PDF, JPEG, PNG or WebP file.';
			return;
		}
		if (file.size > MAX_LICENSE_BYTES) {
			actionError = 'License document must be 5 MB or smaller.';
			return;
		}
		await run('license', async () => {
			const updated = await uploadGuideLicense(file);
			guide = updated;
		});
	}

	async function openLicense() {
		if (!guide?.license || !token) return;
		await run('license-view', async () => {
			const blob = await httpBlob(guide!.license!.url, token);
			licensePreviewUrl = URL.createObjectURL(blob);
			licensePreviewMime = guide!.license!.mime ?? blob.type;
		});
	}

	function closeLicense() {
		if (licensePreviewUrl) URL.revokeObjectURL(licensePreviewUrl);
		licensePreviewUrl = null;
	}

	async function resubmit() {
		await run('resubmit', async () => {
			const updated = await resubmitGuide();
			guide = updated;
			syncForm(updated);
		});
	}

	async function acceptRequest(id: number) {
		await run(`accept-${id}`, async () => {
			await acceptGuideRequest(id);
			requests = await getGuideMeRequests();
		});
	}

	async function declineRequest(id: number) {
		await run(`decline-${id}`, async () => {
			await declineGuideRequest(id, declineReason.trim() || undefined);
			declineId = null;
			declineReason = '';
			requests = await getGuideMeRequests();
		});
	}

	async function completeRequest(id: number) {
		await run(`complete-${id}`, async () => {
			await completeGuideRequest(id);
			requests = await getGuideMeRequests();
		});
	}

	function statusLabel(status: GuideRequestStatus): string {
		return status.charAt(0).toUpperCase() + status.slice(1);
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
	<title>Guide dashboard — SipiRider</title>
</svelte:head>

<PhoneGate role="tourist" title="Sign in to manage your guide profile" onSuccess={load}>
	<div class="app-frame flex flex-col bg-white">
		<TopBar title="Guide dashboard" onBack={() => history.back()} />

		<div class="flex-1 overflow-y-auto px-5 pb-10">
			{#if loading}
				<div class="space-y-3">
					{#each Array(3) as _}
						<div class="h-24 animate-pulse rounded-2xl bg-slate-100"></div>
					{/each}
				</div>
			{:else if error}
				<ErrorState message={error} code={errorCode} retry={load} />
			{:else if !guide}
				<div class="flex flex-col items-center justify-center py-14 text-center">
					<div class="mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-light-teal text-deep-teal">
						<Icon name="compass" size={24} class="text-primary-teal" />
					</div>
					<h2 class="text-body-lg font-semibold text-text-primary">You don't have a guide profile yet</h2>
					<p class="mt-1 max-w-[250px] text-caption text-text-muted">
						Apply to join SipiRider as a verified local guide.
					</p>
					<button type="button" class="btn-primary mt-5 w-auto px-5 py-2.5 text-caption" onclick={() => goto('/guides/apply')}>
						Become a guide
					</button>
				</div>
			{:else}
				{#if actionError}
					<p class="mb-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-caption font-medium text-red-700">
						{actionError}
					</p>
				{/if}

				<!-- Status banner -->
				{#if guide.status === 'pending'}
					<div class="rounded-2xl border border-amber-200 bg-amber-50 p-4">
						<p class="flex items-center gap-2 text-body-rg font-semibold text-amber-800">
							<Icon name="clock" size={17} /> Pending review
						</p>
						<p class="mt-1 text-caption text-amber-700">
							Your profile is hidden from tourists until an admin approves it.
						</p>
					</div>
				{:else if guide.status === 'approved'}
					<div class="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
						<div>
							<p class="flex items-center gap-2 text-body-rg font-semibold text-emerald-800">
								<Icon name="shield" size={17} /> Approved &amp; live
							</p>
							<p class="mt-1 text-caption text-emerald-700">Tourists can find and request you.</p>
						</div>
						<button
							type="button"
							class="shrink-0 rounded-xl px-3.5 py-2 text-caption font-semibold {guide.available
								? 'bg-emerald-600 text-white'
								: 'bg-white text-slate-600 border border-border'}"
							disabled={busy === 'availability'}
							onclick={toggleAvailability}
						>
							{guide.available ? 'Available' : 'Unavailable'}
						</button>
					</div>
					{#if guide.pendingReview}
						<div class="mt-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
							<p class="flex items-center gap-2 text-body-rg font-semibold text-amber-800">
								<Icon name="clock" size={17} /> Changes pending review
							</p>
							<p class="mt-1 text-caption text-amber-700">
								Your previously approved phone number, photos and social links stay visible until an admin
								approves your changes.
							</p>
						</div>
					{/if}
					{#if guide.changeRejectionReason}
						<div class="mt-3 rounded-2xl border border-red-200 bg-red-50 p-4">
							<p class="text-caption font-semibold text-red-800">Last change was not approved</p>
							<p class="mt-1 text-caption text-red-700">{guide.changeRejectionReason}</p>
							<p class="mt-1 text-caption text-red-700">Your previously approved profile remains live.</p>
						</div>
					{/if}
				{:else if guide.status === 'rejected'}
					<div class="rounded-2xl border border-red-200 bg-red-50 p-4">
						<p class="flex items-center gap-2 text-body-rg font-semibold text-red-800">
							<Icon name="shield" size={17} /> Application rejected
						</p>
						{#if guide.rejectionReason}
							<p class="mt-1 text-caption text-red-700">Reason: {guide.rejectionReason}</p>
						{/if}
						<p class="mt-1 text-caption text-red-700">
							Update your profile, photos or license below, then resubmit for review.
						</p>
						<button
							type="button"
							class="btn-primary mt-3 py-2.5 text-caption"
							disabled={busy === 'resubmit'}
							onclick={resubmit}
						>
							{busy === 'resubmit' ? 'Resubmitting…' : 'Resubmit for review'}
						</button>
					</div>
				{:else if guide.status === 'suspended'}
					<div class="rounded-2xl border border-slate-200 bg-slate-100 p-4">
						<p class="flex items-center gap-2 text-body-rg font-semibold text-slate-800">
							<Icon name="shield" size={17} /> Account suspended
						</p>
						{#if guide.rejectionReason}
							<p class="mt-1 text-caption text-slate-600">Reason: {guide.rejectionReason}</p>
						{/if}
						<p class="mt-1 text-caption text-slate-600">Contact SipiRider support to resolve this.</p>
					</div>
				{/if}

				<!-- Incoming requests -->
				<section class="mt-6">
					<div class="mb-3 flex items-center justify-between">
						<h2 class="text-h2 text-text-primary">Requests</h2>
						<span class="text-caption text-text-muted">{requests.filter((r) => r.status === 'pending').length} pending</span>
					</div>
					{#if requests.length === 0}
						<div class="rounded-2xl border border-dashed border-border p-6 text-center">
							<p class="text-body-rg font-medium text-text-primary">No requests yet</p>
							<p class="mt-1 text-caption text-text-muted">New tourist requests will show up here.</p>
						</div>
					{:else}
						<div class="flex flex-col gap-3">
							{#each requests as request (request.id)}
								<article class="card space-y-3">
									<div class="flex items-start justify-between gap-2">
										<div class="min-w-0">
											<p class="truncate text-body-lg font-semibold text-text-primary">{request.touristName}</p>
											<p class="text-caption text-text-muted">
												{formatDate(request.startDate)}{#if request.endDate !== request.startDate} – {formatDate(request.endDate)}{/if}
												· {request.groupSize} {request.groupSize === 1 ? 'person' : 'people'}
											</p>
										</div>
										<span class="shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold {statusClass(request.status)}">
											{statusLabel(request.status)}
										</span>
									</div>
									<div class="rounded-xl bg-bg p-3 text-caption text-text-muted">
										<p><span class="font-semibold text-text-primary">Meeting:</span> {request.meetingPoint}</p>
										<p class="mt-1"><span class="font-semibold text-text-primary">Language:</span> {request.preferredLanguage}</p>
										{#if request.notes}
											<p class="mt-1"><span class="font-semibold text-text-primary">Notes:</span> {request.notes}</p>
										{/if}
									</div>

									{#if request.status === 'accepted' && request.touristPhone}
										<div class="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5">
											<div>
												<p class="text-[10px] font-semibold uppercase tracking-wide text-emerald-700">Tourist contact</p>
												<p class="text-body-rg font-semibold text-emerald-900">{request.touristPhone}</p>
											</div>
											<a href={`tel:${request.touristPhone}`} class="rounded-xl bg-emerald-600 px-3.5 py-2 text-caption font-semibold text-white">Call</a>
										</div>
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

									{#if request.status === 'pending'}
										{#if declineId === request.id}
											<div class="space-y-2">
												<input
													class="field-input py-2.5 text-body-rg"
													type="text"
													placeholder="Reason for declining (optional)"
													bind:value={declineReason}
												/>
												<div class="flex gap-2">
													<button
														type="button"
														class="flex-1 rounded-xl bg-red-600 py-2 text-caption font-semibold text-white"
														disabled={busy === `decline-${request.id}`}
														onclick={() => declineRequest(request.id)}
													>
														{busy === `decline-${request.id}` ? 'Declining…' : 'Confirm decline'}
													</button>
													<button
														type="button"
														class="rounded-xl border border-border bg-white px-3 py-2 text-caption font-semibold text-text-primary"
														onclick={() => {
															declineId = null;
															declineReason = '';
														}}
													>
														Cancel
													</button>
												</div>
											</div>
										{:else}
											<div class="flex gap-2">
												<button
													type="button"
													class="btn-primary flex-1 py-2.5 text-caption"
													disabled={busy === `accept-${request.id}` || guide.status !== 'approved'}
													onclick={() => acceptRequest(request.id)}
												>
													{busy === `accept-${request.id}` ? 'Accepting…' : 'Accept'}
												</button>
												<button
													type="button"
													class="flex-1 rounded-xl border border-border bg-white py-2.5 text-caption font-semibold text-red-600"
													onclick={() => {
														declineId = request.id;
														declineReason = '';
													}}
												>
													Decline
												</button>
											</div>
										{/if}
									{:else if request.status === 'accepted'}
										<button
											type="button"
											class="btn-primary py-2.5 text-caption"
											disabled={busy === `complete-${request.id}`}
											onclick={() => completeRequest(request.id)}
										>
											{busy === `complete-${request.id}` ? 'Saving…' : 'Mark completed'}
										</button>
									{/if}
								</article>
							{/each}
						</div>
					{/if}
				</section>

				<!-- Photos -->
				<section class="mt-6">
					<div class="mb-2 flex items-center justify-between">
						<h2 class="text-h2 text-text-primary">Photos</h2>
						<span class="text-caption text-text-muted">{guide.photos.length}/{MAX_PHOTOS}</span>
					</div>
						<p class="mb-3 text-caption text-text-muted">
							New photos and removals stay hidden until an admin approves them. The previously approved photo
							remains visible while a removal is reviewed.
						</p>
					<div class="grid grid-cols-3 gap-2">
						{#each guide.photos as photo (photo.id)}
							<div class="relative aspect-square overflow-hidden rounded-xl bg-slate-100">
								<AuthImage src={photo.url} token={token} alt="Guide photo" class="h-full w-full object-cover" />
									{#if photo.status === 'pending'}
										<span class="absolute bottom-1.5 left-1.5 rounded-full bg-amber-500 px-1.5 py-0.5 text-[9px] font-semibold text-white">
											Pending
										</span>
									{:else if photo.status === 'pending_delete'}
										<span class="absolute bottom-1.5 left-1.5 rounded-full bg-slate-800/80 px-1.5 py-0.5 text-[9px] font-semibold text-white">
											Removal pending
										</span>
									{/if}
								<button
									type="button"
									class="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-xs text-white"
									aria-label="Delete photo"
										disabled={busy === `photo-${photo.id}` || guide.photos.length <= 1 || photo.status === 'pending_delete'}
									onclick={() => removePhoto(photo.id)}
								>
									✕
								</button>
							</div>
						{/each}
					</div>
					{#if guide.photos.length < MAX_PHOTOS}
						<label class="mt-3 flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-bg px-4 py-3 text-caption font-semibold text-deep-teal">
							<Icon name="camera" size={17} />
							{busy === 'photo' ? 'Uploading…' : 'Add a photo'}
							<input class="sr-only" type="file" accept="image/jpeg,image/png,image/webp" onchange={addPhoto} />
						</label>
					{/if}
				</section>

				<!-- Profile form -->
				<section class="mt-6">
					<h2 class="text-h2 text-text-primary">Profile</h2>
					<form class="mt-3 flex flex-col gap-4" onsubmit={saveProfile}>
						<div>
							<label class="field-label" for="edit-name">Full name</label>
							<input id="edit-name" class="field-input" type="text" bind:value={editName} required />
						</div>
							<div>
								<label class="field-label" for="edit-phone">Phone number</label>
								<div class="flex gap-2">
									<input
										id="edit-phone"
										class="field-input min-w-0 flex-1"
										type="tel"
										inputmode="tel"
										autocomplete="tel"
										value={editPhone}
										oninput={onEditPhoneInput}
										required
									/>
									<button
										type="button"
										class="shrink-0 rounded-xl border border-border bg-white px-3.5 py-2 text-caption font-semibold text-deep-teal disabled:opacity-50"
										disabled={busy === 'phone-code' || editPhone.trim().length < 8}
										onclick={sendPhoneCode}
									>
										{busy === 'phone-code' ? 'Sending…' : phoneCodeSent ? 'Resend code' : 'Send code'}
									</button>
								</div>
								{#if guide.approvedPhone}
									<p class="mt-1.5 text-[11px] text-text-muted">Publicly visible: {guide.approvedPhone}</p>
								{/if}
								{#if guide.status === 'approved' && guide.phone && guide.phone !== guide.approvedPhone}
									<p class="mt-1 text-[11px] text-amber-700">
										{guide.phone} is pending approval and stays hidden until an admin approves it.
									</p>
								{/if}
							</div>
							{#if phoneCodeSent}
								<div>
									<label class="field-label" for="edit-phone-code">Verification code</label>
									<input
										id="edit-phone-code"
										class="field-input"
										type="text"
										inputmode="numeric"
										autocomplete="one-time-code"
										maxlength="6"
										placeholder="6-digit code"
										bind:value={phoneCode}
										required
									/>
									{#if phoneCodeMessage}
										<p class="mt-1.5 text-[11px] font-medium text-deep-teal">{phoneCodeMessage}</p>
									{/if}
									{#if devPhoneCode}
										<p class="mt-1 text-[11px] text-amber-700">Test mode code: {devPhoneCode}</p>
									{/if}
								</div>
							{/if}
						<div>
							<label class="field-label" for="edit-bio">Bio</label>
							<textarea id="edit-bio" class="field-input min-h-24 py-3 text-body-rg" bind:value={editBio} required></textarea>
						</div>
						<div class="grid grid-cols-2 gap-3">
							<div>
								<label class="field-label" for="edit-country">Country</label>
								<select id="edit-country" class="field-input py-2.5 text-body-rg" bind:value={editCountry}>
									<option value="UG">Uganda</option>
									<option value="KE">Kenya</option>
								</select>
							</div>
							<div>
								<label class="field-label" for="edit-region">Region</label>
								<input id="edit-region" class="field-input py-2.5 text-body-rg" type="text" bind:value={editRegion} required />
							</div>
						</div>
						<div>
							<label class="field-label" for="edit-languages">Languages (comma separated)</label>
							<input id="edit-languages" class="field-input" type="text" bind:value={editLanguages} required />
						</div>
						<div>
							<label class="field-label" for="edit-specialties">Specialties (comma separated)</label>
							<input id="edit-specialties" class="field-input" type="text" bind:value={editSpecialties} required />
						</div>
						<div class="grid grid-cols-2 gap-3">
							<div>
								<label class="field-label" for="edit-rate">Day rate ({editCountry === 'UG' ? 'UGX' : 'KES'})</label>
								<input id="edit-rate" class="field-input py-2.5 text-body-rg" type="number" min="1" bind:value={editRate} required />
							</div>
							<div>
								<label class="field-label" for="edit-license">License number</label>
								<input id="edit-license" class="field-input py-2.5 text-body-rg" type="text" bind:value={editLicenseNumber} required />
							</div>
						</div>
							<p class="text-[11px] text-text-muted">
								A changed phone number or license number stays pending until an admin approves it.
							</p>
						<button type="submit" class="btn-primary" disabled={busy === 'profile'}>
							{busy === 'profile' ? 'Saving…' : 'Save profile'}
						</button>
					</form>
				</section>

				<!-- Social links -->
				<section class="mt-6">
					<h2 class="text-h2 text-text-primary">Social links</h2>
					<p class="mb-3 mt-1 text-caption text-text-muted">Changing links sends your profile back to review.</p>
						{#if guide.status === 'approved' && guide.approvedSocials.length > 0}
							<p class="mb-3 text-[11px] text-text-muted">
								Currently public: {guide.approvedSocials.map((social) => social.platform).join(', ')}
							</p>
						{/if}
					<div class="flex flex-col gap-3">
						{#each socialPlatforms as platform}
							<div>
								<label class="field-label flex items-center gap-1.5" for={`edit-social-${platform}`}>
									<Icon name={platform} size={13} />
									{platform}
								</label>
								<input
									id={`edit-social-${platform}`}
									class="field-input py-2.5 text-body-rg"
									type="url"
									placeholder="https://..."
									bind:value={socialValues[platform]}
								/>
							</div>
						{/each}
						<button type="button" class="btn-primary" disabled={busy === 'socials'} onclick={saveSocials}>
							{busy === 'socials' ? 'Saving…' : 'Save social links'}
						</button>
					</div>
				</section>

				<!-- License -->
				<section class="mt-6">
					<h2 class="text-h2 text-text-primary">License document</h2>
					<p class="mb-3 mt-1 text-caption text-text-muted">
						Private — only you and admins can view it. Replacing it sends your profile back to review.
					</p>
					{#if guide.license}
						<div class="card flex items-center justify-between gap-3">
							<div class="min-w-0">
									<div class="flex items-center gap-2">
										<p class="truncate text-body-rg font-semibold text-text-primary">
											{guide.license.mime ?? 'Document'}
										</p>
										{#if guide.license.pending}
											<span class="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
												Pending review
											</span>
										{/if}
									</div>
								<p class="text-caption text-text-muted">
									{guide.license.sizeBytes ? `${Math.ceil(guide.license.sizeBytes / 1024)} KB` : 'Uploaded'}
								</p>
									{#if guide.license.pending}
										<p class="mt-1 text-[11px] text-amber-700">
											The previously approved license stays on file until this document is approved.
										</p>
									{/if}
							</div>
							<button type="button" class="shrink-0 rounded-xl border border-border px-3 py-2 text-caption font-semibold text-deep-teal" onclick={openLicense}>
								View
							</button>
						</div>
					{/if}
					<label class="mt-3 flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-bg px-4 py-3 text-caption font-semibold text-deep-teal">
						<Icon name="id" size={17} />
						{busy === 'license' ? 'Uploading…' : 'Replace license document'}
						<input class="sr-only" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onchange={replaceLicense} />
					</label>
				</section>
			{/if}
		</div>
	</div>
</PhoneGate>

{#if licensePreviewUrl}
	<button type="button" class="fixed inset-0 z-40 bg-black/60" aria-label="Close license preview" onclick={closeLicense}></button>
	<div class="fixed inset-0 z-50 flex items-center justify-center p-4">
		<div class="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
			<div class="flex items-center justify-between border-b border-border px-4 py-3">
				<p class="text-body-rg font-semibold text-text-primary">License document</p>
				<button type="button" class="text-text-muted" onclick={closeLicense}>✕</button>
			</div>
			<div class="min-h-0 flex-1 overflow-auto bg-slate-100">
				{#if licensePreviewMime === 'application/pdf'}
					<iframe src={licensePreviewUrl} title="License document" class="h-[75vh] w-full"></iframe>
				{:else}
					<img src={licensePreviewUrl} alt="License document" class="mx-auto max-h-[75vh] object-contain" />
				{/if}
			</div>
		</div>
	</div>
{/if}
