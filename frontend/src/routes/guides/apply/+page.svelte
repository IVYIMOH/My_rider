<script lang="ts">
	import { goto } from '$app/navigation';
	import TopBar from '$lib/components/TopBar.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import PhoneLoginForm from '$lib/components/PhoneLoginForm.svelte';
	import { applyAsGuide, getGuideMe, sendGuidePhoneCode } from '$lib/api';
	import { session, isAuthenticated } from '$lib/auth';
	import { ApiError } from '$lib/http';
	import type { GuideMe, GuideSocial, SocialPlatform } from '$lib/api';

	const MAX_PHOTOS = 6;
	const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
	const MAX_LICENSE_BYTES = 5 * 1024 * 1024;

	const socialPlatforms: Array<{ platform: SocialPlatform; label: string; placeholder: string }> = [
		{ platform: 'instagram', label: 'Instagram', placeholder: 'https://instagram.com/yourhandle' },
		{ platform: 'facebook', label: 'Facebook', placeholder: 'https://facebook.com/yourpage' },
		{ platform: 'tiktok', label: 'TikTok', placeholder: 'https://tiktok.com/@yourhandle' },
		{ platform: 'x', label: 'X', placeholder: 'https://x.com/yourhandle' },
		{ platform: 'youtube', label: 'YouTube', placeholder: 'https://youtube.com/@yourchannel' }
	];

	let checking = $state(false);
	let existing = $state<GuideMe | null>(null);
	let checkedFor = $state<number | null>(null);

	let name = $state('');
	let phone = $state('');
	let phoneCode = $state('');
	let codeSent = $state(false);
	let sentInput = $state('');
	let codeMessage = $state<string | null>(null);
	let devCode = $state<string | null>(null);
	let sendingCode = $state(false);
	let bio = $state('');
	let country = $state<'UG' | 'KE'>('UG');
	let region = $state('');
	let languagesText = $state('');
	let specialtiesText = $state('');
	let dayRateAmount = $state<number | ''>('');
	let licenseNumber = $state('');
	let socialValues = $state<Record<SocialPlatform, string>>({
		instagram: '',
		facebook: '',
		tiktok: '',
		x: '',
		youtube: ''
	});
	let consentPublish = $state(false);
	let photoItems = $state<Array<{ file: File; url: string }>>([]);
	let licenseFile = $state<File | null>(null);

	let submitting = $state(false);
	let error = $state<string | null>(null);
	let submitted = $state(false);
	let fileError = $state<string | null>(null);

	const authed = $derived(!!$session?.token);
	const currency = $derived(country === 'UG' ? 'UGX' : 'KES');

	async function checkExisting() {
		if (!isAuthenticated()) return;
		const userId = $session?.user.id ?? null;
		if (checkedFor === userId) return;
		checking = true;
		try {
			existing = await getGuideMe();
			checkedFor = userId;
			if (existing) {
				name = existing.name;
			}
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) {
				existing = null;
				checkedFor = userId;
			} else {
				error = (e as Error).message;
			}
		} finally {
			checking = false;
			if (!name && $session?.user.name) name = $session.user.name;
		}
	}

	$effect(() => {
		if ($session?.user.id) checkExisting();
	});

	function addPhotos(event: Event) {
		fileError = null;
		const input = event.currentTarget as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		for (const file of files) {
			if (photoItems.length >= MAX_PHOTOS) {
				fileError = `You can add up to ${MAX_PHOTOS} photos.`;
				break;
			}
			if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
				fileError = 'Photos must be JPEG, PNG or WebP images.';
				continue;
			}
			if (file.size > MAX_PHOTO_BYTES) {
				fileError = 'Each photo must be 2 MB or smaller.';
				continue;
			}
			photoItems = [...photoItems, { file, url: URL.createObjectURL(file) }];
		}
		input.value = '';
	}

	function removePhoto(index: number) {
		const item = photoItems[index];
		if (item) URL.revokeObjectURL(item.url);
		photoItems = photoItems.filter((_, i) => i !== index);
	}

	function pickLicense(event: Event) {
		fileError = null;
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0] ?? null;
		if (!file) {
			licenseFile = null;
			return;
		}
		const allowed = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
		if (!allowed.includes(file.type)) {
			fileError = 'License must be a PDF, JPEG, PNG or WebP file.';
			input.value = '';
			return;
		}
		if (file.size > MAX_LICENSE_BYTES) {
			fileError = 'License document must be 5 MB or smaller.';
			input.value = '';
			return;
		}
		licenseFile = file;
	}

	function splitList(value: string): string[] {
		return value
			.split(',')
			.map((item) => item.trim())
			.filter(Boolean);
	}

	function onPhoneInput(event: Event) {
		phone = (event.currentTarget as HTMLInputElement).value;
		if (codeSent && phone.trim() !== sentInput) {
			codeSent = false;
			phoneCode = '';
			codeMessage = null;
			devCode = null;
		}
	}

	async function sendCode() {
		error = null;
		codeMessage = null;
		devCode = null;
		if (phone.trim().length < 8) {
			error = 'Enter a valid phone number.';
			return;
		}
		sendingCode = true;
		try {
			const result = await sendGuidePhoneCode(phone.trim());
			sentInput = phone.trim();
			codeSent = true;
			codeMessage = `Code sent to ${result.phone}.`;
			devCode = result.devCode ?? null;
		} catch (e) {
			error = (e as Error).message;
		} finally {
			sendingCode = false;
		}
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		error = null;
		fileError = null;

		const languages = splitList(languagesText);
		const specialties = splitList(specialtiesText);
		const amount = Number(dayRateAmount);
		const socialLinks: GuideSocial[] = socialPlatforms
			.map(({ platform }) => ({ platform, url: socialValues[platform].trim() }))
			.filter((link) => link.url.length > 0);

		if (name.trim().length < 2) return (error = 'Enter your name.');
		if (phone.trim().length < 8) return (error = 'Enter your phone number.');
		if (!codeSent) return (error = 'Send a verification code to your phone first.');
		if (!/^[0-9]{6}$/.test(phoneCode.trim())) return (error = 'Enter the 6-digit verification code.');
		if (bio.trim().length < 20) return (error = 'Write a bio of at least 20 characters.');
		if (region.trim().length < 2) return (error = 'Enter your town or region.');
		if (languages.length === 0) return (error = 'Add at least one language.');
		if (specialties.length === 0) return (error = 'Add at least one specialty.');
		if (!Number.isFinite(amount) || amount <= 0) return (error = 'Enter a valid day rate.');
		if (licenseNumber.trim().length < 3) return (error = 'Enter your license number.');
		if (photoItems.length === 0) return (error = 'Add at least one photo.');
		if (!licenseFile) return (error = 'Upload your license document.');
		if (!consentPublish) {
			return (error = 'You must consent to publish your phone number, photos and social links.');
		}

		submitting = true;
		try {
			await applyAsGuide(
				{
					name: name.trim(),
					phone: phone.trim(),
					phoneCode: phoneCode.trim(),
					bio: bio.trim(),
					country,
					region: region.trim(),
					languages,
					specialties,
					dayRateAmount: Math.round(amount),
					dayRateCurrency: currency,
					licenseNumber: licenseNumber.trim(),
					socialLinks,
					consentPublish: true
				},
				photoItems.map((item) => item.file),
				licenseFile
			);
			submitted = true;
		} catch (e) {
			error = (e as Error).message;
		} finally {
			submitting = false;
		}
	}
