export const en = {
  meta: {
    appTitle: "Photo Backup Portal",
    adminTitle: "Photo Backup Portal — Admin",
    landingDescription:
      "gpot delivers event, wedding and sports photo libraries as Google Photos shared albums for a one-time metered fee. No monthly storage subscription, and no client storage quota used.",
    notFound: "Not found.",
  },
  common: {
    cancel: "Cancel",
    close: "Close",
    save: "Save",
    create: "Create",
    edit: "Edit",
    retry: "Retry",
    loading: "Loading…",
    signIn: "Sign in",
    signOut: "Sign out",
    signingOut: "Signing out…",
    signOutFailed: "Sign out failed — please retry",
    somethingWentWrong: "Something went wrong",
    unknown: "unknown",
    all: "All",
    languageLabel: "Language",
    switchToEnglish: "Switch to English",
    switchToIndonesian: "Switch to Bahasa Indonesia",
    openInGooglePhotos: "Open in Google Photos",
    photosCount: (count: number) => `${count} ${count === 1 ? "photo" : "photos"}`,
    videosCount: (count: number) => `${count} ${count === 1 ? "video" : "videos"}`,
    entriesCount: (count: number) => `${count} ${count === 1 ? "entry" : "entries"}`,
    minuteShort: "min",
  },
  landing: {
    nav: {
      how: "How it works",
      pricing: "Pricing",
      privacy: "Privacy",
      faq: "FAQ",
    },
    hero: {
      headlinePrefix: "The best way to share your",
      rotatingTerms: ["event galleries", "wedding moments", "game-day shots"] as readonly string[],
      moreFiles: "+ 10 more files…",
      handoff: "One-time handoff",
      sampleAlbumTitle: "Marathon 2025",
      sampleAlbumMeta: "Shared album · 1,240 items",
      backedUpSuccess: "Backed up successfully",
      pillars: [
        "Don't use your Quota",
        "Gallery, not folders",
        "Android, iOS or the Web",
      ] as readonly [string, string, string],
      cta: "Explore a sample album",
    },
    sampleDialog: {
      title: "Open the sample album?",
      line1: "This opens a sample album in Google Photos.",
      line2:
        "If you join it with your Google account, your account name and profile photo will be visible to everyone in that album.",
      line3: "To browse without joining, open it signed out or in a private window.",
      confirm: "Open album",
    },
    how: {
      eyebrow: "Minimal setup",
      title: "Three steps only to benefit",
      steps: [
        {
          n: "1",
          title: "Share a Drive folder",
          body: "Grant view access to your shoot on Google Drive. Once backed up, you can safely delete it to reclaim 100% of your storage.",
        },
        {
          n: "2",
          title: "Get an upfront quote",
          body: "The system inspects every photo and video, metering accurately by resolution and minutes.",
        },
        {
          n: "3",
          title: "Pay once, share forever",
          body: "Once settled, you get your album link. A permanent gallery that never counts against your storage and keep forever.",
        },
      ],
    },
    pricing: {
      eyebrow: "Metered economics",
      title: "Storage problem is solved",
      subtitle:
        "No subscription, no seat, no monthly minimum. You pay for the files you actually deliver.",
      photosHeading: "Photos",
      photoNotes: {
        bucket1: "Social & web",
        bucket2: "Phone camera",
        bucket3: "Mirrorless / DSLR",
        bucket4: "Medium format",
      },
      videoHeading: "Video, per billable minute",
      videoNote: "per minute",
      videoCapNote: (capFormatted: string) =>
        `A per-video cap of ${capFormatted}/GB keeps long low-bitrate clips (WhatsApp forwards, screen recordings) from billing more than the bytes they occupy. Individual video files can be up to 10 GB each.`,
      vsHeading: "Versus monthly gallery platforms",
      vsBadge: "Pay once vs. recurring rent",
      vsIntro:
        "Traditional platforms like fotoShare Cloud, Pixieset, or Pic-Time charge a continuous monthly subscription to keep past client galleries online. For wedding and sports shoots containing thousands of high-res photos and 4K video clips, ongoing subscriptions and storage tier penalties add up fast — stop paying rent, and past links expire or get deleted.",
      labels: {
        model: "Model",
        offSeasonBill: "Off-season bill",
        albumRetention: "Album retention",
        video4k: "4K Video",
        clientQuota: "Client quota",
        typicalShoot: "Typical shoot",
        typicalShootSub: "Wedding / Sports (1k–3k)",
        visitSite: (name: string) => `Visit ${name}`,
      },
      platforms: [
        {
          name: "fotoShare Cloud",
          url: "https://fotoshare.co/",
          category: "dslrBooth & LumaBooth cloud",
          badge: "Photo booth SaaS",
          isHero: false,
          pricingPrimary: "Rp 325.000 – Rp 650.000",
          pricingSecondary: "per month",
          billingModel: "Monthly SaaS subscription",
          offSeasonCost: "Min. Rp 325.000 / month",
          retention: "3 months (free tier)",
          retentionNote: "Deleted unless subscribed",
          videoSupport: "Business tier (Rp 650.000/mo)",
          clientStorageQuota: "Separate web microsite",
          typicalShoot: "Requires active sub",
          typicalShootNote: "Billed monthly regardless of shoots",
          summary:
            "Standard for photo booths. Pausing your subscription removes past event galleries or limits guest access.",
        },
        {
          name: "Pixieset / Pic-Time",
          url: "https://pixieset.com/",
          category: "Wedding & portrait galleries",
          badge: "Studio SaaS",
          isHero: false,
          pricingPrimary: "Rp 260.000 – Rp 650.000+",
          pricingSecondary: "per month",
          billingModel: "Monthly SaaS subscription",
          offSeasonCost: "Min. Rp 260.000 / month",
          retention: "Locked if subscription ends",
          retentionNote: "Capped by storage tiers",
          videoSupport: "Paid add-on (~Rp 80.000/hr/mo)",
          clientStorageQuota: "Hosted client portal",
          typicalShoot: "Requires active sub",
          typicalShootNote: "Tier upgrades for 4K video archive",
          summary:
            "Client gallery standards, but costs increase as your past photo archive accumulates over the years.",
        },
        {
          name: "Google Drive / Dropbox",
          url: undefined,
          category: "Generic cloud folders",
          badge: "Storage rent",
          isHero: false,
          pricingPrimary: "Rp 160.000 – Rp 325.000",
          pricingSecondary: "per month (storage rent)",
          billingModel: "Monthly storage rent",
          offSeasonCost: "Rp 160.000 – Rp 325.000 / month",
          retention: "While storage is rented",
          retentionNote: "Raw download links expire",
          videoSupport: "Download required to play",
          clientStorageQuota: "Eats client quota or raw ZIP",
          typicalShoot: "Consumes 30–100 GB quota",
          typicalShootNote: "Client must clear personal space",
          summary:
            "Folder of raw files without gallery browsing. Consumes recipient Google/Dropbox storage.",
        },
        {
          name: "gpot",
          url: undefined,
          category: "Google Photos shared delivery",
          badge: "Pay per shoot",
          isHero: true,
          pricingPrimary: "From ~Rp 25.000",
          pricingSecondary: "one-time per shoot",
          billingModel: "Metered pay-as-you-go",
          offSeasonCost: "Rp 0 / month",
          retention: "Permanent forever",
          retentionNote: "Never deleted, zero upkeep",
          videoSupport: "4K native streaming included",
          clientStorageQuota: "0 bytes (free for client)",
          typicalShoot: "~Rp 50.000 – Rp 150.000",
          typicalShootNote: "1k–3k wedding/sports + 4K video",
          summary:
            "Albums live in Google Photos so guests can easily find themselves. You only pay when you deliver.",
        },
      ],
    },
    clientSide: {
      eyebrow: "Your client's side",
      title: "A gallery they already know how to use",
      subtitle:
        "No gallery app to install. It opens in the Google Photos app already on their phone.",
      phoneTitle: "Sarah & David — Bali",
      phoneMeta: "Shared album · 1,240 items",
      storageLabel: "Counted against their storage",
      storageValue: "0 bytes",
      features: [
        {
          title: "Guests find themselves",
          body: "Guests can just find themselves and see every frame they are in — no scrolling through 3,000 files.",
        },
        {
          title: "Browse on demand",
          body: "Clients can browse photos and stream videos on demand without downloading folders or files first. Full-resolution originals stay downloadable anytime.",
        },
        {
          title: "Nothing to install",
          body: "Opens in Google Photos if already installed, or directly in the browser with nothing to install. iPhone, Android, tablet, browser. One link, and it keeps working after your invoice is paid.",
        },
      ],
    },
    privacy: {
      eyebrow: "Straight answers",
      title: "A person runs your backup. Here is what that means.",
      intro:
        "Automated ingestion is on the roadmap, not in production. Today every job is carried out by the operator, so you should know exactly what that person does and does not do with your clients' photos.",
      boxHeading: "The commitment, in full",
      commitments: [
        {
          title: "Seen only to be backed up",
          body: "Files are opened to confirm they transferred intact and to place them in the album. That is the entire purpose of the access. Nothing is edited, published, resold, analysed, or shown to anyone else.",
        },
        {
          title: "Staging deleted after delivery",
          body: "Once the album link is confirmed working, the temporary working copy used during the transfer is removed. If you add the separate backup option, only the compressed archive in separate storage is kept.",
        },
        {
          title: "Shoots treated as confidential",
          body: "Wedding, portrait and event coverage is private by default. Nothing from a job appears in a portfolio, a sample album or a social post without your written permission — and a sample is only ever built from a shoot that asked for one.",
        },
      ],
    },
    oneMoreThing: {
      eyebrow: "Added value",
      title: "Add a separate compressed backup — at half the price.",
      body: "On top of your shared photos gallery, you can add a separate compressed archive of every supported photo and video in independent storage for half the price — backed by a lifetime safety guarantee.",
      highlights: [
        "Add separate backup at half the price",
        "Compressed archive in separate storage",
        "Lifetime safety guarantee*",
      ] as readonly [string, string, string],
      footnote:
        "*In the event of force majeure (primarily from the infrastructure provider we rely on), we will provide a full explanation of what happened. If a loss occurs due to our fault outside force majeure, we will refund your payment.",
    },
    faq: {
      eyebrow: "Before you ask",
      title: "Questions studios actually send",
      items: [
        {
          q: "Does this use up my client's Google storage?",
          a: "No. Shared albums do not count against the recipient's personal 15 GB Google quota. Your client can join, browse, cast and download without freeing up space first.",
        },
        {
          q: "Which files can you take?",
          a: "Photos (.jpg, .jpeg, .png, .heic, .heif, .webp, .gif, .avif, .tiff) and camera RAWs (.dng, .arw, .cr2, .cr3, .nef, .raf, .orf, .pef) up to 200 MB or 200 MP, plus videos (.mp4, .mov) up to 4K and 10 GB per video file. System and non-media files in your Drive folder (such as .DS_Store, Thumbs.db, documents, shortcuts, or ZIP archives) are automatically ignored and never billed. Shared albums hold up to 20,000 items. Photos are priced by megapixels and videos by billable minute, so a 4K clip is charged at the 4K rate rather than by file size.",
        },
        {
          q: "How long does a shoot take?",
          a: "It depends on the size of the folder, so you get a delivery date with the quote rather than a promise made on this page. You are messaged the moment the album link is ready, and the link never expires.",
        },
        {
          q: "Who looks at my clients' photos?",
          a: "Only the operator, and only to check the transfer. Backups are run by hand today, so a person does open the folder — to verify every file arrived intact and to organise the album. Nothing is edited, published, analysed or shared, and the staging copy is deleted once delivery is confirmed.",
        },
        {
          q: "How do I pay?",
          a: "QRIS or bank transfer, after you accept the quote. The quote is fixed for that folder: adding files later means a new quote for the addition, never a revised bill for work already delivered.",
        },
        {
          q: "How does gpot compare to platforms like fotoShare Cloud or Pixieset?",
          a: "Traditional gallery platforms charge Rp 260.000 to Rp 650.000 every month (Rp 3.100.000 – Rp 7.800.000/year) as an ongoing subscription; if you stop paying, past client albums are deleted or locked. With gpot, there are zero monthly fees. You pay a one-time fee per shoot (often under Rp 50.000), and the Google Photos album stays live forever without taking any storage from your client.",
        },
      ],
    },
    closing: {
      title: "Deliver the next shoot without a subscription",
      subtitle:
        "Sign in to send a folder, or look at a finished album first and decide from there.",
      cta: "Explore a sample album",
    },
    footer: {
      badge: "One-time pricing, no subscription",
      rateCard: "Rate card",
      privacy: "Privacy & confidentiality",
      faq: "FAQ",
      copyright: (year: number) => `© ${year} gpot. All rights reserved.`,
      trademark:
        "Google Drive, Google Photos and Android are trademarks of Google LLC. gpot is an independent media delivery service and is not affiliated with Google.",
    },
  },
  login: {
    title: "Photo Backup Portal",
    subtitle: "Sign in to see your albums, quotes and delivery status.",
    continueWithGoogle: "Continue with Google",
    footnote:
      "New here? An account is created automatically the first time you sign in with Google.",
    cancelledError: "Google sign-in was cancelled. Try again whenever you're ready.",
    failedError: "Unable to sign in with Google. Please try again.",
  },
  portal: {
    pageTitle: "Your Shared Album",
    loadingAlbums: "Loading your albums…",
    loadAlbumsError: "Could not load your albums",
    loadingAlbum: "Loading album…",
    loadAlbumError: "Could not load this album",
    statuses: {
      preparing_quote: "Preparing quote",
      backing_up: "Backing up",
      awaiting_payment: "Awaiting payment",
      completed: "Backed up",
      cancelled: "Cancelled",
    },
    listStage: {
      scanning: "Scanning folder…",
      holding: "Checking file metadata…",
      awaiting_review: "Under review",
      issue_pending: "Finalizing quote…",
      attention_needed: "Folder check paused",
    },
    empty: {
      message: "No albums yet. Back up your first folder to get started.",
      seeExample: "See an example",
      dialogTitle: "Open example album?",
      dialogLine1: "This opens an example album in Google Photos.",
      dialogLine2:
        "If you join it with your Google account, your account name and profile photo will be visible to all people in the joined album.",
      dialogLine3:
        "If you dont want, open it without logged in Google account or in Incognito.",
      confirmExample: "Open example",
    },
    submit: {
      fabLabel: "Back up a folder",
      heading: "Back up a folder",
      description:
        "Share a Google Drive folder link and we will upload its photos and videos — it does not use your own Google storage quota.",
      fileNotice:
        "Supported files: photos (.jpg, .jpeg, .png, .heic, .webp, .gif, .tiff, .dng, .arw, .cr2, .cr3, .nef, .raf, .orf, .pef) and videos (.mp4, .mov). System and non-media files (such as .DS_Store, documents, or archives) are automatically ignored.",
      driveLinkLabel: "Google Drive folder link",
      albumTitleLabel: "Album title",
      descriptionLabel: "Description",
      adding: "Adding…",
      add: "Add",
      submitError: "Could not submit your folder link",
    },
    detail: {
      priceBreakdown: "Price breakdown",
      notQuotedNothingToBill:
        "Folder scan complete — no billable photos or videos were found yet.",
      notQuotedAttentionNeeded:
        "We could not finish checking this folder. Please make sure the Google Drive folder is shared with view access, or contact support.",
      bytesPerBracket: (brackets: string) => `Bytes per bracket: ${brackets}`,
      perItemNotRecorded: "Per-item charges were not recorded for this quote.",
      legacyPhotosLine: (p0: number, p1: number, p2: number) =>
        `Photos: ${p0} ≤12MP · ${p1} 12–50MP · ${p2} >50MP`,
      legacyVideosLine: (
        v0: number,
        m0: number,
        v1: number,
        m1: number,
        v2: number,
        m2: number,
      ) =>
        `Videos: ${v0} ≤720p (${m0} min) · ${v1} 721–2159px (${m1} min) · ${v2} ≥2160px (${m2} min)`,
      actionOpen: "Open in Google Photos",
      actionPay: "Pay",
      actionPaying: "Opening payment…",
      actionConfirmingPayment: "Confirming payment…",
      actionUpdatingQuote: "Updating quote…",
      actionCancelled: "Cancelled",
      actionPreparingQuote: "Checking & preparing quote…",
      actionScanning: "Scanning folder…",
      actionWaitingMetadata: "Checking file metadata…",
      actionAwaitingReview: "Under review…",
      actionFinalizingQuote: "Finalizing quote…",
      actionNothingToBill: "No billable media",
      actionAttentionNeeded: "Folder access needed",
      actionBackingUp: "Backing up…",
      paymentStartError: "Could not start payment — please try again",
      paymentCancelledNote: "Payment was cancelled. You can try again whenever you're ready.",
      separateBackup: {
        ghostAddHalf: "Add separate backup",
        ghostAddCustom: "Add separate backup",
        safetyNote:
          "Your album link and hosting stay active for a guaranteed minimum of 6 months. Add a separate backup for extra safety.",
        ghostConfirming: "Confirming separate backup payment…",
        ghostPaid: "Separate backup added · Waiting to be processed",
        actionActive: "Request separate backup",
        actionDownloadRequested: "Download requested",
        actionDownloadReady: "Backup ready to download",
        downloadExpiredNotice:
          "Your separate backup download link has expired. Open your separate backup to check availability.",
        cancelledNote:
          "Separate backup payment was cancelled. You can try again whenever you're ready.",
        modalTitle: "Add separate backup",
        modalTitleAdded: "Separate backup",
        modalTitleCompleted: "Request separate backup",
        badgePaid: "Paid · Archiving",
        subtitle:
          "Keep an extra backup copy of every photo and video in independent storage, separate from your shared album.",
        loadingBreakdown: "Calculating separate backup breakdown…",
        loadError: "Could not load separate backup details",
        priceBreakdownLabel: "Separate backup breakdown",
        fixedFeeRow: "Fixed job fee",
        bytesRow: "Storage bytes",
        totalLabel: "Separate backup total",
        guaranteeTitle: "Lifetime backup safety guarantee*",
        guaranteeBody:
          "Your separate backup is safely preserved for a lifetime in independent storage.",
        guaranteeDisclaimer:
          "*In the event of force majeure — mostly originating from the third-party infrastructure provider I rely on — I will provide a clear explanation of why the force majeure happened. If a loss occurs outside force majeure and it is my fault, I will refund your payment in full.",
        payButton: (amount: string) => `Pay ${amount}`,
        payingButton: "Opening payment…",
        payStartError: "Could not start separate backup payment — please try again",
        paidOn: (formatted: string) => `Paid ${formatted}`,
        downloadSectionHeading: "Download from separate backup",
        downloadArchivingWait:
          "Your archive is being prepared in separate storage. Download requests will unlock once archiving completes.",
        downloadReadyTitle: "Archive ready to download",
        downloadReadyButton: "Download archive",
        downloadExpiresAt: (formatted: string) => `Link expires ${formatted}`,
        downloadOperatorNoteLabel: "Note from operator:",
        downloadPendingTitle: "Download requested",
        downloadPendingBody:
          "We received your request and are preparing your temporary archive download link. Check back here shortly.",
        downloadRequestedOn: (formatted: string) => `Requested ${formatted}`,
        downloadLimitSummary: (max: number, days: number) =>
          `Limited to ${max} ${max === 1 ? "request" : "requests"} per ${days} days`,
        downloadExtraCreditNotice: (count: number) =>
          `${count} extra download ${count === 1 ? "credit" : "credits"} available from support.`,
        downloadRequestButton: "Request download",
        downloadRequestingButton: "Requesting…",
        downloadRequestError: "Could not request separate backup download — please try again",
        downloadRateLimitedTitle: "Download limit reached",
        downloadRateLimitedBody: (max: number, days: number, nextDate: string | null) =>
          nextDate
            ? `You've used your allowance of ${max} ${max === 1 ? "download" : "downloads"} per ${days} days. Next request available after ${nextDate}.`
            : `You've used your allowance of ${max} ${max === 1 ? "download" : "downloads"} per ${days} days.`,
        downloadHistoryHeading: "Recent download requests",
        downloadStatuses: {
          requested: "Pending",
          ready: "Ready",
          expired: "Expired",
          cancelled: "Cancelled",
        },
      },
    },
  },
  admin: {
    headerTitle: "Photo Backup Portal — Admin",
    tabs: {
      links: "Links",
      users: "Users",
      ratecard: "Rate card",
      audit: "Audit log",
    },
    statuses: {
      backing_up: "Backing up",
      backed_up: "Backed up",
      cancelled: "Cancelled",
    },
    quotationStates: {
      holding: "checking metadata",
      awaiting_review: "needs review",
      issued: "priced",
      awaiting_updated_quote: "re-price due",
      awaiting_quote: "quote pending",
      settled: "settled",
      cancelled: "billing stopped",
      nothing_to_bill: "nothing to bill",
    },
    users: {
      heading: "Customers",
      addCustomer: "Add customer",
      colEmail: "Email",
      colName: "Name",
      colCreated: "Created",
      editName: "Edit name",
      empty: "No customers yet.",
      createTitle: "Add customer",
      emailImmutableNote: "Emails cannot be changed later.",
      editTitle: (email: string) => `Edit ${email}`,
    },
    links: {
      heading: "Links",
      addLink: "Add link",
      filterStatus: "Status",
      filterCustomer: "Customer",
      colSource: "Source",
      colStatus: "Status",
      colCustomer: "Customer",
      colDeliverables: "Deliverables",
      unsettledBadge: "unsettled",
      gateBadge: "gate",
      separateBackupPaidBadge: "separate backup paid",
      separateBackupCompletedBadge: "separate backup done",
      separateBackupDownloadRequestedBadge: "download requested",
      separateBackupDownloadReadyBadge: "download ready",
      pendingDownloadsHeading: (count: number) =>
        `${count} pending separate backup ${count === 1 ? "download request" : "download requests"}`,
      pendingDownloadsManage: "Fulfill",
      pendingDownloadsBonusTag: "extra credit",
      holdingDetail: (count: number, holdBound: string | null) =>
        `Resolving file metadata (${count})` +
        (holdBound ? ` · escalates to review ${holdBound}` : ""),
      awaitingReviewDetail: (count: number) =>
        `Review required for ${count} ${count === 1 ? "entry" : "entries"} before quoting`,
      addGpShareLink: "+ Add GP share link",
      separateBackupArchiveAction: "Archive separate backup",
      separateBackupFulfillAction: "Fulfill download",
      separateBackupManageLinkAction: "Manage download link",
      separateBackupManageAction: "Separate backup",
      billing: "Billing",
      empty: "No links match the current filters.",
      loadMore: "Load more links",
      failedLoadCustomers: (err: string) => `Failed to load customers: ${err}`,
      cancelFailed: "Cancellation failed — please retry",
      cancelling: "Cancelling…",
      addDialogTitle: "Add link",
      selectCustomer: "Select customer…",
      driveUrlLabel: "Drive URL (https://)",
      titleLabel: "Title",
      descriptionOptionalLabel: "Description (optional)",
      ownershipImmutableCreate:
        "The owning customer is set now and cannot be changed later — cancel and recreate if it is wrong.",
      editDialogTitle: (title: string) => `Edit “${title}”`,
      urlLabel: "URL (https://)",
      ownedByImmutable: (name: string | null, email: string | null) =>
        `Owned by ${name} (${email}) — ownership cannot be changed.`,
      addShareTitle: (title: string) => `Add GP share link — ${title}`,
      backsUpSource: "Backs up source",
      googlePhotosUrlLabel: "Google Photos URL (https://)",
    },
    audit: {
      heading: "Audit log",
      colWhen: "When",
      colActor: "Actor",
      colAction: "Action",
      colEntity: "Entity",
      colDetail: "Detail",
      empty: "No audit entries yet.",
      loadOlder: "Load older entries",
    },
    billing: {
      issuedAt: (formatted: string) => `Issued ${formatted}`,
      quoteBadges: {
        issued: "Issued (unpaid)",
        paid: "Paid",
        void: "Void",
        stale: "Stale",
      },
      currentRateCard: "Current",
      pinnedRateCard: "Pinned",
      rateCardVersion: (version: number) => `rate card v${version}`,
      forwardLookingBasis: " — forward-looking price basis",
      photosLine4: (prices: string) =>
        `Photos (≤4MP / 4–14MP / 14–36MP / >36MP): ${prices} each`,
      photosLine3: (prices: string) =>
        `Photos (≤12MP / 12–50MP / >50MP): ${prices} each`,
      bytesLine: (freeGb: number, b1: number, b2: number, b3: number, rates: string) =>
        `Bytes: first ${freeGb} GB free · bounds ${b1}/${b2}/${b3} GB · rates: ${rates} per GB`,
      fixedFeeLine: (fee: string) => `Fixed fee: ${fee}`,
      videoLine: (rate: string, multipliers: string) => `Video: ${rate}/minute · ${multipliers}`,
      videoCeilingDisabled: "Video byte ceiling: disabled",
      videoCeilingValue: (ceiling: string) => `Video byte ceiling: ${ceiling}/GB per video`,
      frozenPhotos4: (p0: number, p1: number, p2: number, p3: number) =>
        `Photos: ${p0} ≤4MP · ${p1} 4–14MP · ${p2} 14–36MP · ${p3} >36MP`,
      frozenPhotos3: (p0: number, p1: number, p2: number) =>
        `Photos: ${p0} ≤12MP · ${p1} 12–50MP · ${p2} >50MP`,
      frozenVideos: (
        v0: number,
        m0: number,
        v1: number,
        m1: number,
        v2: number,
        m2: number,
      ) =>
        `Videos: ${v0} ≤720p (${m0} min) · ${v1} 721–2159px (${m1} min) · ${v2} ≥2160px (${m2} min)`,
      videoCeilingBound: (count: number) => `${count} video(s) byte-ceiling bound`,
      bytesPerBracket: (brackets: string) => `Bytes per bracket: ${brackets}`,
      legacyBreakdownNote:
        "Legacy item quantities; per-video rounding and ceiling detail was not recorded.",
      roundedVideoCharges: (charges: string) => `Rounded video duration charges: ${charges}`,
      afterCeilingVideoCharges: (charges: string) =>
        `Video charges after per-file ceilings: ${charges}`,
      inspectionComplete: "Inspection complete",
      continue: "Continue",
      inspect: "Inspect",
      inspectionFailed: "Inspection failed",
      inspecting: "Inspecting…",
      inspected: "Inspected",
      backgroundCheckInProgress: "Background check in progress…",
      holdingInlineNote: (count: number) =>
        `Folder walk complete — waiting on Drive metadata for ${count} ${count === 1 ? "entry" : "entries"} before auto-quoting.`,
      meteredStats: (
        metered: number,
        pending: number,
        needsReview: number,
        foldersWalked: number,
        lastPass: string | null,
      ) =>
        `${metered} metered` +
        (pending > 0 ? ` · ${pending} pending` : "") +
        (needsReview > 0 ? ` · ${needsReview} needs review` : "") +
        (foldersWalked > 0 ? ` · ${foldersWalked} folders walked` : "") +
        (lastPass ? ` · last pass ${lastPass}` : ""),
      inspectionPaused: "Inspection paused",
      inspectionPausedDefaultReason:
        "The admin OAuth token was rejected. Rotate the refresh token, then clear the pause flag.",
      clearPause: "Clear pause",
      panelTitle: (title: string) => `Billing — ${title}`,
      settled: "Settled",
      cancelled: "Cancelled",
      statPhotos: "photos",
      statVideos: "videos",
      statBillableBytes: "billable bytes",
      googlePerMonthFree: "free, Google",
      googlePerMonthPaid: "monthly, Google",
      googleMoSuffix: "/mo",
      vsOneTimePrice: (price: string) => ` vs one-time service price ${price}`,
      breakevenMonths: (months: number) =>
        `≈ ${months} months of Google One storage, then free`,
      googleCostLabel:
        "Estimated Google One storage cost (monthly) vs one-time service price — not part of the charged amount",
      excludedFromQuoteWarning: (count: number) =>
        `${count} needs_review/excluded entries are excluded from the quote`,
      pendingMetadataNote: (count: number, hasQuotation: boolean) =>
        `${count} entries are pending metadata.${hasQuotation ? " Automatic polls continue within the polling window." : ""}`,
      unresolvedAtIssueWarning: (count: number) =>
        `This quote was issued with ${count} unresolved metadata entries. Later billable resolutions require an updated quote.`,
      holdingHeading: "Folder scan complete — resolving file metadata",
      holdingDetail: (count: number, holdBound: string | null) =>
        `${count} ${count === 1 ? "entry" : "entries"} still missing dimensions/duration — quote waits until all files resolve` +
        (holdBound ? ` · unresolved videos move to review after ${holdBound}` : ""),
      awaitingReviewHeading: "Admin review required before quoting",
      awaitingReviewDetail: (count: number) =>
        `Resolve or exclude ${count} ${count === 1 ? "entry" : "entries"} below — the complete quote issues automatically once cleared.`,
      awaitingUpdatedQuote:
        "Ledger changed — updated price to follow. No payment is accepted until it arrives.",
      feeLabel: "Fee",
      itemsLabel: "Items",
      bytesLabel: "Bytes",
      quoteSummaryCounts: (photos: number, videos: number, version: number) =>
        `${photos} photos · ${videos} videos · rate card v${version}`,
      recordPayment: "Record payment",
      emptyCancelled: "Cancelled — automatic inspection and quotation are stopped.",
      emptySettled: "Paid and current — nothing due.",
      emptyAwaitingReview:
        "Folder inspected — resolve the items under review below to issue the complete quote.",
      emptyAwaitingQuote:
        "Billable media measured — awaiting an automatic quote. Cron retries completed sources; complete inspection if a pass is still running.",
      emptyNothingToBill: "Nothing to bill — no billable media in this source.",
      emptyNotInspected: "Inspection has not completed — no price is available yet.",
      emptySuperseded: "No active quote — see the history below for superseded quotes.",
      emptyNone: "No active quote yet.",
      quotationUnavailable:
        "Automatic quotation status is unavailable from this worker. Recorded quotes and payments remain available.",
      billingUnsettledWarning: "Billing unsettled — a new quote/payment is required.",
      unappliedPaymentWarning:
        "An online payment completed after its quote changed or was already settled — review and reconcile.",
      onlinePayments: "Online payments (SumoPod)",
      paymentSessionStatuses: {
        pending: "Pending",
        completed: "Completed",
        completed_unapplied: "Unapplied",
        failed: "Failed",
        expired: "Expired",
      },
      paymentFeeNet: (fee: string, net: string) => `Fee ${fee} · Net ${net}`,
      quoteHistory: "Quote history",
      historyFee: "fee",
      historyItems: "items",
      historyBytes: "bytes",
      pinnedRatesDetail: "Pinned rates and recorded item detail",
      toggleReview: (show: boolean, count: number) =>
        `${show ? "Hide" : "Review"} ${count} needs-review ${count === 1 ? "entry" : "entries"}`,
      allResolved: "All resolved.",
      paymentInvalidAmount: "Enter a whole IDR amount",
      paymentTitle: "Record payment",
      paymentAmountLabel: "Amount (IDR) — must equal the quote",
      paymentQuoteTotal: "Quote total:",
      paymentFixedFee: "fixed fee",
      paymentItems: "items",
      paymentBytes: "bytes",
      paymentMethodNote: "(QRIS manual payment, v1)",
      paymentNoteLabel: "Note (optional)",
      paymentNotePlaceholder: "QRIS transfer reference",
      exclude: "Exclude",
      backfill: "Backfill",
      backfillConfirm:
        "Backfilling now starts this entry's billing clock and can invalidate the current payable amount (it will be staled and re-priced automatically). Continue?",
      width: "Width",
      height: "Height",
      ms: "ms",
      rateCard: {
        nonNegativeIntError: (name: string) => `${name} must be a non-negative integer`,
        heading: "Rate card",
        description:
          "Unit prices in whole IDR. Editing creates a new version; previous versions stay read-only and quotes pin the version used.",
        versionToInspect: "Version to inspect",
        legacyCardNote:
          "Note: Inspecting a legacy 3-tier card. Saving creates a clean-room 4-tier card (fixed fees and storage brackets are eliminated).",
        fieldBucket1Name: "Photos ≤4 MP",
        fieldBucket2Name: "Photos 4–14 MP",
        fieldBucket3Name: "Photos 14–36 MP",
        fieldBucket4Name: "Photos >36 MP",
        fieldVideoMinName: "Video per minute",
        fieldCeilingName: "Video byte ceiling",
        labelBucket1: "Photos ≤4 MP (Social / Web) (IDR)",
        labelBucket2: "Photos 4–14 MP (Phone Camera) (IDR)",
        labelBucket3: "Photos 14–36 MP (Pro Camera) (IDR)",
        labelBucket4: "Photos >36 MP (Extreme Specialized) (IDR)",
        labelVideoMin: "Video per minute (IDR)",
        labelCeiling: "Video ceiling (IDR/GB, 0 = uncapped)",
        multipliersNote: (multipliers: string) =>
          `Video resolution multipliers are fixed by spec: ${multipliers}.`,
        saveNewVersion: "Save as new version",
        versionHistory: "Version history (read-only)",
        videoMinShort: "video/min",
        ceilingShort: "ceiling/GB",
        feeShort: "fee",
      },
      separateBackup: {
        dialogTitle: (title: string) => `Separate backup — ${title}`,
        noActiveOrder:
          "No paid separate backup order exists for this source yet. Record payment in Billing first.",
        archivePendingHint:
          "Mark as archived once the compressed archive is stored in separate storage to unlock customer download requests.",
        fulfillTtlInvalid: "Expires in days must be a whole number between 1 and 30",
        sectionHeading: "Separate backup add-on",
        statusNotAdded: "Not added yet",
        statusPaid: "Paid (pending archive)",
        statusCompleted: "Archived",
        pricingHalfDefault: "Default half price (50%)",
        pricingRateCard: (version: number) => `Separate backup rate card v${version}`,
        recordManualPayment: "Record separate backup payment",
        markCompleted: "Mark archived",
        markingCompleted: "Saving…",
        manualDialogTitle: "Record separate backup payment",
        manualAmountLabel: "Amount (IDR) — must equal the separate backup price",
        manualPriceLabel: "Separate backup price:",
        manualNotePlaceholder: "QRIS transfer reference",
        onlineSessions: "Separate backup online payments (SumoPod)",
        unappliedWarning:
          "A separate backup online payment completed after the order changed or was already paid — review and reconcile.",
        paidAt: (formatted: string) => `Paid ${formatted}`,
        completedAt: (formatted: string) => `Archived ${formatted}`,
        downloadsHeading: "Download requests & limit",
        quotaSummary: (used: number, max: number, days: number, credits: number) =>
          `${used}/${max} used (${days}d rolling) · ${credits} extra ${credits === 1 ? "credit" : "credits"}`,
        quotaNextReset: (formatted: string) => `Next rolling slot: ${formatted}`,
        grantCreditButton: "Grant +1 download",
        grantingCredit: "Granting…",
        downloadStatuses: {
          requested: "Pending",
          ready: "Ready",
          expired: "Expired",
          cancelled: "Cancelled",
        },
        fulfillUrlLabel: "Temporary download URL (https://)",
        fulfillTtlLabel: "Expires in (days, 1–30)",
        fulfillNoteLabel: "Operator note (optional)",
        fulfillNotePlaceholder: "e.g. Archive password or file info",
        fulfillButton: "Send download link",
        fulfillingButton: "Saving…",
        updateLinkButton: "Update link",
        cancelRequestButton: "Cancel request",
        revokeLinkButton: "Revoke link",
        customerNotePrefix: "Customer note:",
        operatorNotePrefix: "Operator note:",
        expiresAtLabel: (formatted: string) => `Expires ${formatted}`,
        downloadCountLabel: (count: number, lastFormatted: string | null) =>
          `${count} ${count === 1 ? "download" : "downloads"}` +
          (lastFormatted ? ` · last ${lastFormatted}` : ""),
        usedBonusCreditBadge: "bonus credit",
        noDownloadRequests: "No download requests yet.",
      },
      separateBackupRateCard: {
        heading: "Separate backup rate card",
        description:
          "Optional dedicated unit prices for the separate backup add-on. When unset, separate backup automatically prices at half (50%) of the album's paid quote.",
        defaultHalfNotice:
          "No custom separate backup rate card saved yet — separate backup currently defaults to half (50%) of the album's paid quote. Values below are pre-filled at 50% of the main rate card if you want to customize.",
        saveNewVersion: "Save separate backup rate card",
      },
    },
  },
} as const;

/**
 * Structural message type — preserves exact object and fixed-length tuple
 * shapes (so icon-zipped arrays cannot drift in length) while widening literal
 * strings and booleans for translations.
 */
type DeepWiden<T> = T extends (...args: infer A) => infer R
  ? (...args: A) => R
  : T extends readonly unknown[]
    ? number extends T["length"]
      ? readonly DeepWiden<T[number]>[]
      : { readonly [K in keyof T]: DeepWiden<T[K]> }
    : T extends object
      ? { readonly [K in keyof T]: DeepWiden<T[K]> }
      : T extends string
        ? string
        : T extends boolean
          ? boolean
          : T;

export type Messages = DeepWiden<typeof en>;
