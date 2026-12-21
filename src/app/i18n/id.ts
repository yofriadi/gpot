import type { Messages } from "./en";

export const id: Messages = {
  meta: {
    appTitle: "Portal Pencadangan Foto",
    adminTitle: "Portal Pencadangan Foto — Admin",
    landingDescription:
      "gpot mengirimkan koleksi foto acara, pernikahan, dan olahraga sebagai album bersama Google Photos dengan biaya terukur sekali bayar. Tanpa langganan penyimpanan bulanan, dan tanpa memakan kuota penyimpanan klien.",
    notFound: "Tidak ditemukan.",
  },
  common: {
    cancel: "Batal",
    close: "Tutup",
    save: "Simpan",
    create: "Buat",
    edit: "Edit",
    retry: "Coba lagi",
    loading: "Memuat…",
    signIn: "Masuk",
    signOut: "Keluar",
    signingOut: "Sedang keluar…",
    signOutFailed: "Gagal keluar — silakan coba lagi",
    somethingWentWrong: "Terjadi kesalahan",
    unknown: "tidak diketahui",
    all: "Semua",
    languageLabel: "Bahasa",
    switchToEnglish: "Ganti ke Bahasa Inggris",
    switchToIndonesian: "Ganti ke Bahasa Indonesia",
    openInGooglePhotos: "Buka di Google Photos",
    photosCount: (count: number) => `${count} foto`,
    videosCount: (count: number) => `${count} video`,
    entriesCount: (count: number) => `${count} entri`,
    minuteShort: "mnt",
  },
  landing: {
    nav: {
      how: "Cara kerja",
      pricing: "Harga",
      privacy: "Privasi",
      faq: "FAQ",
    },
    hero: {
      headlinePrefix: "Cara terbaik membagikan",
      rotatingTerms: ["galeri acara", "momen pernikahan", "foto pertandingan"],
      moreFiles: "+ 10 file lainnya…",
      handoff: "Serah terima sekali bayar",
      sampleAlbumTitle: "Maraton 2025",
      sampleAlbumMeta: "Album bersama · 1.240 item",
      backedUpSuccess: "Berhasil dicadangkan",
      pillars: ["Tanpa memakan kuota Anda", "Galeri rapi, bukan folder", "Android, iOS, atau Web"],
      cta: "Lihat contoh album",
    },
    sampleDialog: {
      title: "Buka contoh album?",
      line1: "Ini akan membuka contoh album di Google Photos.",
      line2:
        "Jika Anda bergabung dengan akun Google Anda, nama akun dan foto profil Anda akan terlihat oleh semua orang di album tersebut.",
      line3:
        "Untuk melihat tanpa bergabung, buka dalam keadaan keluar dari akun atau gunakan jendela samaran (Incognito).",
      confirm: "Buka album",
    },
    how: {
      eyebrow: "Persiapan minimal",
      title: "Cukup tiga langkah untuk langsung menikmati hasilnya",
      steps: [
        {
          n: "1",
          title: "Bagikan folder Drive",
          body: "Berikan akses lihat ke folder hasil pemotretan di Google Drive. Setelah dicadangkan, Anda dapat menghapusnya dengan aman untuk mengosongkan 100% penyimpanan Anda.",
        },
        {
          n: "2",
          title: "Dapatkan penawaran di awal",
          body: "Sistem memeriksa setiap foto dan video, menghitung biaya secara akurat berdasarkan total ukuran data.",
        },
        {
          n: "3",
          title: "Bayar sekali, bagikan tanpa kedaluwarsa",
          body: "Setelah lunas, Anda menerima tautan album. Galeri yang tidak pernah memakan kuota penyimpanan Anda dan tidak kedaluwarsa — jika albumnya hilang, kami unggah ulang dari cadangan terpisah dan beri tautan baru.",
        },
      ],
    },
    pricing: {
      eyebrow: "Harga terukur",
      title: "Masalah penyimpanan selesai",
      subtitle:
        "Tanpa langganan, tanpa tingkatan, tanpa biaya tersembunyi. Satu tarif tetap per GB untuk semua foto dan video.",
      flatRate: {
        label: "Foto & Video",
        unit: "per GB",
        shootExample: (minFormatted: string, maxFormatted: string) =>
          `Contoh proyek 10–30 GB: ${minFormatted} – ${maxFormatted} sekali bayar`,
        highlightsWithMin: (minFormatted: string) =>
          [
            `Minimum ${minFormatted} per album`,
            "Tanpa biaya per file atau megapiksel",
            "Video 4K hingga 10 GB/file",
          ] as readonly [string, string, string],
        highlightsNoMin: [
          "Tanpa minimum pembayaran",
          "Tanpa biaya per file atau megapiksel",
          "Video 4K hingga 10 GB/file",
        ] as readonly [string, string, string],
      },
      vsHeading: "Bayar sekali vs. sewa bulanan",
      vsIntro:
        "Bandingkan pengiriman sekali bayar dengan platform galeri bulanan seperti Pixieset, Pic-Time, fotoShare, atau folder cloud.",
      rowLabels: {
        offSeason: "Saat sepi proyek",
        retention: "Masa aktif tautan",
        video: "Video 4K",
        quota: "Kuota klien",
      },
      gpotCard: {
        name: "gpot",
        badge: "Bayar per proyek",
        price: (fromFormatted: string) => `Mulai ${fromFormatted}`,
        priceSub: "sekali bayar per album",
        values: {
          offSeason: "Rp 0 / bulan",
          retention: "Tidak kedaluwarsa, bisa dipulihkan dari cadangan",
          video: "Streaming bawaan termasuk",
          quota: "0 byte terpakai",
        },
      },
      monthlyCard: {
        name: "Platform bulanan",
        subtitle: "Pixieset, Pic-Time, fotoShare, Drive",
        price: "Rp 160.000 – Rp 650.000+",
        priceSub: "setiap bulan",
        values: {
          offSeason: "Tetap ditagih tiap bulan",
          retention: "Terkunci atau dihapus jika berhenti",
          video: "Add-on berbayar atau unduh manual",
          quota: "Memakan kuota atau wajib ZIP",
        },
      },
    },
    clientSide: {
      eyebrow: "Di sisi klien Anda",
      title: "Galeri yang sudah akrab mereka gunakan",
      subtitle:
        "Tidak perlu menginstal aplikasi galeri baru. Langsung terbuka di aplikasi Google Photos yang sudah ada di ponsel mereka.",
      phoneTitle: "Sarah & David — Bali",
      phoneMeta: "Album bersama · 1.240 item",
      storageLabel: "Memakan kuota penyimpanan mereka",
      storageValue: "0 byte",
      features: [
        {
          title: "Tamu mudah menemukan fotonya",
          body: "Tamu dapat langsung menemukan foto dirinya sendiri dan melihat setiap bingkai yang memuat mereka — tanpa menggulir 3.000 file.",
        },
        {
          title: "Jelajahi kapan saja",
          body: "Klien dapat melihat foto dan memutar video langsung tanpa perlu mengunduh folder atau file terlebih dahulu. File asli resolusi penuh tetap bisa diunduh kapan saja.",
        },
        {
          title: "Tanpa perlu instal apa pun",
          body: "Terbuka di Google Photos jika sudah terpasang, atau langsung di browser tanpa instalasi. iPhone, Android, tablet, browser. Satu tautan, dan tetap berfungsi setelah tagihan lunas.",
        },
      ],
    },
    privacy: {
      eyebrow: "Jawaban jujur",
      title: "Pencadangan dijalankan oleh operator. Ini artinya bagi Anda.",
      intro:
        "Proses otomatis sedang dalam rencana pengembangan, belum berjalan di produksi. Saat ini setiap pekerjaan dijalankan langsung oleh operator, sehingga Anda berhak tahu persis apa yang dilakukan dan tidak dilakukan terhadap foto klien Anda.",
      boxHeading: "Komitmen lengkap kami",
      commitments: [
        {
          title: "Dilihat hanya untuk dicadangkan",
          body: "File dibuka hanya untuk memastikan transfer berjalan utuh dan memasukkannya ke album. Hanya itu tujuan aksesnya. Tidak ada yang diedit, dipublikasikan, dijual kembali, dianalisis, atau diperlihatkan kepada siapa pun.",
        },
        {
          title: "Salinan sementara dihapus setelah pengiriman",
          body: "Begitu tautan album dipastikan berfungsi dan diarsipkan, salinan kerja sementara yang dipakai selama proses transfer langsung dihapus. Hanya album bersama Anda dan salinan cadangan terpisah untuk pemulihan yang disimpan.",
        },
        {
          title: "Proyek diperlakukan secara rahasia",
          body: "Liputan pernikahan, potret, dan acara bersifat pribadi secara bawaan. Tidak ada materi proyek yang tampil di portofolio, contoh album, atau unggahan media sosial tanpa izin tertulis Anda — dan contoh album hanya dibuat dari proyek yang memang memintanya.",
        },
      ],
    },
    oneMoreThing: {
      eyebrow: "Termasuk di setiap sesi",
      title: "Cadangan dari cadangan Anda — sudah termasuk di setiap sesi.",
      body: "Setiap proyek dikirim sebagai tautan album bersama, dan kami menyimpan salinan cadangan terpisah dari album yang dikirim itu — bukan folder Drive Anda — tanpa biaya tambahan. Jika tautan Anda suatu saat bermasalah, laporkan dan kami akan mengunggah ulang album Anda dari cadangan terpisah serta mengganti tautannya dengan tautan baru — selama metode yang digunakan masih bekerja.",
      highlights: [
        "Satu harga, tanpa biaya tambahan",
        "Cadangan terpisah sudah termasuk",
        "Backup ulang jika tautan rusak",
        "Cadangan terpisah + unggah ulang gratis*",
      ],
      footnote:
        "*Apabila terjadi force majeure (terutama dari penyedia infrastruktur pihak ketiga yang kami gunakan), kami akan memberikan penjelasan lengkap mengenai penyebabnya. Jika kehilangan terjadi karena kesalahan kami di luar force majeure, kami akan mengembalikan dana Anda.",
    },
    faq: {
      eyebrow: "Sebelum Anda bertanya",
      title: "Pertanyaan yang sering diajukan studio",
      items: [
        {
          q: "Apakah ini memakan penyimpanan Google klien saya?",
          a: "Tidak. Album bersama tidak dihitung ke kuota pribadi 15 GB milik penerima. Klien Anda dapat bergabung, melihat, melakukan cast, dan mengunduh tanpa harus mengosongkan ruang penyimpanan terlebih dahulu.",
        },
        {
          q: "File apa saja yang dapat diterima?",
          a: "Foto (.jpg, .jpeg, .png, .heic, .heif, .webp, .gif, .avif, .tiff) dan format RAW kamera (.dng, .arw, .cr2, .cr3, .nef, .raf, .orf, .pef) hingga 200 MB atau 200 MP, serta video (.mp4, .mov) hingga 4K dan 10 GB per file video. File sistem dan non-media di dalam folder Drive Anda (seperti .DS_Store, Thumbs.db, dokumen, pintasan, atau arsip ZIP) akan diabaikan secara otomatis dan tidak ditagihkan. Album bersama menampung hingga 20.000 item. Foto maupun video menggunakan satu tarif tetap per total GB — tanpa biaya per file, tingkatan megapiksel, atau biaya durasi.",
        },
        {
          q: "Berapa lama proses pengerjaan satu proyek?",
          a: "Tergantung ukuran folder, sehingga kami tidak menjanjikan tenggat tetap di halaman ini dan akan memberi tahu Anda begitu tautan album siap. Tautan tersebut tidak pernah kedaluwarsa — jika albumnya hilang, laporkan dan kami unggah ulang dari cadangan terpisah lalu kirimkan tautan baru.",
        },
        {
          q: "Siapa yang melihat foto klien saya?",
          a: "Hanya operator, dan hanya untuk memeriksa proses transfer. Saat ini pencadangan masih dijalankan secara manual, sehingga ada orang yang membuka folder untuk memastikan setiap file tiba dengan utuh dan merapikan album. Tidak ada yang diedit, dipublikasikan, dianalisis, atau dibagikan, dan salinan sementara dihapus setelah pengiriman dikonfirmasi.",
        },
        {
          q: "Bagaimana cara pembayarannya?",
          a: "QRIS, atau metode lain yang ditampilkan saat pembayaran, setelah Anda menyetujui penawaran harga. Penawaran tetap berlaku untuk isi folder yang dicakupnya; menambah file di kemudian hari berarti penawaran baru untuk folder tersebut — bukan revisi tagihan atas pekerjaan yang sudah dikirim.",
        },
      ],
      comparisonItem: {
        q: "Bagaimana perbandingan gpot dengan platform seperti fotoShare Cloud atau Pixieset?",
        a: (typicalUnderFormatted: string) =>
          `Platform galeri tradisional menagih Rp 260.000 hingga Rp 650.000 setiap bulan (Rp 3.100.000 – Rp 7.800.000/tahun) sebagai langganan berkelanjutan; jika Anda berhenti membayar, album klien lama akan dihapus atau dikunci. Di gpot, tidak ada biaya bulanan sama sekali. Anda cukup membayar sekali per proyek (sering kali di bawah ${typicalUnderFormatted}), dan album Google Photos tidak pernah kedaluwarsa — jika albumnya hilang, kami unggah ulang dari cadangan terpisah dan beri tautan baru — tanpa memakan penyimpanan klien Anda.`,
      },
    },
    closing: {
      title: "Kirim proyek berikutnya tanpa biaya langganan",
      subtitle:
        "Masuk untuk mengirimkan folder, atau lihat contoh album jadi terlebih dahulu sebelum memutuskan.",
    },
    footer: {
      badge: "Harga sekali bayar, tanpa langganan",
      rateCard: "Daftar tarif",
      privacy: "Privasi & kerahasiaan",
      privacyPolicy: "Kebijakan Privasi",
      termsOfService: "Syarat & Ketentuan",
      status: "Status layanan",
      faq: "FAQ",
      copyright: (year: number) => `© ${year} gpot. Hak cipta dilindungi.`,
      trademark:
        "Google Drive, Google Photos, dan Android adalah merek dagang dari Google LLC. gpot adalah layanan pengiriman media independen dan tidak berafiliasi dengan Google.",
    },
  },
  login: {
    title: "Portal Pencadangan Foto",
    subtitle: "Masuk untuk melihat album, penawaran harga, dan status pengiriman Anda.",
    continueWithGoogle: "Lanjutkan dengan Google",
    footnote:
      "Baru pertama kali? Akun akan dibuat secara otomatis saat Anda pertama kali masuk dengan Google.",
    cancelledError: "Proses masuk dengan Google dibatalkan. Silakan coba lagi kapan pun Anda siap.",
    failedError: "Tidak dapat masuk dengan Google. Silakan coba lagi.",
    legal: {
      lead: "Dengan melanjutkan, Anda menyetujui",
      terms: "Syarat & Ketentuan",
      and: "dan",
      privacy: "Kebijakan Privasi",
    },
  },
  portal: {
    pageTitle: "Album Bersama Anda",
    loadingAlbums: "Memuat album Anda…",
    loadAlbumsError: "Gagal memuat album Anda",
    loadingAlbum: "Memuat album…",
    loadAlbumError: "Gagal memuat album ini",
    statuses: {
      preparing_quote: "Menyiapkan penawaran",
      backing_up: "Sedang dicadangkan",
      awaiting_payment: "Menunggu pembayaran",
      completed: "Tercadangkan",
      cancelled: "Dibatalkan",
    },
    listStage: {
      scanning: "Memindai folder…",
      holding: "Memeriksa metadata file…",
      awaiting_review: "Menunggu tinjauan",
      issue_pending: "Menyelesaikan penawaran…",
      attention_needed: "Pemeriksaan folder tertunda",
    },
    listBackingUpPercent: (percent: number) => `Mencadangkan · ${percent}%`,
    separateBackupCompletedIconLabel: "Cadangan terpisah selesai",
    empty: {
      message: "Belum ada album. Cadangkan folder pertama Anda untuk memulai.",
      seeExample: "Lihat contoh",
      dialogTitle: "Buka contoh album?",
      dialogLine1: "Ini akan membuka contoh album di Google Photos.",
      dialogLine2:
        "Jika Anda bergabung dengan akun Google Anda, nama akun dan foto profil Anda akan terlihat oleh semua orang di dalam album tersebut.",
      dialogLine3:
        "Jika tidak ingin terlihat, buka tanpa masuk ke akun Google atau gunakan mode Incognito.",
      confirmExample: "Buka contoh",
    },
    submit: {
      fabLabel: "Cadangkan folder",
      heading: "Cadangkan folder",
      description:
        "Bagikan tautan folder Google Drive dan kami akan mengunggah foto serta videonya — ini tidak memakan kuota penyimpanan Google Anda.",
      fileNotice:
        "Format yang didukung: foto (.jpg, .jpeg, .png, .heic, .webp, .gif, .tiff, .dng, .arw, .cr2, .cr3, .nef, .raf, .orf, .pef) dan video (.mp4, .mov). File sistem dan non-media (seperti .DS_Store, dokumen, atau arsip) akan diabaikan secara otomatis.",
      driveLinkLabel: "Tautan folder Google Drive",
      albumTitleLabel: "Judul album",
      descriptionLabel: "Deskripsi",
      adding: "Menambahkan…",
      add: "Tambah",
      submitError: "Gagal mengirim tautan folder Anda",
    },
    detail: {
      priceBreakdown: "Rincian harga",
      notQuotedNothingToBill:
        "Pemindaian folder selesai — belum ada foto atau video yang dapat ditagihkan.",
      notQuotedAttentionNeeded:
        "Kami tidak dapat menyelesaikan pemeriksaan folder ini. Pastikan folder Google Drive dibagikan dengan akses lihat, atau hubungi dukungan.",
      storageChargeLine: (sizeLabel: string, ratePerGb: string) =>
        `Total (${sizeLabel} × ${ratePerGb}/GB)`,
      perItemNotRecorded: "Rincian lengkap tidak tercatat untuk penawaran ini.",
      belowMinOrderNote: (minFormatted: string) => `Berlaku pembayaran minimum ${minFormatted}.`,
      breakdown: {
        mediaHeading: "Ringkasan media",
        formatsHeading: "Format file",
        resolutionsHeading: "Resolusi",
        chargesHeading: "Perhitungan biaya",
        storageRateLabel: "Tarif penyimpanan tetap",
        storageRateValue: (ratePerGb: string) => `${ratePerGb}/GB`,
        avgSizePerFile: (avgSize: string) => `rata-rata ${avgSize}/file`,
        photoStorageLine: (sizeLabel: string, ratePerGb: string) =>
          `Foto (${sizeLabel} × ${ratePerGb}/GB)`,
        videoStorageLine: (sizeLabel: string, ratePerGb: string) =>
          `Video (${sizeLabel} × ${ratePerGb}/GB)`,
        roundingAdjustment: "Pembulatan total gabungan",
        minOrderPayableLabel: "Dibayar saat checkout (min. order)",
        excludedFilesNote: (count: number) =>
          `${count.toLocaleString("id-ID")} file non-media/sistem diabaikan (Rp 0)`,
        photoTiers: {
          small: "≤ 4 MP (Web / Sosial)",
          standard: "4–14 MP (Standar)",
          high: "14–36 MP (Resolusi tinggi)",
          ultra: "> 36 MP (Ultra tinggi)",
        },
        videoTiers: {
          sd: "≤ 720p (HD)",
          hd: "1080p–2K (Full HD)",
          uhd: "4K+ (Ultra HD)",
        },
      },
      actionOpen: "Buka di Google Photos",
      actionPay: "Bayar",
      actionPaying: "Membuka pembayaran…",
      actionConfirmingPayment: "Mengonfirmasi pembayaran…",
      actionUpdatingQuote: "Memperbarui penawaran…",
      actionCancelled: "Dibatalkan",
      actionPreparingQuote: "Memeriksa & menyiapkan penawaran…",
      actionScanning: "Memindai folder…",
      actionWaitingMetadata: "Memeriksa metadata file…",
      actionAwaitingReview: "Sedang ditinjau…",
      actionFinalizingQuote: "Menyelesaikan penawaran…",
      actionNothingToBill: "Tidak ada media tertagih",
      actionAttentionNeeded: "Perlu akses folder",
      actionBackingUp: "Sedang dicadangkan…",
      actionBackingUpPercent: (percent: number) => `Mencadangkan · ${percent}%`,
      actionFinishingBackup: "Menyelesaikan cadangan…",
      uploadEtaLessThanMinute: "< 1 mnt tersisa",
      uploadEtaMinutes: (minutes: number) => `~${minutes} mnt tersisa`,
      uploadEtaHours: (hours: number) => `~${hours} jam tersisa`,
      uploadEtaHoursMinutes: (hours: number, minutes: number) => `~${hours}j ${minutes}m tersisa`,
      uploadFilesProgress: (completed: number, total: number) =>
        `${completed.toLocaleString("id-ID")} / ${total.toLocaleString("id-ID")} file`,
      uploadFinishingNote: (completed: number, total: number) =>
        `${completed.toLocaleString("id-ID")} / ${total.toLocaleString("id-ID")} file terunggah · menyiapkan tautan album`,
      uploadFinishingGenericNote: "Unggahan selesai · menyiapkan tautan album",
      paymentStartError: "Gagal memulai pembayaran — silakan coba lagi",
      paymentCancelledNote: "Pembayaran dibatalkan. Anda dapat mencoba lagi kapan saja.",
      dualBackupNote:
        "Satu harga sudah mencakup album Google Photos dan salinan cadangan terpisah. Jika tautan album Anda suatu saat bermasalah, laporkan dan kami akan mengunggahnya ulang serta mengganti tautannya.",
      separateBackupCompleted: "Cadangan terpisah selesai",
      separateBackupCompletedAt: (dateLabel: string) =>
        `Diarsipkan ${dateLabel} · siap untuk pemulihan tautan`,
      separateBackupCompletedFallbackNote:
        "Diarsipkan di penyimpanan terpisah · siap untuk pemulihan tautan",
      brokenLink: {
        triggerButton: "Laporkan tautan rusak",
        reportedNotice:
          "Tautan rusak dilaporkan — kami sedang memulihkan album Anda dari cadangan terpisah dan akan memperbarui tautannya di sini.",
        dialogTitle: "Laporkan tautan rusak",
        dialogDescription:
          "Jika tautan album Google Photos Anda rusak atau tidak dapat dibuka, beri tahu kami. Kami akan mengunggah ulang album Anda dari cadangan terpisah dan memperbarui tautannya di sini.",
        noteLabel: "Catatan (opsional)",
        notePlaceholder: "Tambahkan catatan opsional",
        submitButton: "Laporkan tautan rusak",
        submittingButton: "Mengirim laporan…",
        submitError: "Gagal melaporkan tautan rusak — silakan coba lagi",
      },
    },
  },
  admin: {
    headerTitle: "Portal Pencadangan Foto — Admin",
    tabs: {
      links: "Tautan",
      users: "Pengguna",
      ratecard: "Daftar tarif",
      audit: "Log audit",
    },
    statuses: {
      backing_up: "Sedang dicadangkan",
      backed_up: "Tercadangkan",
      cancelled: "Dibatalkan",
    },
    quotationStates: {
      holding: "memeriksa metadata",
      awaiting_review: "perlu tinjauan",
      issued: "penawaran terbit",
      awaiting_updated_quote: "perlu hitung ulang",
      awaiting_quote: "menunggu penawaran",
      settled: "lunas",
      cancelled: "penagihan dihentikan",
      nothing_to_bill: "tidak ada tagihan",
    },
    users: {
      heading: "Pelanggan",
      addCustomer: "Tambah pelanggan",
      colEmail: "Email",
      colName: "Nama",
      colCreated: "Dibuat",
      editName: "Ubah nama",
      empty: "Belum ada pelanggan.",
      createTitle: "Tambah pelanggan",
      emailImmutableNote: "Email tidak dapat diubah di kemudian hari.",
      editTitle: (email: string) => `Edit ${email}`,
    },
    links: {
      heading: "Tautan",
      addLink: "Tambah tautan",
      filterStatus: "Status",
      filterCustomer: "Pelanggan",
      colSource: "Sumber",
      colStatus: "Status",
      colCustomer: "Pelanggan",
      colDeliverables: "Hasil cadangan",
      unsettledBadge: "belum lunas",
      gateBadge: "terkunci",
      archivedBadge: "diarsipkan",
      brokenLinkReportedBadge: "tautan rusak dilaporkan",
      brokenReportsHeading: (count: number) => `${count} laporan tautan Google Photos rusak`,
      replaceLinkAction: "Ganti tautan",
      dismissBrokenReportAction: "Abaikan",
      markArchivedAction: "Tandai arsip",
      unmarkArchivedAction: "Batal arsip",
      holdingDetail: (count: number, holdBound: string | null) =>
        `Melengkapi metadata file (${count})` +
        (holdBound ? ` · pindah ke tinjauan ${holdBound}` : ""),
      awaitingReviewDetail: (count: number) =>
        `Perlu tinjauan untuk ${count} entri sebelum penawaran terbit`,
      addGpShareLink: "+ Tambah tautan GP",
      billing: "Penagihan",
      empty: "Tidak ada tautan yang cocok dengan filter saat ini.",
      loadMore: "Muat tautan lainnya",
      failedLoadCustomers: (err: string) => `Gagal memuat pelanggan: ${err}`,
      cancelFailed: "Pembatalan gagal — silakan coba lagi",
      cancelling: "Membatalkan…",
      addDialogTitle: "Tambah tautan",
      selectCustomer: "Pilih pelanggan…",
      driveUrlLabel: "URL Drive (https://)",
      titleLabel: "Judul",
      descriptionOptionalLabel: "Deskripsi (opsional)",
      ownershipImmutableCreate:
        "Pelanggan pemilik ditetapkan sekarang dan tidak dapat diubah nanti — batalkan lalu buat ulang jika salah.",
      editDialogTitle: (title: string) => `Edit “${title}”`,
      urlLabel: "URL (https://)",
      ownedByImmutable: (name: string | null, email: string | null) =>
        `Dimiliki oleh ${name} (${email}) — kepemilikan tidak dapat diubah.`,
      addShareTitle: (title: string) => `Tambah tautan berbagi GP — ${title}`,
      replaceShareTitle: (title: string) => `Ganti tautan Google Photos — ${title}`,
      currentShareLabel: "Tautan Google Photos saat ini",
      newGooglePhotosUrlLabel: "URL Google Photos baru (https://)",
      brokenReportCustomerNote: (note: string) => `Laporan pelanggan: ${note}`,
      backsUpSource: "Mencadangkan sumber",
      googlePhotosUrlLabel: "URL Google Photos (https://)",
    },
    audit: {
      heading: "Log audit",
      colWhen: "Waktu",
      colActor: "Pelaku",
      colAction: "Aksi",
      colEntity: "Entitas",
      colDetail: "Detail",
      empty: "Belum ada catatan audit.",
      loadOlder: "Muat catatan lebih lama",
    },
    billing: {
      issuedAt: (formatted: string) => `Diterbitkan ${formatted}`,
      quoteBadges: {
        issued: "Diterbitkan (belum lunas)",
        paid: "Lunas",
        void: "Batal",
        stale: "Kedaluwarsa",
      },
      currentRateCard: "Saat ini",
      pinnedRateCard: "Terkunci",
      rateCardVersion: (version: number) => `daftar tarif v${version}`,
      forwardLookingBasis: " — dasar harga ke depan",
      perGbRateLine: (rate: string) => `Tarif: ${rate}/GB`,
      minOrderDisabled: "Minimum pesanan: nonaktif",
      minOrderValue: (amount: string) => `Minimum pesanan: ${amount}`,
      frozenPhotos: (count: number, size: string) => `Foto: ${count} (${size})`,
      frozenVideos: (count: number, size: string) => `Video: ${count} (${size})`,
      frozenStorageTotal: (size: string, ratePerGb: string, charge: string) =>
        `Total: ${size} × ${ratePerGb}/GB → ${charge}`,
      inspectionComplete: "Pemeriksaan selesai",
      continue: "Lanjutkan",
      inspect: "Periksa",
      inspectionFailed: "Pemeriksaan gagal",
      inspecting: "Memeriksa…",
      inspected: "Diperiksa",
      backgroundCheckInProgress: "Pemeriksaan latar belakang sedang berjalan…",
      holdingInlineNote: (count: number) =>
        `Penelusuran folder selesai — menunggu metadata Drive untuk ${count} entri sebelum penawaran otomatis terbit.`,
      meteredStats: (
        metered: number,
        pending: number,
        needsReview: number,
        foldersWalked: number,
        lastPass: string | null,
      ) =>
        `${metered} terukur` +
        (pending > 0 ? ` · ${pending} tertunda` : "") +
        (needsReview > 0 ? ` · ${needsReview} perlu tinjauan` : "") +
        (foldersWalked > 0 ? ` · ${foldersWalked} folder ditelusuri` : "") +
        (lastPass ? ` · pemeriksaan terakhir ${lastPass}` : ""),
      inspectionPaused: "Pemeriksaan dijeda",
      inspectionPausedDefaultReason:
        "Token OAuth admin ditolak. Ganti refresh token, lalu bersihkan tanda jeda.",
      clearPause: "Hapus jeda",
      panelTitle: (title: string) => `Penagihan — ${title}`,
      settled: "Lunas",
      cancelled: "Dibatalkan",
      statPhotos: "foto",
      statVideos: "video",
      statBillableBytes: "byte tertagih",
      googlePerMonthFree: "gratis, Google",
      googlePerMonthPaid: "bulanan, Google",
      googleMoSuffix: "/bln",
      vsOneTimePrice: (price: string) => ` vs harga layanan sekali bayar ${price}`,
      breakevenMonths: (months: number) => `≈ ${months} bulan penyimpanan Google One, lalu gratis`,
      googleCostLabel:
        "Estimasi biaya penyimpanan Google One (bulanan) vs harga layanan sekali bayar — bukan bagian dari jumlah yang ditagihkan",
      excludedFromQuoteWarning: (count: number) =>
        `${count} entri perlu tinjauan/dikecualikan tidak masuk dalam penawaran`,
      pendingMetadataNote: (count: number, hasQuotation: boolean) =>
        `${count} entri menunggu metadata.${hasQuotation ? " Pemindaian otomatis berlanjut dalam jendela pemantauan." : ""}`,
      unresolvedAtIssueWarning: (count: number) =>
        `Penawaran ini diterbitkan dengan ${count} entri metadata yang belum selesai. Penyelesaian tertagih berikutnya memerlukan penawaran baru.`,
      holdingHeading: "Pemindaian folder selesai — melengkapi metadata file",
      holdingDetail: (count: number, holdBound: string | null) =>
        `${count} entri masih belum memiliki dimensi/durasi — penawaran menunggu hingga semua file lengkap` +
        (holdBound ? ` · video yang belum lengkap pindah ke tinjauan setelah ${holdBound}` : ""),
      awaitingReviewHeading: "Perlu tinjauan admin sebelum penawaran terbit",
      awaitingReviewDetail: (count: number) =>
        `Tinjau atau kecualikan ${count} entri di bawah — penawaran lengkap terbit otomatis setelah selesai.`,
      awaitingUpdatedQuote:
        "Catatan berubah — harga terbaru akan menyusul. Pembayaran tidak diterima hingga harga baru terbit.",
      feeLabel: "Biaya",
      itemsLabel: "Item",
      bytesLabel: "Byte",
      quoteSummaryCounts: (photos: number, videos: number, version: number) =>
        `${photos} foto · ${videos} video · daftar tarif v${version}`,
      recordPayment: "Catat pembayaran",
      emptyCancelled: "Dibatalkan — pemeriksaan dan penawaran otomatis dihentikan.",
      emptySettled: "Lunas dan mutakhir — tidak ada tagihan.",
      emptyAwaitingReview:
        "Folder selesai diperiksa — selesaikan entri yang perlu ditinjau di bawah untuk menerbitkan penawaran lengkap.",
      emptyAwaitingQuote:
        "Media tertagih telah diukur — menunggu penawaran otomatis. Cron akan mencoba ulang sumber selesai; selesaikan pemeriksaan jika masih berjalan.",
      emptyNothingToBill: "Tidak ada yang ditagihkan — tidak ada media tertagih di sumber ini.",
      emptyNotInspected: "Pemeriksaan belum selesai — harga belum tersedia.",
      emptySuperseded:
        "Tidak ada penawaran aktif — lihat riwayat di bawah untuk penawaran sebelumnya.",
      emptyNone: "Belum ada penawaran aktif.",
      quotationUnavailable:
        "Status penawaran otomatis tidak tersedia dari worker ini. Penawaran dan pembayaran yang tercatat tetap tersedia.",
      billingUnsettledWarning: "Penagihan belum lunas — diperlukan penawaran/pembayaran baru.",
      unappliedPaymentWarning:
        "Pembayaran daring selesai setelah penawaran berubah atau sudah lunas — tinjau dan rekonsiliasi.",
      onlinePayments: "Pembayaran daring (SumoPod)",
      paymentSessionStatuses: {
        pending: "Menunggu",
        completed: "Selesai",
        completed_unapplied: "Perlu rekonsiliasi",
        failed: "Gagal",
        expired: "Kedaluwarsa",
      },
      paymentFeeNet: (fee: string, net: string) => `Biaya ${fee} · Bersih ${net}`,
      quoteHistory: "Riwayat penawaran",
      historyFee: "biaya",
      historyItems: "item",
      historyBytes: "byte",
      pinnedRatesDetail: "Tarif terkunci dan detail item tercatat",
      toggleReview: (show: boolean, count: number) =>
        `${show ? "Sembunyikan" : "Tinjau"} ${count} entri perlu tinjauan`,
      allResolved: "Semua terselesaikan.",
      paymentInvalidAmount: "Masukkan jumlah IDR bulat",
      paymentTitle: "Catat pembayaran",
      paymentAmountLabel: "Jumlah (IDR) — harus sama dengan penawaran",
      paymentQuoteTotal: "Total penawaran:",
      paymentFixedFee: "biaya tetap",
      paymentItems: "item",
      paymentBytes: "byte",
      paymentMethodNote: "(pembayaran manual QRIS, v1)",
      paymentNoteLabel: "Catatan (opsional)",
      paymentNotePlaceholder: "Referensi transfer QRIS",
      exclude: "Kecualikan",
      backfill: "Lengkapi",
      backfillConfirm:
        "Melengkapi sekarang akan memulai hitungan penagihan entri ini dan dapat membatalkan jumlah yang harus dibayar saat ini (penawaran akan ditandai kedaluwarsa dan dihitung ulang otomatis). Lanjutkan?",
      width: "Lebar",
      height: "Tinggi",
      ms: "ms",
      rateCard: {
        nonNegativeIntError: (name: string) => `${name} harus berupa bilangan bulat non-negatif`,
        heading: "Daftar tarif",
        description:
          "Harga satuan tetap dalam IDR bulat. Mengubah akan membuat versi baru; versi lama tetap baca-saja dan penawaran mengunci versi yang digunakan.",
        versionToInspect: "Versi untuk diperiksa",
        fieldPerGbName: "Harga per GB",
        fieldMinOrderName: "Minimum pesanan",
        labelPerGb: "Harga (IDR/GB)",
        labelMinOrder: "Minimum pesanan (IDR, 0 = tanpa minimum)",
        saveNewVersion: "Simpan sebagai versi baru",
        versionHistory: "Riwayat versi (baca-saja)",
        perGbShort: "per GB",
        minOrderShort: "min pesanan",
        landingSync: {
          inSync: (version: number) => `Halaman utama (/) sinkron dengan v${version}.`,
          outOfSyncTitle: "Halaman utama (/) tidak sinkron dengan daftar tarif ini",
          outOfSyncBody: (version: number) =>
            `Halaman utama (/) yang di-prerender menampilkan tarif statis yang berbeda dari D1 v${version}. Perbarui PUBLISHED_RATE_CARD di src/billing/published-card.ts lalu deploy ulang (pnpm run deploy).`,
          diffLine: (label: string, landingVal: string, adminVal: string) =>
            `${label}: halaman utama ${landingVal} → D1 ${adminVal}`,
          copySnippet: "Salin PUBLISHED_RATE_CARD",
          copiedSnippet: "Tersalin",
        },
      },
    },
  },
};
