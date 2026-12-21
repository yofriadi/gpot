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
          body: "The system inspects every photo and video, metering accurately by total file size.",
        },
        {
          n: "3",
          title: "Pay once, share without expiry",
          body: "Once settled, you get your album link. A gallery that never counts against your storage and never expires — if the album ever disappears, we re-upload it from our separate backup and give you a new link.",
        },
      ],
    },
    pricing: {
      eyebrow: "Metered economics",
      title: "Storage problem is solved",
      subtitle:
        "No subscriptions, no tiers, no hidden fees. One flat rate per GB for all photos and videos.",
      flatRate: {
        label: "Photos & Videos",
        unit: "per GB",
        shootExample: (minFormatted: string, maxFormatted: string) =>
          `Typical 10–30 GB shoot: ${minFormatted} – ${maxFormatted} once`,
        highlightsWithMin: (minFormatted: string) =>
          [
            `Minimum ${minFormatted} per album`,
            "No per-file or megapixel fees",
            "4K video up to 10 GB/file",
          ] as readonly [string, string, string],
        highlightsNoMin: [
          "No minimum payment",
          "No per-file or megapixel fees",
          "4K video up to 10 GB/file",
        ] as readonly [string, string, string],
      },
      vsHeading: "Pay once vs. monthly rent",
      vsIntro:
        "Compare one-time delivery with monthly gallery tools like Pixieset, Pic-Time, fotoShare, or cloud folders.",
      rowLabels: {
        offSeason: "Off-season",
        retention: "Link lifespan",
        video: "4K video",
        quota: "Client storage",
      },
      gpotCard: {
        name: "gpot",
        badge: "Pay per shoot",
        price: (fromFormatted: string) => `From ${fromFormatted}`,
        priceSub: "one-time per album",
        values: {
          offSeason: "Rp 0 / month",
          retention: "Never expires, restorable from backup",
          video: "Native streaming included",
          quota: "0 bytes used",
        },
      },
      monthlyCard: {
        name: "Monthly platforms",
        subtitle: "Pixieset, Pic-Time, fotoShare, Drive",
        price: "Rp 160.000 – Rp 650.000+",
        priceSub: "every month",
        values: {
          offSeason: "Still billed monthly",
          retention: "Locked or deleted if you stop",
          video: "Paid add-on or download-only",
          quota: "Eats quota or requires ZIPs",
        },
      },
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
          body: "Once the album link is confirmed working and archived, the temporary working copy used during the transfer is removed. Only your shared album and its separate backup copy for recovery are kept.",
        },
        {
          title: "Shoots treated as confidential",
          body: "Wedding, portrait and event coverage is private by default. Nothing from a job appears in a portfolio, a sample album or a social post without your written permission — and a sample is only ever built from a shoot that asked for one.",
        },
      ],
    },
    oneMoreThing: {
      eyebrow: "Included in every shoot",
      title: "Backup of your backup — included in every shoot.",
      body: "Every shoot is delivered as a shared album link, and we keep a separate backup copy of that delivered album — not of your Drive folder — at no extra cost. If your link ever stops working, report it and we will re-upload your album from the separate backup and replace the link with a new one — as long as the method still works.",
      highlights: [
        "One price, no add-on fees",
        "Separate backup included",
        "Re-backup if link breaks",
        "Separate backup + free re-upload*",
      ] as readonly [string, string, string, string],
      footnote:
        "*In the event of force majeure (primarily from the infrastructure provider we rely on), we will provide a full explanation of what happened. If a loss occurs due to our fault, we will refund your payment.",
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
          a: "Photos (.jpg, .jpeg, .png, .heic, .heif, .webp, .gif, .avif, .tiff) and camera RAWs (.dng, .arw, .cr2, .cr3, .nef, .raf, .orf, .pef) up to 200 MB or 200 MP, plus videos (.mp4, .mov) up to 4K and 10 GB per video file. System and non-media files in your Drive folder (such as .DS_Store, Thumbs.db, documents, shortcuts, or ZIP archives) are automatically ignored and never billed. Shared albums hold up to 20,000 items. Both photos and videos share one flat rate per total GB — no per-file fees, megapixel tiers, or duration charges.",
        },
        {
          q: "How long does a shoot take?",
          a: "It depends on the size of the folder, so rather than promising a fixed timeline on this page we let you know as soon as the album link is ready. The link never expires — if the album ever disappears, report it and we re-upload it from our separate backup and give you a new link.",
        },
        {
          q: "Who looks at my clients' photos?",
          a: "Only the operator, and only to check the transfer. Backups are run by hand today, so a person does open the folder — to verify every file arrived intact and to organise the album. Nothing is edited, published, analysed or shared, and the staging copy is deleted once delivery is confirmed.",
        },
        {
          q: "How do I pay?",
          a: "QRIS, or another method shown at checkout, after you accept the quote. A quote stays fixed for the folder contents it covered; adding files later means a fresh quote for the folder — never a revised bill for work already delivered.",
        },
      ],
      comparisonItem: {
        q: "How does gpot compare to platforms like fotoShare Cloud or Pixieset?",
        a: (typicalUnderFormatted: string) =>
          `Traditional gallery platforms charge Rp 260.000 to Rp 650.000 every month (Rp 3.100.000 – Rp 7.800.000/year) as an ongoing subscription; if you stop paying, past client albums are deleted or locked. With gpot, there are zero monthly fees. You pay a one-time fee per shoot (often under ${typicalUnderFormatted}), and the Google Photos album never expires — and if it ever disappears, we re-upload it from our separate backup and give you a new link — without taking any storage from your client.`,
      },
    },
    closing: {
      title: "Deliver the next shoot without a subscription",
      subtitle:
        "Sign in to send a folder, or look at a finished album first and decide from there.",
    },
    footer: {
      badge: "One-time pricing, no subscription",
      rateCard: "Rate card",
      privacy: "Privacy & confidentiality",
      privacyPolicy: "Privacy Policy",
      termsOfService: "Terms of Service",
      status: "Service status",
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
    legal: {
      lead: "By continuing, you agree to our",
      terms: "Terms of Service",
      and: "and",
      privacy: "Privacy Policy",
    },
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
    listBackingUpPercent: (percent: number) => `Backing up · ${percent}%`,
    separateBackupCompletedIconLabel: "Separate backup completed",
    empty: {
      message: "No albums yet. Back up your first folder to get started.",
      seeExample: "See an example",
      dialogTitle: "Open example album?",
      dialogLine1: "This opens an example album in Google Photos.",
      dialogLine2:
        "If you join it with your Google account, your account name and profile photo will be visible to all people in the joined album.",
      dialogLine3: "If you dont want, open it without logged in Google account or in Incognito.",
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
      notQuotedNothingToBill: "Folder scan complete — no billable photos or videos were found yet.",
      notQuotedAttentionNeeded:
        "We could not finish checking this folder. Please make sure the Google Drive folder is shared with view access, or contact support.",
      storageChargeLine: (sizeLabel: string, ratePerGb: string) =>
        `Total (${sizeLabel} × ${ratePerGb}/GB)`,
      perItemNotRecorded: "Detailed breakdown was not recorded for this quote.",
      belowMinOrderNote: (minFormatted: string) => `Minimum payment of ${minFormatted} applies.`,
      breakdown: {
        mediaHeading: "Media summary",
        formatsHeading: "File formats",
        resolutionsHeading: "Resolution",
        chargesHeading: "Charge calculation",
        storageRateLabel: "Flat storage rate",
        storageRateValue: (ratePerGb: string) => `${ratePerGb}/GB`,
        avgSizePerFile: (avgSize: string) => `avg ${avgSize}/file`,
        photoStorageLine: (sizeLabel: string, ratePerGb: string) =>
          `Photos (${sizeLabel} × ${ratePerGb}/GB)`,
        videoStorageLine: (sizeLabel: string, ratePerGb: string) =>
          `Videos (${sizeLabel} × ${ratePerGb}/GB)`,
        roundingAdjustment: "Combined-total rounding",
        minOrderPayableLabel: "Payable at checkout (min. order)",
        excludedFilesNote: (count: number) =>
          `${count.toLocaleString("en-US")} ${count === 1 ? "non-media/system file" : "non-media/system files"} ignored (Rp 0)`,
        photoTiers: {
          small: "≤ 4 MP (Web / Social)",
          standard: "4–14 MP (Standard)",
          high: "14–36 MP (High-res)",
          ultra: "> 36 MP (Ultra-high)",
        },
        videoTiers: {
          sd: "≤ 720p (HD)",
          hd: "1080p–2K (Full HD)",
          uhd: "4K+ (Ultra HD)",
        },
      },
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
      actionBackingUpPercent: (percent: number) => `Backing up · ${percent}%`,
      actionFinishingBackup: "Finishing backup…",
      uploadEtaLessThanMinute: "< 1 min left",
      uploadEtaMinutes: (minutes: number) => `~${minutes} min left`,
      uploadEtaHours: (hours: number) => `~${hours}h left`,
      uploadEtaHoursMinutes: (hours: number, minutes: number) => `~${hours}h ${minutes}m left`,
      uploadFilesProgress: (completed: number, total: number) =>
        `${completed.toLocaleString("en-US")} / ${total.toLocaleString("en-US")} files`,
      uploadFinishingNote: (completed: number, total: number) =>
        `${completed.toLocaleString("en-US")} / ${total.toLocaleString("en-US")} files uploaded · preparing album link`,
      uploadFinishingGenericNote: "Upload complete · preparing album link",
      paymentStartError: "Could not start payment — please try again",
      paymentCancelledNote: "Payment was cancelled. You can try again whenever you're ready.",
      dualBackupNote:
        "One price covers both your Google Photos album and a separate backup copy. If your album link ever stops working, report it and we'll re-upload it and replace the link.",
      separateBackupCompleted: "Separate backup completed",
      separateBackupCompletedAt: (dateLabel: string) =>
        `Archived ${dateLabel} · ready for link recovery`,
      separateBackupCompletedFallbackNote: "Archived in separate storage · ready for link recovery",
      brokenLink: {
        triggerButton: "Report broken link",
        reportedNotice:
          "Broken link reported — we're restoring your album from our separate backup and will update the link here.",
        dialogTitle: "Report broken link",
        dialogDescription:
          "If your Google Photos album link is broken or unavailable, let us know. We'll re-upload your album from our separate backup and update the link here.",
        noteLabel: "Note (optional)",
        notePlaceholder: "Add optional note",
        submitButton: "Report broken link",
        submittingButton: "Sending report…",
        submitError: "Could not report broken link — please try again",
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
      archivedBadge: "archived",
      brokenLinkReportedBadge: "broken link reported",
      brokenReportsHeading: (count: number) =>
        `${count} broken Google Photos ${count === 1 ? "link report" : "link reports"}`,
      replaceLinkAction: "Replace link",
      dismissBrokenReportAction: "Dismiss",
      markArchivedAction: "Mark archived",
      unmarkArchivedAction: "Unmark archived",
      holdingDetail: (count: number, holdBound: string | null) =>
        `Resolving file metadata (${count})` +
        (holdBound ? ` · escalates to review ${holdBound}` : ""),
      awaitingReviewDetail: (count: number) =>
        `Review required for ${count} ${count === 1 ? "entry" : "entries"} before quoting`,
      addGpShareLink: "+ Add GP share link",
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
      replaceShareTitle: (title: string) => `Replace Google Photos link — ${title}`,
      currentShareLabel: "Current Google Photos link",
      newGooglePhotosUrlLabel: "New Google Photos URL (https://)",
      brokenReportCustomerNote: (note: string) => `Customer report: ${note}`,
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
      perGbRateLine: (rate: string) => `Rate: ${rate}/GB`,
      minOrderDisabled: "Minimum order: disabled",
      minOrderValue: (amount: string) => `Minimum order: ${amount}`,
      frozenPhotos: (count: number, size: string) => `Photos: ${count} (${size})`,
      frozenVideos: (count: number, size: string) => `Videos: ${count} (${size})`,
      frozenStorageTotal: (size: string, ratePerGb: string, charge: string) =>
        `Total: ${size} × ${ratePerGb}/GB → ${charge}`,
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
      breakevenMonths: (months: number) => `≈ ${months} months of Google One storage, then free`,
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
          "Flat unit prices in whole IDR. Editing creates a new version; previous versions stay read-only and quotes pin the version used.",
        versionToInspect: "Version to inspect",
        fieldPerGbName: "Price per GB",
        fieldMinOrderName: "Minimum order",
        labelPerGb: "Price (IDR/GB)",
        labelMinOrder: "Minimum order (IDR, 0 = none)",
        saveNewVersion: "Save as new version",
        versionHistory: "Version history (read-only)",
        perGbShort: "per GB",
        minOrderShort: "min order",
        landingSync: {
          inSync: (version: number) => `Landing page (/) is in sync with v${version}.`,
          outOfSyncTitle: "Landing page (/) is out of sync with this rate card",
          outOfSyncBody: (version: number) =>
            `The prerendered landing page (/) shows hardcoded rates that differ from active D1 v${version}. Update PUBLISHED_RATE_CARD in src/billing/published-card.ts and redeploy (pnpm run deploy).`,
          diffLine: (label: string, landingVal: string, adminVal: string) =>
            `${label}: landing ${landingVal} → D1 ${adminVal}`,
          copySnippet: "Copy PUBLISHED_RATE_CARD",
          copiedSnippet: "Copied",
        },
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