</script>

<svelte:head>
	<title>Become a guide — SipiRider</title>
</svelte:head>

<div class="app-frame flex flex-col bg-white">
	<TopBar title="Become a guide" onBack={() => history.back()} />

	{#if !authed}
		<div class="flex flex-1 items-center justify-center p-6">
			<div class="w-full max-w-sm">
				<PhoneLoginForm
					role="tourist"
					title="Verify your phone to apply"
					buttonLabel="Verify & continue"
					onSuccess={checkExisting}
				/>
			</div>
		</div>
	{:else if checking}
		<div class="flex flex-1 items-center justify-center p-6">
			<span class="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-deep-teal"></span>
		</div>
	{:else if existing}
		<div class="flex flex-1 flex-col items-center justify-center px-8 text-center">
			<div class="mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-light-teal text-deep-teal">
				<Icon name="shield" size={26} />
			</div>
			<h1 class="text-h1 text-text-primary">You're already a guide</h1>
			<p class="mt-2 max-w-[280px] text-body-rg text-text-muted">
				Your guide profile exists. Manage your photos, availability and requests from your guide dashboard.
			</p>
			<button type="button" class="btn-primary mt-6" onclick={() => goto('/guides/me')}>Go to my dashboard</button>
		</div>
	{:else if submitted}
		<div class="flex flex-1 flex-col items-center justify-center px-8 text-center">
			<div class="mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-light-teal text-deep-teal">
				<Icon name="check" size={26} class="text-primary-teal" />
			</div>
			<h1 class="text-h1 text-text-primary">Application submitted</h1>
			<p class="mt-2 max-w-[300px] text-body-rg text-text-muted">
				An admin will review your profile and license. Once approved, your profile becomes visible to tourists.
			</p>
			<button type="button" class="btn-primary mt-6" onclick={() => goto('/guides/me')}>Go to my dashboard</button>
		</div>
	{:else}
		<form class="flex flex-1 flex-col gap-5 overflow-y-auto px-5 pb-10" onsubmit={submit}>
			<div class="flex items-center gap-3 rounded-2xl bg-light-teal p-4">
				<span class="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-deep-teal">
					<Icon name="compass" size={21} />
				</span>
				<div>
					<p class="text-body-rg font-semibold text-text-primary">Share what you know</p>
					<p class="mt-0.5 text-caption text-text-muted">Approved guides appear in the tourist app.</p>
				</div>
			</div>

			<div class="flex flex-col gap-4">
				<div>
					<label class="field-label" for="guide-name">Full name</label>
					<input id="guide-name" class="field-input" type="text" placeholder="e.g. Sarah Nakato" bind:value={name} required />
				</div>

				<div>
					<label class="field-label" for="guide-phone">Phone number</label>
					<div class="flex gap-2">
						<input
							id="guide-phone"
							class="field-input min-w-0 flex-1"
							type="tel"
							inputmode="tel"
							autocomplete="tel"
							placeholder="+256 7xx xxx xxx"
							value={phone}
							oninput={onPhoneInput}
							required
						/>
						<button
							type="button"
							class="shrink-0 rounded-xl border border-border bg-white px-3.5 py-2 text-caption font-semibold text-deep-teal disabled:opacity-50"
							disabled={sendingCode || phone.trim().length < 8}
							onclick={sendCode}
						>
							{sendingCode ? 'Sending…' : codeSent ? 'Resend code' : 'Send code'}
						</button>
					</div>
					<p class="mt-1.5 text-[11px] text-text-muted">
						Verify your number with a 6-digit code. It will be shown only to signed-in tourists.
					</p>
				</div>

				{#if codeSent}
					<div>
						<label class="field-label" for="guide-phone-code">Verification code</label>
						<input
							id="guide-phone-code"
							class="field-input"
							type="text"
							inputmode="numeric"
							autocomplete="one-time-code"
							maxlength="6"
							placeholder="6-digit code"
							bind:value={phoneCode}
							required
						/>
						{#if codeMessage}
							<p class="mt-1.5 text-[11px] font-medium text-deep-teal">{codeMessage}</p>
						{/if}
						{#if devCode}
							<p class="mt-1 text-[11px] text-amber-700">Test mode code: {devCode}</p>
						{/if}
					</div>
				{/if}

				<div>
					<label class="field-label" for="guide-bio">Bio</label>
					<textarea
						id="guide-bio"
						class="field-input min-h-28 py-3 text-body-rg"
						placeholder="Tell tourists about your experience, the places you know and what a day with you is like."
						bind:value={bio}
						required
					></textarea>
				</div>

				<div class="grid grid-cols-2 gap-3">
					<div>
						<label class="field-label" for="guide-country">Country</label>
						<select id="guide-country" class="field-input py-2.5 text-body-rg" bind:value={country}>
							<option value="UG">Uganda</option>
							<option value="KE">Kenya</option>
						</select>
					</div>
					<div>
						<label class="field-label" for="guide-region">Town or region</label>
						<input id="guide-region" class="field-input py-2.5 text-body-rg" type="text" placeholder="e.g. Kapchorwa" bind:value={region} required />
					</div>
				</div>

				<div>
					<label class="field-label" for="guide-languages">Languages (comma separated)</label>
					<input id="guide-languages" class="field-input" type="text" placeholder="English, Swahili, Luganda" bind:value={languagesText} required />
				</div>

				<div>
					<label class="field-label" for="guide-specialties">Specialties (comma separated)</label>
					<input id="guide-specialties" class="field-input" type="text" placeholder="Sipi Falls hikes, Village walks" bind:value={specialtiesText} required />
				</div>

				<div class="grid grid-cols-2 gap-3">
					<div>
						<label class="field-label" for="guide-rate">Day rate ({currency})</label>
						<input
							id="guide-rate"
							class="field-input py-2.5 text-body-rg"
							type="number"
							min="1"
							step="1"
							placeholder="120000"
							bind:value={dayRateAmount}
							required
						/>
					</div>
					<div>
						<label class="field-label" for="guide-license">License number</label>
						<input id="guide-license" class="field-input py-2.5 text-body-rg" type="text" placeholder="e.g. UTA-2024-118" bind:value={licenseNumber} required />
					</div>
				</div>
			</div>

			<section>
				<h2 class="text-body-lg font-semibold text-text-primary">Photos</h2>
				<p class="mt-0.5 text-caption text-text-muted">Up to 6 photos. JPEG, PNG or WebP, max 2 MB each.</p>
				{#if photoItems.length > 0}
					<div class="mt-3 grid grid-cols-3 gap-2">
						{#each photoItems as item, index (item.url)}
							<div class="relative aspect-square overflow-hidden rounded-xl bg-slate-100">
								<img src={item.url} alt={`Selected photo ${index + 1}`} class="h-full w-full object-cover" />
								<button
									type="button"
									class="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-xs text-white"
									aria-label={`Remove photo ${index + 1}`}
									onclick={() => removePhoto(index)}
								>
									✕
								</button>
							</div>
						{/each}
					</div>
				{/if}
				<label class="mt-3 flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-bg px-4 py-3 text-caption font-semibold text-deep-teal">
					<Icon name="camera" size={17} />
					{photoItems.length >= MAX_PHOTOS ? 'Photo limit reached' : 'Add photos'}
					<input
						class="sr-only"
						type="file"
						accept="image/jpeg,image/png,image/webp"
						multiple
						disabled={photoItems.length >= MAX_PHOTOS}
						onchange={addPhotos}
					/>
				</label>
			</section>

			<section>
				<h2 class="text-body-lg font-semibold text-text-primary">License document</h2>
				<p class="mt-0.5 text-caption text-text-muted">
					PDF or photo, max 5 MB. Only admins and you can view this document.
				</p>
				<label class="mt-3 flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-bg px-4 py-3 text-caption font-semibold text-deep-teal">
					<Icon name="id" size={17} />
					{licenseFile ? licenseFile.name : 'Upload license document'}
					<input
						class="sr-only"
						type="file"
						accept="application/pdf,image/jpeg,image/png,image/webp"
						onchange={pickLicense}
					/>
				</label>
			</section>

			<section>
				<h2 class="text-body-lg font-semibold text-text-primary">Social links</h2>
				<p class="mt-0.5 text-caption text-text-muted">Optional. Only links you add are shown to tourists.</p>
				<div class="mt-3 flex flex-col gap-3">
					{#each socialPlatforms as item}
						<div>
							<label class="field-label flex items-center gap-1.5" for={`social-${item.platform}`}>
								<Icon name={item.platform} size={13} />
								{item.label}
							</label>
							<input
								id={`social-${item.platform}`}
								class="field-input py-2.5 text-body-rg"
								type="url"
								placeholder={item.placeholder}
								bind:value={socialValues[item.platform]}
							/>
						</div>
					{/each}
				</div>
			</section>

			<label class="flex cursor-pointer items-start gap-3 rounded-2xl border border-border bg-bg p-4">
				<input class="mt-0.5 h-4 w-4 shrink-0" type="checkbox" bind:checked={consentPublish} />
				<span class="text-caption leading-relaxed text-text-muted">
						I consent to SipiRider publishing my phone number, photos and social links on my public guide profile,
						and I confirm the information and license document I've provided are accurate.
				</span>
			</label>

			{#if fileError}
				<p class="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-caption font-medium text-amber-800">{fileError}</p>
			{/if}
			{#if error}
				<p class="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-caption font-medium text-red-700">{error}</p>
			{/if}

			<button type="submit" class="btn-primary" disabled={submitting}>
				{submitting ? 'Submitting application…' : 'Submit application'}
			</button>
			<p class="text-center text-[11px] text-text-muted">
				Your profile stays hidden until an admin approves it.
			</p>
		</form>
	{/if}
</div>
