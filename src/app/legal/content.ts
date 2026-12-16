import type { Locale } from "../i18n";

export type LegalDocSlug = "privacy" | "terms";

/**
 * A block of legal copy.
 *
 * Text fields support two inline forms, rendered by `LegalPage`:
 *   - `**bold**`
 *   - `[label](href)` — `href` may be an absolute URL, `mailto:`, or a site
 *     path such as `/terms`.
 */
export type LegalBlock =
  | { kind: "p"; text: string }
  | { kind: "ul"; items: readonly string[] }
  | { kind: "h3"; text: string }
  | { kind: "note"; text: string };

export interface LegalSection {
  /** Stable anchor id (kebab-case, unique inside the document). */
  id: string;
  heading: string;
  blocks: readonly LegalBlock[];
}

export interface LegalDocument {
  slug: LegalDocSlug;
  eyebrow: string;
  title: string;
  /** Also used as the page meta description. */
  subtitle: string;
  /** ISO dates (yyyy-mm-dd), formatted for the active locale at render time. */
  updated: string;
  effective: string;
  sections: readonly LegalSection[];
}

export interface LegalChrome {
  privacyLabel: string;
  termsLabel: string;
  backHome: string;
  onThisPage: string;
  updatedLabel: string;
  effectiveLabel: string;
  contactTitle: string;
  contactBody: string;
  alsoRead: string;
}

/** Contact address shown in both documents and the page card. */
export const LEGAL_CONTACT_EMAIL = "tenggo.eight@gmail.com";

/** Both documents share one publication date: the day they take effect. */
export const LEGAL_UPDATED = "2026-12-16";
export const LEGAL_EFFECTIVE = "2026-12-16";

const EN_CHROME: LegalChrome = {
  privacyLabel: "Privacy Policy",
  termsLabel: "Terms of Service",
  backHome: "Back to home",
  onThisPage: "On this page",
  updatedLabel: "Last updated",
  effectiveLabel: "Effective",
  contactTitle: "Contact us",
  contactBody: "Questions about this document, privacy requests, or a problem with your order:",
  alsoRead: "Also read",
};

const ID_CHROME: LegalChrome = {
  privacyLabel: "Kebijakan Privasi",
  termsLabel: "Syarat & Ketentuan",
  backHome: "Kembali ke beranda",
  onThisPage: "Di halaman ini",
  updatedLabel: "Terakhir diperbarui",
  effectiveLabel: "Berlaku mulai",
  contactTitle: "Hubungi kami",
  contactBody:
    "Pertanyaan tentang dokumen ini, permintaan privasi, atau kendala pada pesanan Anda:",
  alsoRead: "Baca juga",
};

/* -------------------------------------------------------------------------- */
/*                            Privacy Policy — English                        */
/* -------------------------------------------------------------------------- */

const PRIVACY_EN: LegalDocument = {
  slug: "privacy",
  eyebrow: "Legal",
  title: "Privacy Policy",
  subtitle:
    "How gpot handles your account data, the files you ask us to back up, and your rights under Indonesian law.",
  updated: LEGAL_UPDATED,
  effective: LEGAL_EFFECTIVE,
  sections: [
    {
      id: "who-we-are",
      heading: "Who we are and what this policy covers",
      blocks: [
        {
          kind: "p",
          text: "gpot is a photo and video delivery service at gpot.web.id, operated by an individual in Indonesia. This policy explains what we collect and how we use it when you visit gpot, sign in with Google, request a quote, pay for a delivery, or receive a shared album link.",
        },
        {
          kind: "p",
          text: "For your account, quotes, payments and security records, we are the data controller under Indonesia's Personal Data Protection Law (UU No. 27 of 2022). For the photos and videos you send us, you are the controller and we act only as your processor, as explained in section 4.",
        },
      ],
    },
    {
      id: "what-we-collect",
      heading: "What we collect",
      blocks: [
        {
          kind: "h3",
          text: "Account data",
        },
        {
          kind: "p",
          text: "Your name, email address and Google account identifier (`sub`) come from Google sign-in. We also store your role (customer or admin) and when your account was created and last updated.",
        },
        {
          kind: "h3",
          text: "Media metadata from folder inspection",
        },
        {
          kind: "p",
          text: "When you submit a Google Drive folder link, we read it with Google's read-only Drive access (`drive.readonly`) and record file names, file types, sizes, image dimensions, video duration, Drive file identifiers and modified times. We use this to check which files can be delivered and to calculate your quote. Inspection reads file metadata; when Drive does not report an image's dimensions, we read only a small header range of that file (a few kilobytes) to measure them — we never download the full file during inspection, and we never use Drive data for advertising.",
        },
        {
          kind: "h3",
          text: "Delivery and billing data",
        },
        {
          kind: "p",
          text: "Album titles and descriptions you submit, the folder links you submit, the shared album links we deliver, issued quotes and their breakdowns, recorded payments (amount, reference note, who recorded it and when), online payment session records (order reference, provider reference, amount, provider fee and net amount, payment method type such as QRIS, status, expiry and settlement times), live upload progress while a delivery runs (run identifier, item and byte counts, speed and time remaining, cleared when the album link is delivered), and the flags, dates and any note you write that track your separate backup and broken-link reports.",
        },
        {
          kind: "h3",
          text: "Records",
        },
        {
          kind: "p",
          text: "An audit log of actions on your account and orders — by you and by the operator: which signed-in user did what, to which record, and when. It holds no photos and is kept as an append-only security and accounting record.",
        },
        {
          kind: "h3",
          text: "Technical data",
        },
        {
          kind: "p",
          text: "Only the cookies and browser storage described in section 7. We do not use analytics, advertising or tracking tools, and we set no third-party cookies.",
        },
      ],
    },
    {
      id: "how-we-use-it",
      heading: "How we use it",
      blocks: [
        {
          kind: "p",
          text: "We use personal data only to:",
        },
        {
          kind: "ul",
          items: [
            "provide the service — inspect the folder, calculate the quote, back up the files, deliver the Google Photos shared album link, and keep the separate backup for recovery;",
            "process your payment and keep payment and accounting records;",
            "sign you in, keep you signed in, and keep your account secure;",
            "reply to you when you contact us and handle deletion or data-rights requests;",
            "meet our legal obligations and prevent misuse.",
          ],
        },
        {
          kind: "p",
          text: "We do not sell your personal data, we do not share it with advertisers, and we do not use it for automated decision-making (including profiling) that has legal or similarly significant effects. Under UU PDP we rely on: performance of our contract with you, your consent (Google sign-in and processing your media), compliance with legal obligations, and our legitimate interest in keeping the service secure.",
        },
      ],
    },
    {
      id: "photos-and-clients",
      heading: "How we handle your photos and videos (and your clients' photos)",
      blocks: [
        {
          kind: "p",
          text: "For the media you send us, you are the data controller and we act only as your processor. We handle the files only as you instruct: inspect metadata, copy them into a Google Photos shared album on our Google account, keep a separate backup copy, and re-upload the album from that backup if your link stops working.",
        },
        {
          kind: "ul",
          items: [
            "**Who can access it:** only the operator, and only to check the transfer and organise the album. Nothing is edited, published, analysed or shared.",
            "**Working copies:** files are staged temporarily during transfer, and the temporary working copy is deleted once delivery is confirmed.",
            "**The shared album:** the delivered album is a Google Photos shared album. Anyone with the link can view it (and may be able to download it), so share the link only with people you trust. Google's own privacy policy applies to Google Photos.",
            "**The separate backup:** kept so we can restore a broken or deleted album. It is compressed but **not encrypted**. Access is restricted to the operator. It is kept for the life of the service, or until you ask us to delete it.",
            "**What we never do:** we do not use your media to train AI models, we do not sell it, and we never publish it as a sample or portfolio piece without your written permission.",
          ],
        },
      ],
    },
    {
      id: "sharing",
      heading: "Who we share data with",
      blocks: [
        {
          kind: "p",
          text: "We share only what is needed, and only with providers that run the service:",
        },
        {
          kind: "ul",
          items: [
            "**Google** — sign-in (Google Identity), folder inspection (Drive API, read-only) and the delivered shared album (Google Photos). Google processes that data under its own terms and privacy policy.",
            "**Cloud hosting providers** — the portal, database and sessions run on cloud infrastructure. Those providers process data on our behalf and do not use it for their own purposes.",
            "**A payment gateway** — payments are processed by a third-party payment provider (QRIS, or another method shown at checkout). We never see your bank or payment-app credentials; we receive only the payment result and references.",
            "**A backup storage provider** — stores the separate backup archive described in section 4.",
            "**Authorities** — only where the law requires it, or to protect someone's safety.",
          ],
        },
        {
          kind: "p",
          text: "Some of these providers operate outside Indonesia (including in Singapore, the United States and the European Union), so your data may be transferred to and stored in other countries. Where we transfer data out of Indonesia, we do so in line with UU PDP No. 27 of 2022 — relying on your consent, the performance of our contract with you, and the safeguards of the providers we use.",
        },
        {
          kind: "note",
          text: "gpot's use and transfer to any other app of information received from Google APIs will adhere to Google API Services User Data Policy, including the Limited Use requirements. We do not use or transfer Google user data for advertising, we do not sell it, and we do not let humans read it except to provide the service, to comply with the law, or with your consent.",
        },
      ],
    },
    {
      id: "retention",
      heading: "How long we keep data",
      blocks: [
        {
          kind: "ul",
          items: [
            "**Account data** — while your account exists, and until you ask us to delete it.",
            "**Media and the separate backup** — while the service runs; if your album link breaks or disappears, the album is re-uploaded from the backup and a new link is issued. Deleted within 3 days of your request.",
            "**Working copies** — deleted once delivery is confirmed.",
            "**Quotes, payment sessions, payment records and audit records** — kept after deletion as accounting, tax and security records, for up to 10 years where Indonesian law requires it. They contain your name, email, order and amount — no photos.",
            "**Sign-in session** — 30 days from sign-in; signing out deletes it.",
          ],
        },
        {
          kind: "p",
          text: "When you ask us to delete your data, within 3 days we delete your account, the Google Photos album we created for you, the separate backup copy and any working copies, and we confirm by email. Deleting your account also removes the album links we delivered to you.",
        },
      ],
    },
    {
      id: "cookies",
      heading: "Cookies and browser storage",
      blocks: [
        {
          kind: "p",
          text: "We use only what the service needs to work — no analytics, no advertising, no tracking cookies — so we do not show a cookie banner.",
        },
        {
          kind: "ul",
          items: [
            "`gpot_session` — keeps you signed in. 30 days, HttpOnly, SameSite=Lax.",
            "`gpot_oauth_state` — protects the Google sign-in round trip. 10 minutes, HttpOnly, SameSite=Lax.",
            "`gpot_lang` — remembers your language choice (English or Bahasa Indonesia). 1 year.",
            "`localStorage` key `gpot_lang` — remembers the same language choice in this browser.",
            "`sessionStorage` key `tsr-scroll-restoration-v1_3` — remembers your scroll position between pages in this browser tab so the Back button returns you to where you were. Cleared when the tab closes.",
            "The album list is cached in page memory for the page session only and is never written to persistent storage.",
          ],
        },
        {
          kind: "p",
          text: "You can clear cookies in your browser at any time; you will then need to sign in again.",
        },
      ],
    },
    {
      id: "security",
      heading: "How we protect data",
      blocks: [
        {
          kind: "p",
          text: "The portal is served over HTTPS only, sessions are random tokens stored server-side, and access to customer data is restricted to the operator. No method of transmission or storage is completely secure, and the separate backup is compressed but not encrypted (section 4).",
        },
      ],
    },
    {
      id: "your-rights",
      heading: "Your rights",
      blocks: [
        {
          kind: "p",
          text: "Under UU PDP No. 27 of 2022 you can ask us to:",
        },
        {
          kind: "ul",
          items: [
            "give you access to a copy of your personal data;",
            "correct inaccurate or incomplete data;",
            "delete your data (we do so within 3 days of the request);",
            "withdraw your consent (this ends the service for you);",
            "restrict or object to certain processing;",
            "provide your data in a portable format;",
            "and you may complain to the Indonesian data protection authority.",
          ],
        },
        {
          kind: "p",
          text: "Email tenggo.eight@gmail.com from the address on your account. We answer other requests within 30 days. We may need to confirm your identity before acting.",
        },
      ],
    },
    {
      id: "children",
      heading: "Children",
      blocks: [
        {
          kind: "p",
          text: "gpot is for adults: you must be at least 18 to create an account. Photos you send may show minors (for example at a wedding or event); the studio is responsible for having the right to share them, and we do not knowingly collect personal data directly from children.",
        },
      ],
    },
    {
      id: "changes",
      heading: "Changes to this policy",
      blocks: [
        {
          kind: "p",
          text: 'We may update this policy as the service changes. The "last updated" date at the top shows when. If a change materially affects you, we will tell you by email or on the portal before it takes effect.',
        },
      ],
    },
    {
      id: "contact",
      heading: "Contact",
      blocks: [
        {
          kind: "p",
          text: "Questions, requests and complaints: tenggo.eight@gmail.com. We respond to general requests within 30 days and to deletion requests within 3 days.",
        },
      ],
    },
  ],
};

/* -------------------------------------------------------------------------- */
/*                           Terms of Service — English                       */
/* -------------------------------------------------------------------------- */

const TERMS_EN: LegalDocument = {
  slug: "terms",
  eyebrow: "Legal",
  title: "Terms of Service",
  subtitle: "The agreement between you and gpot when you use the photo and video delivery service.",
  updated: LEGAL_UPDATED,
  effective: LEGAL_EFFECTIVE,
  sections: [
    {
      id: "agreement",
      heading: "These terms",
      blocks: [
        {
          kind: "p",
          text: "gpot is a photo and video delivery service at gpot.web.id, operated by an individual in Indonesia. By signing in, requesting a quote, paying for an album or using any part of the service, you agree to these terms and to our [Privacy Policy](/privacy-policy). If you do not agree, do not use the service. You must be at least 18 years old and able to enter into a contract. If you use gpot for a studio or business, you confirm you may bind it to these terms.",
        },
      ],
    },
    {
      id: "service",
      heading: "What gpot does",
      blocks: [
        {
          kind: "p",
          text: "You give us a link to a folder in your Google Drive. We inspect the folder's file metadata through Google's read-only Drive API (reading a small header range of an image only when its dimensions are missing), send you a one-time quote, and after payment is confirmed we copy the files into a Google Photos shared album and send you the album link. We also keep a separate backup copy so we can restore the album if the link stops working. gpot is an independent service. Google Drive, Google Photos and Google are trademarks of Google LLC; we are not affiliated with or endorsed by Google.",
        },
      ],
    },
    {
      id: "account",
      heading: "Your account",
      blocks: [
        {
          kind: "ul",
          items: [
            "You sign in with Google. Your account is tied to that Google account, and we receive your name, email address and Google account identifier.",
            "Keep your Google account secure. Anything done through your signed-in account is your responsibility.",
            "Give accurate details and tell us if they change.",
            "One account per Google identity. Do not share your session.",
          ],
        },
      ],
    },
    {
      id: "quotes-and-pricing",
      heading: "Quotes and pricing",
      blocks: [
        {
          kind: "ul",
          items: [
            "Quotes are calculated from the size of the media in the folder at a flat rate of Rp 5.000 per decimal GB (1 GB = 1,000,000,000 bytes), rounded up once to the nearest rupiah.",
            "The minimum order is Rp 10.000. If the calculated amount is below the minimum, the minimum payable applies.",
            "Photos and videos share one rate; there are no per-file, megapixel or duration fees.",
            "A quote is fixed for the folder contents and the price card it was issued under. If you add or change files before paying, the quote is recalculated for what the folder now contains at the rate card then in force. If you add files after paying, a new quote covers the full current contents of the folder at the rate card then in force — never a revised bill for work already delivered; any credit for the amount you already paid is arranged separately with the operator.",
            "We may change the rate card for future quotes; a quote already issued is honoured at the price it stated.",
            "System and non-media files in the folder (.DS_Store, Thumbs.db, documents, shortcuts, ZIP archives) are ignored and never billed.",
          ],
        },
      ],
    },
    {
      id: "payment",
      heading: "Payment",
      blocks: [
        {
          kind: "ul",
          items: [
            "Payment is made online through our payment gateway by QRIS, or another method shown at checkout, after you accept the quote.",
            "Pay within the expiry shown at checkout. If a payment link expires you can start a new one, at the price of the quote as issued.",
            "Delivery starts once the payment provider confirms your payment.",
            "We do not store your bank or payment-app credentials. Payment records contain the amount, order reference, method type and status.",
          ],
        },
      ],
    },
    {
      id: "delivery",
      heading: "Delivery and file limits",
      blocks: [
        {
          kind: "ul",
          items: [
            "Delivery is carried out by the operator, and timing depends on the size of the folder. No delivery deadline is guaranteed; we notify you (in the portal, or by email where you have given us one) when the album link is ready.",
            "Delivery to a Google Photos shared album follows Google Photos' limits: photos (.jpg, .jpeg, .png, .heic, .heif, .webp, .gif, .avif, .tiff) and camera RAWs (.dng, .arw, .cr2, .cr3, .nef, .raf, .orf, .pef) up to 200 MB or 200 MP; videos (.mp4, .mov) up to 4K and 10 GB per file; up to 20,000 items per shared album. Files outside those limits, or that Google Photos does not accept, are skipped or refused.",
            "Once delivered, the album is a Google Photos shared album on our Google account. The link does not expire. If the album itself ever disappears or its link stops working, report it from the portal and we re-upload the album from the separate backup and replace the link with a new Google Photos album link, shown in the portal. The old link stops working, so you will need to reshare the new link. Anyone with the link can view it, so sharing it onward is up to you. Google's terms and services govern Google Photos.",
          ],
        },
      ],
    },
    {
      id: "your-content",
      heading: "Your content and permissions",
      blocks: [
        {
          kind: "ul",
          items: [
            "You keep all rights to your photos and videos. We claim no ownership.",
            "You confirm that you own the files or have the right to share them, including any permission needed from the people shown in them — for example your clients, event guests, or parents for minors.",
            "You give us a limited, non-exclusive, royalty-free licence to store, copy, transmit and display the files only as needed to provide the service: inspect metadata, create the Google Photos album, keep the separate backup, and restore the link.",
            "We do not edit, publish, analyse, sell or share your media, and never use it as a sample or portfolio piece without your written permission.",
          ],
        },
      ],
    },
    {
      id: "separate-backup",
      heading: "Separate backup and re-upload guarantee",
      blocks: [
        {
          kind: "p",
          text: "Every delivery includes a separate backup copy of the delivered album (not of your Drive folder) at no extra cost, kept for the life of the service and accessible only to the operator, as described in the [Privacy Policy](/privacy-policy). Your delivered album link never expires. If that link stops working or the album disappears — whether through Google, an accidental deletion or a change on our side — report it from the portal and we will re-upload the album from the separate backup at no charge and give you a new Google Photos album link, shown in the portal. The old link stops working once it is replaced, so you will need to reshare the new one. This guarantee lasts for as long as gpot operates and the separate backup exists; the separate backup is compressed but not encrypted. If the infrastructure we rely on fails for reasons outside our control (force majeure), we will give you a full explanation of what happened; if a loss is caused by our fault, we will refund your payment for the affected album as set out in section 9.",
        },
      ],
    },
    {
      id: "refunds",
      heading: "Cancellation and refunds",
      blocks: [
        {
          kind: "ul",
          items: [
            "Cancellation before payment: no charge.",
            "Cancellation after payment and before the album link is delivered: we refund the amount you paid for that album.",
            "After the album link is delivered: we do not offer refunds, including for a change of mind.",
            "If we cannot deliver, or lose your media through our fault and the separate backup cannot restore it: we refund the amount you paid for the affected album.",
            "Nothing in this section limits rights you have under Indonesian consumer protection law.",
          ],
        },
      ],
    },
    {
      id: "acceptable-use",
      heading: "Acceptable use and prohibited content",
      blocks: [
        {
          kind: "p",
          text: "gpot delivers media to a Google Photos shared album, so the same baseline Google Photos applies holds here. You must not upload or send content that:",
        },
        {
          kind: "ul",
          items: [
            "is illegal, or that you do not have the right to share;",
            "is sexually explicit or involves the sexual exploitation of anyone, including minors;",
            "is violent, hateful, harassing, or promotes self-harm;",
            "is spam, malware, or a trick to mislead people;",
            "infringes anyone's copyright, trademark or privacy.",
          ],
        },
        {
          kind: "p",
          text: "You must also not misuse the service: no probing or attacking the portal, no automated scraping, no reselling or pretending to be gpot, and no using it to store files that are not a photo or video library for delivery. We may refuse a folder, remove content, or suspend an account that breaches this section, and we will report illegal content to the authorities where the law requires.",
        },
      ],
    },
    {
      id: "availability",
      heading: "Availability and changes",
      blocks: [
        {
          kind: "p",
          text: 'We work to keep the service available, but it is provided "as is" and "as available", and we do not guarantee uninterrupted or error-free operation. We rely on Google Drive and Google Photos, our cloud hosting and our backup storage — an outage or change on their side can affect delivery. We may add, change or discontinue features with reasonable notice on the portal or by email; while the separate backup is part of the service, the re-upload guarantee above applies to albums already delivered.',
        },
      ],
    },
    {
      id: "liability",
      heading: "Disclaimers and limitation of liability",
      blocks: [
        {
          kind: "p",
          text: "To the extent permitted by Indonesian law, we are not liable for indirect or consequential loss, loss of profit or opportunity, loss caused by your own sharing of an album link, or failures of third-party services. Our total liability for any claim about an album is limited to the amount you paid for that album in the 12 months before the claim. Nothing in these terms excludes liability that cannot be excluded by law, including liability for our own wilful misconduct or negligence, or your rights under the Consumer Protection Law (UU No. 8 of 1999).",
        },
      ],
    },
    {
      id: "indemnity",
      heading: "Your responsibility for claims",
      blocks: [
        {
          kind: "p",
          text: "If someone makes a claim against us because of media you sent that you did not have the right to share, you agree to cover the reasonable loss we bear, provided we tell you promptly and let you take part in the response.",
        },
      ],
    },
    {
      id: "termination",
      heading: "Closing your account",
      blocks: [
        {
          kind: "p",
          text: "You can stop using gpot at any time and ask us to delete your account. We may suspend or close an account that breaks these terms or the law. When your account is deleted, we handle data as described in the [Privacy Policy](/privacy-policy).",
        },
      ],
    },
    {
      id: "changes",
      heading: "Changes to these terms",
      blocks: [
        {
          kind: "p",
          text: 'We may update these terms as the service changes. The "last updated" date at the top shows when. If a change materially affects your order, we will tell you by email or on the portal before it takes effect. Continuing to use the service after the change means you accept the updated terms.',
        },
      ],
    },
    {
      id: "governing-law",
      heading: "Governing law and disputes",
      blocks: [
        {
          kind: "p",
          text: "These terms are governed by Indonesian law. If you have a problem, contact us first at tenggo.eight@gmail.com — we will try to resolve it in good faith. Disputes that cannot be settled go to the courts of Indonesia. These terms are published in English and Indonesian; if the versions differ, the Indonesian version prevails.",
        },
      ],
    },
    {
      id: "contact",
      heading: "Contact",
      blocks: [
        {
          kind: "p",
          text: "gpot — tenggo.eight@gmail.com (operator, Indonesia).",
        },
      ],
    },
  ],
};

/* -------------------------------------------------------------------------- */
/*                          Privacy Policy — Bahasa Indonesia                */
/* -------------------------------------------------------------------------- */

const PRIVACY_ID: LegalDocument = {
  slug: "privacy",
  eyebrow: "Legal",
  title: "Kebijakan Privasi",
  subtitle:
    "Cara gpot menangani data akun Anda, file yang Anda minta kami cadangkan, dan hak-hak Anda menurut hukum Indonesia.",
  updated: LEGAL_UPDATED,
  effective: LEGAL_EFFECTIVE,
  sections: [
    {
      id: "who-we-are",
      heading: "Siapa kami dan apa yang dicakup kebijakan ini",
      blocks: [
        {
          kind: "p",
          text: "gpot adalah layanan pengiriman foto dan video di gpot.web.id yang dijalankan oleh seorang perorangan di Indonesia. Kebijakan ini menjelaskan data apa yang kami kumpulkan dan bagaimana kami menggunakannya saat Anda mengunjungi gpot, masuk dengan Google, meminta penawaran harga, membayar pengiriman, atau menerima tautan album bersama.",
        },
        {
          kind: "p",
          text: "Untuk akun, penawaran harga, pembayaran, dan catatan keamanan Anda, kami adalah pengendali data (data controller) menurut Undang-Undang Pelindungan Data Pribadi (UU No. 27 Tahun 2022). Untuk foto dan video yang Anda kirimkan, Anda adalah pengendali data dan kami bertindak hanya sebagai pemroses data (processor) Anda, sebagaimana dijelaskan pada bagian 4.",
        },
      ],
    },
    {
      id: "what-we-collect",
      heading: "Data yang kami kumpulkan",
      blocks: [
        {
          kind: "h3",
          text: "Data akun",
        },
        {
          kind: "p",
          text: "Nama, alamat email, dan identitas akun Google (`sub`) berasal dari proses masuk dengan Google. Kami juga menyimpan peran Anda (pelanggan atau admin) serta waktu akun dibuat dan terakhir diperbarui.",
        },
        {
          kind: "h3",
          text: "Metadata media dari pemeriksaan folder",
        },
        {
          kind: "p",
          text: "Saat Anda mengirimkan tautan folder Google Drive, kami membacanya dengan akses baca-saja Google Drive (`drive.readonly`) dan mencatat nama file, jenis file, ukuran, dimensi gambar, durasi video, ID file Drive, dan waktu modifikasi. Data ini dipakai untuk memeriksa file mana yang dapat dikirim dan menghitung penawaran harga Anda. Pemeriksaan membaca metadata file; jika Drive tidak melaporkan dimensi sebuah gambar, kami hanya membaca rentang header kecil dari file tersebut (beberapa kilobyte) untuk mengukurnya — kami tidak pernah mengunduh seluruh file saat pemeriksaan, dan tidak pernah memakai data Drive untuk iklan.",
        },
        {
          kind: "h3",
          text: "Data pengiriman dan penagihan",
        },
        {
          kind: "p",
          text: "Judul dan deskripsi album yang Anda kirim, tautan folder yang Anda kirim, tautan album bersama yang kami kirimkan, penawaran harga beserta rinciannya, pembayaran yang dicatat (jumlah, catatan referensi, siapa yang mencatat dan kapan), catatan sesi pembayaran daring (referensi pesanan, referensi penyedia pembayaran, jumlah, biaya penyedia dan jumlah bersih, jenis metode pembayaran seperti QRIS, status, waktu kedaluwarsa dan penyelesaian), kemajuan unggahan langsung selama pengiriman berjalan (ID proses, jumlah item dan byte, kecepatan dan sisa waktu, dihapus saat tautan album dikirim), serta penanda, tanggal, dan catatan yang Anda tulis untuk cadangan terpisah dan laporan tautan rusak.",
        },
        {
          kind: "h3",
          text: "Catatan",
        },
        {
          kind: "p",
          text: "Log audit atas tindakan pada akun dan pesanan Anda — oleh Anda maupun oleh operator: pengguna mana yang masuk melakukan apa, terhadap catatan mana, dan kapan. Log ini tidak memuat foto dan disimpan sebagai catatan keamanan dan akuntansi yang hanya bisa ditambah (append-only).",
        },
        {
          kind: "h3",
          text: "Data teknis",
        },
        {
          kind: "p",
          text: "Hanya cookie dan penyimpanan browser yang dijelaskan pada bagian 7. Kami tidak memakai alat analitik, iklan, atau pelacakan, dan tidak menyetel cookie pihak ketiga.",
        },
      ],
    },
    {
      id: "how-we-use-it",
      heading: "Cara kami menggunakan data",
      blocks: [
        {
          kind: "p",
          text: "Kami memakai data pribadi hanya untuk:",
        },
        {
          kind: "ul",
          items: [
            "menyediakan layanan — memeriksa folder, menghitung penawaran, mencadangkan file, mengirim tautan album bersama Google Photos, dan menyimpan cadangan terpisah untuk pemulihan;",
            "memproses pembayaran Anda serta menyimpan catatan pembayaran dan akuntansi;",
            "memasukkan Anda ke sistem, menjaga sesi Anda tetap masuk, dan menjaga keamanan akun;",
            "membalas pesan Anda dan menangani permintaan penghapusan atau hak data;",
            "memenuhi kewajiban hukum dan mencegah penyalahgunaan.",
          ],
        },
        {
          kind: "p",
          text: "Kami tidak menjual data pribadi Anda, tidak membagikannya kepada pengiklan, dan tidak memakainya untuk pengambilan keputusan otomatis (termasuk profiling) yang berdampak hukum atau serupa secara signifikan. Menurut UU PDP, dasar kami adalah: pelaksanaan perjanjian dengan Anda, persetujuan Anda (masuk dengan Google dan pemrosesan media), kepatuhan pada kewajiban hukum, serta kepentingan sah kami untuk menjaga keamanan layanan.",
        },
      ],
    },
    {
      id: "photos-and-clients",
      heading: "Cara kami menangani foto dan video Anda (termasuk foto klien Anda)",
      blocks: [
        {
          kind: "p",
          text: "Untuk media yang Anda kirimkan, Anda adalah pengendali data dan kami hanya bertindak sebagai pemroses data Anda. Kami menangani file hanya sesuai instruksi Anda: memeriksa metadata, menyalinnya ke album bersama Google Photos di akun Google kami, menyimpan salinan cadangan terpisah, dan mengunggah ulang album dari cadangan itu jika tautan Anda berhenti berfungsi.",
        },
        {
          kind: "ul",
          items: [
            "**Siapa yang dapat mengakses:** hanya operator, dan hanya untuk memeriksa transfer serta merapikan album. Tidak ada yang diedit, dipublikasikan, dianalisis, atau dibagikan.",
            "**Salinan kerja:** file ditampung sementara selama transfer, dan salinan kerja sementara dihapus setelah pengiriman dikonfirmasi.",
            "**Album bersama:** album yang dikirim adalah album bersama Google Photos. Siapa pun yang memiliki tautannya dapat melihatnya (dan mungkin mengunduhnya), jadi bagikan tautan hanya kepada orang yang Anda percaya. Kebijakan privasi Google sendiri berlaku untuk Google Photos.",
            "**Cadangan terpisah:** disimpan agar kami dapat memulihkan tautan album yang rusak atau album yang hilang. File dikompresi tetapi **tidak dienkripsi**. Akses dibatasi hanya untuk operator. Cadangan disimpan selama layanan berjalan, atau sampai Anda meminta kami menghapusnya.",
            "**Yang tidak pernah kami lakukan:** kami tidak memakai media Anda untuk melatih model AI, tidak menjualnya, dan tidak pernah mempublikasikannya sebagai contoh atau portofolio tanpa izin tertulis Anda.",
          ],
        },
      ],
    },
    {
      id: "sharing",
      heading: "Dengan siapa kami membagikan data",
      blocks: [
        {
          kind: "p",
          text: "Kami hanya membagikan yang diperlukan, dan hanya kepada penyedia yang menjalankan layanan:",
        },
        {
          kind: "ul",
          items: [
            "**Google** — proses masuk (Google Identity), pemeriksaan folder (Drive API, baca-saja), dan album bersama yang dikirim (Google Photos). Google memproses data tersebut berdasarkan ketentuan dan kebijakan privasinya sendiri.",
            "**Penyedia hosting cloud** — portal, basis data, dan sesi berjalan di infrastruktur cloud. Penyedia tersebut memproses data atas nama kami dan tidak memakainya untuk kepentingan mereka sendiri.",
            "**Gerbang pembayaran** — pembayaran diproses oleh penyedia pembayaran pihak ketiga (QRIS, atau metode lain yang ditampilkan saat pembayaran). Kami tidak pernah melihat kredensial bank atau aplikasi pembayaran Anda; kami hanya menerima hasil pembayaran dan referensinya.",
            "**Penyedia penyimpanan cadangan** — menyimpan arsip cadangan terpisah yang dijelaskan pada bagian 4.",
            "**Pihak berwenang** — hanya jika diwajibkan hukum, atau untuk melindungi keselamatan seseorang.",
          ],
        },
        {
          kind: "p",
          text: "Sebagian penyedia tersebut beroperasi di luar Indonesia (termasuk di Singapura, Amerika Serikat, dan Uni Eropa), sehingga data Anda dapat dialihkan dan disimpan di negara lain. Jika kami mengalihkan data keluar dari Indonesia, kami melakukannya sesuai UU PDP No. 27 Tahun 2022 — berdasarkan persetujuan Anda, pelaksanaan perjanjian dengan Anda, dan perlindungan yang diterapkan penyedia yang kami gunakan.",
        },
        {
          kind: "note",
          text: "Penggunaan dan pengalihan oleh gpot kepada aplikasi lain atas informasi yang diterima dari Google API akan mematuhi Google API Services User Data Policy, termasuk persyaratan Limited Use. Kami tidak memakai atau mengalihkan data pengguna Google untuk iklan, tidak menjualnya, dan tidak mengizinkan manusia membacanya kecuali untuk menyediakan layanan, mematuhi hukum, atau dengan persetujuan Anda.",
        },
      ],
    },
    {
      id: "retention",
      heading: "Berapa lama kami menyimpan data",
      blocks: [
        {
          kind: "ul",
          items: [
            "**Data akun** — selama akun Anda ada, dan sampai Anda meminta kami menghapusnya.",
            "**Media dan cadangan terpisah** — selama layanan berjalan; jika tautan album Anda rusak atau hilang, album diunggah ulang dari cadangan dan tautan baru diterbitkan. Dihapus dalam 3 hari sejak permintaan Anda.",
            "**Salinan kerja** — dihapus setelah pengiriman dikonfirmasi.",
            "**Penawaran harga, sesi pembayaran, catatan pembayaran, dan log audit** — disimpan setelah penghapusan sebagai catatan akuntansi, pajak, dan keamanan, hingga 10 tahun jika diwajibkan hukum Indonesia. Catatan ini berisi nama, email, pesanan, dan jumlah — tanpa foto.",
            "**Sesi masuk** — 30 hari sejak masuk; keluar (sign out) menghapusnya.",
          ],
        },
        {
          kind: "p",
          text: "Saat Anda meminta penghapusan data, dalam 3 hari kami menghapus akun Anda, album Google Photos yang kami buat untuk Anda, salinan cadangan terpisah, dan semua salinan kerja, lalu mengonfirmasinya lewat email. Menghapus akun juga menghapus tautan album yang pernah kami kirimkan kepada Anda.",
        },
      ],
    },
    {
      id: "cookies",
      heading: "Cookie dan penyimpanan browser",
      blocks: [
        {
          kind: "p",
          text: "Kami hanya memakai yang diperlukan agar layanan berfungsi — tanpa analitik, tanpa iklan, tanpa cookie pelacakan — sehingga kami tidak menampilkan banner cookie.",
        },
        {
          kind: "ul",
          items: [
            "`gpot_session` — menjaga Anda tetap masuk. 30 hari, HttpOnly, SameSite=Lax.",
            "`gpot_oauth_state` — melindungi proses bolak-balik masuk dengan Google. 10 menit, HttpOnly, SameSite=Lax.",
            "`gpot_lang` — mengingat pilihan bahasa Anda (English atau Bahasa Indonesia). 1 tahun.",
            "Kunci `localStorage` `gpot_lang` — mengingat pilihan bahasa yang sama di browser ini.",
            "Kunci `sessionStorage` `tsr-scroll-restoration-v1_3` — mengingat posisi gulir Anda antarhalaman di tab browser ini agar tombol Kembali menampilkan posisi semula. Dihapus saat tab ditutup.",
            "Daftar album disimpan di memori halaman hanya selama sesi halaman dan tidak pernah ditulis ke penyimpanan permanen.",
          ],
        },
        {
          kind: "p",
          text: "Anda dapat menghapus cookie di browser kapan saja; setelah itu Anda perlu masuk kembali.",
        },
      ],
    },
    {
      id: "security",
      heading: "Cara kami melindungi data",
      blocks: [
        {
          kind: "p",
          text: "Portal hanya dilayani melalui HTTPS, sesi berupa token acak yang disimpan di sisi server, dan akses ke data pelanggan dibatasi hanya untuk operator. Tidak ada metode transmisi atau penyimpanan yang sepenuhnya aman, dan cadangan terpisah dikompresi tetapi tidak dienkripsi (bagian 4).",
        },
      ],
    },
    {
      id: "your-rights",
      heading: "Hak-hak Anda",
      blocks: [
        {
          kind: "p",
          text: "Menurut UU PDP No. 27 Tahun 2022, Anda dapat meminta kami untuk:",
        },
        {
          kind: "ul",
          items: [
            "memberi Anda akses ke salinan data pribadi Anda;",
            "memperbaiki data yang tidak akurat atau tidak lengkap;",
            "menghapus data Anda (kami melakukannya dalam 3 hari sejak permintaan);",
            "menarik persetujuan Anda (ini mengakhiri layanan bagi Anda);",
            "membatasi atau menolak pemrosesan tertentu;",
            "memberikan data Anda dalam format yang dapat dipindahkan;",
            "dan Anda dapat mengadu kepada otoritas pelindungan data pribadi Indonesia.",
          ],
        },
        {
          kind: "p",
          text: "Kirim email ke tenggo.eight@gmail.com dari alamat yang terdaftar di akun Anda. Kami menjawab permintaan lain dalam 30 hari. Kami mungkin perlu memastikan identitas Anda terlebih dahulu.",
        },
      ],
    },
    {
      id: "children",
      heading: "Anak-anak",
      blocks: [
        {
          kind: "p",
          text: "gpot ditujukan untuk orang dewasa: Anda harus berusia minimal 18 tahun untuk membuat akun. Foto yang Anda kirim dapat menampilkan anak-anak (misalnya di pernikahan atau acara); studio bertanggung jawab memiliki hak untuk membagikannya, dan kami tidak dengan sengaja mengumpulkan data pribadi langsung dari anak-anak.",
        },
      ],
    },
    {
      id: "changes",
      heading: "Perubahan kebijakan ini",
      blocks: [
        {
          kind: "p",
          text: 'Kami dapat memperbarui kebijakan ini seiring perubahan layanan. Tanggal "terakhir diperbarui" di bagian atas menunjukkan waktunya. Jika perubahan berdampak material pada Anda, kami akan memberi tahu lewat email atau di portal sebelum berlaku.',
        },
      ],
    },
    {
      id: "contact",
      heading: "Kontak",
      blocks: [
        {
          kind: "p",
          text: "Pertanyaan, permintaan, dan keluhan: tenggo.eight@gmail.com. Kami menjawab permintaan umum dalam 30 hari dan permintaan penghapusan dalam 3 hari.",
        },
      ],
    },
  ],
};

/* -------------------------------------------------------------------------- */
/*                         Terms of Service — Bahasa Indonesia               */
/* -------------------------------------------------------------------------- */

const TERMS_ID: LegalDocument = {
  slug: "terms",
  eyebrow: "Legal",
  title: "Syarat & Ketentuan",
  subtitle: "Perjanjian antara Anda dan gpot saat menggunakan layanan pengiriman foto dan video.",
  updated: LEGAL_UPDATED,
  effective: LEGAL_EFFECTIVE,
  sections: [
    {
      id: "agreement",
      heading: "Ketentuan ini",
      blocks: [
        {
          kind: "p",
          text: "gpot adalah layanan pengiriman foto dan video di gpot.web.id yang dijalankan oleh seorang perorangan di Indonesia. Dengan masuk, meminta penawaran harga, membayar album, atau menggunakan bagian mana pun dari layanan, Anda menyetujui ketentuan ini dan [Kebijakan Privasi](/privacy-policy) kami. Jika tidak setuju, jangan gunakan layanan. Anda harus berusia minimal 18 tahun dan cakap untuk membuat perjanjian. Jika Anda memakai gpot untuk studio atau usaha, Anda menyatakan berwenang mengikatnya pada ketentuan ini.",
        },
      ],
    },
    {
      id: "service",
      heading: "Apa yang dilakukan gpot",
      blocks: [
        {
          kind: "p",
          text: "Anda memberikan tautan ke sebuah folder di Google Drive Anda. Kami memeriksa metadata file folder itu melalui Drive API Google (baca-saja) (membaca rentang header kecil sebuah gambar hanya jika dimensinya tidak tersedia), mengirimkan penawaran harga sekali bayar, dan setelah pembayaran dikonfirmasi kami menyalin file ke album bersama Google Photos lalu mengirimkan tautan albumnya. Kami juga menyimpan salinan cadangan terpisah agar dapat memulihkan album jika tautannya berhenti berfungsi. gpot adalah layanan independen. Google Drive, Google Photos, dan Google adalah merek dagang Google LLC; kami tidak berafiliasi dengan atau didukung oleh Google.",
        },
      ],
    },
    {
      id: "account",
      heading: "Akun Anda",
      blocks: [
        {
          kind: "ul",
          items: [
            "Anda masuk dengan Google. Akun Anda terikat pada akun Google tersebut, dan kami menerima nama, alamat email, serta identitas akun Google Anda.",
            "Jaga keamanan akun Google Anda. Segala hal yang dilakukan melalui akun Anda yang sedang masuk menjadi tanggung jawab Anda.",
            "Berikan data yang akurat dan beri tahu kami jika ada perubahan.",
            "Satu akun per identitas Google. Jangan bagikan sesi Anda.",
          ],
        },
      ],
    },
    {
      id: "quotes-and-pricing",
      heading: "Penawaran harga dan tarif",
      blocks: [
        {
          kind: "ul",
          items: [
            "Penawaran dihitung dari ukuran media di folder dengan tarif tetap Rp 5.000 per GB desimal (1 GB = 1.000.000.000 byte), dibulatkan sekali ke rupiah terdekat.",
            "Minimum pesanan Rp 10.000. Jika hasil perhitungan di bawah minimum, jumlah minimum yang dibayarkan berlaku.",
            "Foto dan video memakai satu tarif; tidak ada biaya per file, megapiksel, atau durasi.",
            "Penawaran bersifat tetap untuk isi folder tersebut dan kartu tarif saat penawaran diterbitkan. Jika Anda menambah atau mengubah file sebelum membayar, penawaran dihitung ulang untuk isi folder saat itu dengan kartu tarif yang berlaku saat itu. Jika Anda menambah file setelah membayar, penawaran baru mencakup seluruh isi folder saat itu dengan kartu tarif yang berlaku saat itu — bukan revisi tagihan atas pekerjaan yang sudah dikirim; kredit atas jumlah yang sudah Anda bayarkan diatur terpisah dengan operator.",
            "Kami dapat mengubah kartu tarif untuk penawaran berikutnya; penawaran yang sudah diterbitkan dihormati sesuai harga yang tercantum.",
            "File sistem dan non-media di folder (.DS_Store, Thumbs.db, dokumen, pintasan, arsip ZIP) diabaikan dan tidak ditagihkan.",
          ],
        },
      ],
    },
    {
      id: "payment",
      heading: "Pembayaran",
      blocks: [
        {
          kind: "ul",
          items: [
            "Pembayaran dilakukan secara daring melalui gerbang pembayaran kami dengan QRIS, atau metode lain yang ditampilkan saat pembayaran, setelah Anda menyetujui penawaran.",
            "Bayar sebelum batas waktu kedaluwarsa yang tertera saat pembayaran. Jika tautan pembayaran kedaluwarsa, Anda dapat membuat yang baru dengan harga penawaran sesuai yang diterbitkan.",
            "Pengiriman dimulai setelah penyedia pembayaran mengonfirmasi pembayaran Anda.",
            "Kami tidak menyimpan kredensial bank atau aplikasi pembayaran Anda. Catatan pembayaran berisi jumlah, referensi pesanan, jenis metode, dan status.",
          ],
        },
      ],
    },
    {
      id: "delivery",
      heading: "Pengiriman dan batas file",
      blocks: [
        {
          kind: "ul",
          items: [
            "Pengiriman dikerjakan oleh operator, dan lamanya bergantung pada ukuran folder. Tidak ada tenggat pengiriman yang dijamin; kami memberi tahu Anda (di portal, atau lewat email jika Anda memberikannya) begitu tautan album siap.",
            "Pengiriman ke album bersama Google Photos mengikuti batas Google Photos: foto (.jpg, .jpeg, .png, .heic, .heif, .webp, .gif, .avif, .tiff) dan RAW kamera (.dng, .arw, .cr2, .cr3, .nef, .raf, .orf, .pef) hingga 200 MB atau 200 MP; video (.mp4, .mov) hingga 4K dan 10 GB per file; hingga 20.000 item per album bersama. File di luar batas tersebut, atau yang tidak diterima Google Photos, akan dilewati atau ditolak.",
            "Setelah dikirim, album tersebut adalah album bersama Google Photos di akun Google kami. Tautannya tidak kedaluwarsa. Jika album itu sendiri hilang atau tautannya berhenti berfungsi, laporkan dari portal dan kami akan mengunggah ulang album dari cadangan terpisah serta mengganti tautannya dengan tautan album Google Photos yang baru, yang ditampilkan di portal. Tautan lama berhenti berfungsi, sehingga Anda perlu membagikan ulang tautan barunya. Siapa pun yang memiliki tautan dapat melihatnya, sehingga membagikannya lebih lanjut menjadi tanggung jawab Anda. Ketentuan dan layanan Google berlaku untuk Google Photos.",
          ],
        },
      ],
    },
    {
      id: "your-content",
      heading: "Konten dan izin Anda",
      blocks: [
        {
          kind: "ul",
          items: [
            "Anda tetap memegang semua hak atas foto dan video Anda. Kami tidak mengklaim kepemilikan apa pun.",
            "Anda menyatakan memiliki file tersebut atau berhak membagikannya, termasuk izin yang diperlukan dari orang-orang yang tampil di dalamnya — misalnya klien Anda, tamu acara, atau orang tua untuk anak di bawah umur.",
            "Anda memberi kami lisensi terbatas, non-eksklusif, dan bebas royalti untuk menyimpan, menyalin, mengirimkan, dan menampilkan file hanya seperlunya untuk menyediakan layanan: memeriksa metadata, membuat album Google Photos, menyimpan cadangan terpisah, dan memulihkan tautan.",
            "Kami tidak mengedit, mempublikasikan, menganalisis, menjual, atau membagikan media Anda, dan tidak pernah memakainya sebagai contoh atau portofolio tanpa izin tertulis Anda.",
          ],
        },
      ],
    },
    {
      id: "separate-backup",
      heading: "Cadangan terpisah dan jaminan unggah ulang",
      blocks: [
        {
          kind: "p",
          text: "Setiap pengiriman menyertakan salinan cadangan terpisah dari album yang dikirim (bukan folder Drive Anda) tanpa biaya tambahan, disimpan selama layanan berjalan, dan hanya dapat diakses operator, sebagaimana dijelaskan dalam [Kebijakan Privasi](/privacy-policy). Tautan album yang sudah Anda terima tidak pernah kedaluwarsa. Jika tautan itu berhenti berfungsi atau albumnya hilang — karena Google, terhapus tidak sengaja, atau perubahan dari pihak kami — laporkan dari portal dan kami akan mengunggah ulang album dari cadangan terpisah tanpa biaya dan memberi Anda tautan album Google Photos yang baru, yang ditampilkan di portal. Tautan lama berhenti berfungsi setelah diganti, sehingga Anda perlu membagikan ulang tautan barunya. Jaminan ini berlaku selama gpot beroperasi dan cadangan terpisah tersedia; cadangan terpisah dikompresi tetapi tidak dienkripsi. Jika infrastruktur yang kami andalkan gagal karena sebab di luar kendali kami (force majeure), kami akan memberikan penjelasan lengkap mengenai apa yang terjadi; jika kehilangan terjadi karena kesalahan kami, kami akan mengembalikan pembayaran Anda untuk album yang terdampak sebagaimana diatur pada bagian 9.",
        },
      ],
    },
    {
      id: "refunds",
      heading: "Pembatalan dan pengembalian dana",
      blocks: [
        {
          kind: "ul",
          items: [
            "Pembatalan sebelum pembayaran: tidak dikenakan biaya.",
            "Pembatalan setelah pembayaran dan sebelum tautan album dikirim: kami mengembalikan jumlah yang Anda bayarkan untuk album tersebut.",
            "Setelah tautan album dikirim: kami tidak menawarkan pengembalian dana, termasuk karena berubah pikiran.",
            "Jika kami tidak dapat mengirim, atau kehilangan media Anda karena kesalahan kami dan cadangan terpisah tidak dapat memulihkannya: kami mengembalikan jumlah yang Anda bayarkan untuk album yang terdampak.",
            "Tidak ada dalam bagian ini yang membatasi hak Anda menurut undang-undang perlindungan konsumen Indonesia.",
          ],
        },
      ],
    },
    {
      id: "acceptable-use",
      heading: "Penggunaan yang wajar dan konten terlarang",
      blocks: [
        {
          kind: "p",
          text: "gpot mengirim media ke album bersama Google Photos, sehingga batas dasar yang berlaku di Google Photos juga berlaku di sini. Anda tidak boleh mengunggah atau mengirim konten yang:",
        },
        {
          kind: "ul",
          items: [
            "melanggar hukum, atau yang tidak berhak Anda bagikan;",
            "bersifat seksual eksplisit atau melibatkan eksploitasi seksual siapa pun, termasuk anak di bawah umur;",
            "bersifat kekerasan, penuh kebencian, melecehkan, atau mendorong menyakiti diri;",
            "merupakan spam, malware, atau tipuan untuk menyesatkan orang;",
            "melanggar hak cipta, merek dagang, atau privasi siapa pun.",
          ],
        },
        {
          kind: "p",
          text: "Anda juga tidak boleh menyalahgunakan layanan: tidak boleh memeriksa atau menyerang portal, melakukan scraping otomatis, menjual kembali atau berpura-pura menjadi gpot, dan tidak boleh memakainya untuk menyimpan file yang bukan pustaka foto atau video untuk dikirim. Kami dapat menolak folder, menghapus konten, atau menangguhkan akun yang melanggar bagian ini, dan akan melaporkan konten ilegal kepada pihak berwenang jika diwajibkan hukum.",
        },
      ],
    },
    {
      id: "availability",
      heading: "Ketersediaan dan perubahan",
      blocks: [
        {
          kind: "p",
          text: 'Kami berupaya menjaga layanan tetap tersedia, tetapi layanan disediakan "sebagaimana adanya" dan "sebagaimana tersedia", dan kami tidak menjamin operasi tanpa gangguan atau bebas kesalahan. Kami bergantung pada Google Drive dan Google Photos, hosting cloud, serta penyimpanan cadangan — gangguan atau perubahan di pihak mereka dapat memengaruhi pengiriman. Kami dapat menambah, mengubah, atau menghentikan fitur dengan pemberitahuan yang wajar di portal atau lewat email; selama cadangan terpisah masih menjadi bagian layanan, jaminan unggah ulang di atas berlaku untuk album yang sudah dikirim.',
        },
      ],
    },
    {
      id: "liability",
      heading: "Penafian dan batasan tanggung jawab",
      blocks: [
        {
          kind: "p",
          text: "Sejauh diizinkan hukum Indonesia, kami tidak bertanggung jawab atas kerugian tidak langsung atau konsekuensial, kehilangan keuntungan atau peluang, kerugian akibat pembagian tautan album oleh Anda sendiri, atau kegagalan layanan pihak ketiga. Total tanggung jawab kami atas klaim apa pun tentang sebuah album dibatasi sebesar jumlah yang Anda bayarkan untuk album tersebut dalam 12 bulan sebelum klaim. Tidak ada dalam ketentuan ini yang mengecualikan tanggung jawab yang tidak dapat dikecualikan menurut hukum, termasuk tanggung jawab atas kesengajaan atau kelalaian kami, atau hak Anda menurut Undang-Undang Perlindungan Konsumen (UU No. 8 Tahun 1999).",
        },
      ],
    },
    {
      id: "indemnity",
      heading: "Tanggung jawab Anda atas klaim",
      blocks: [
        {
          kind: "p",
          text: "Jika seseorang mengajukan klaim terhadap kami karena media yang Anda kirim tidak berhak Anda bagikan, Anda setuju menanggung kerugian wajar yang kami alami, dengan syarat kami memberi tahu Anda dengan segera dan mengizinkan Anda ikut menangani tanggapan.",
        },
      ],
    },
    {
      id: "termination",
      heading: "Menutup akun Anda",
      blocks: [
        {
          kind: "p",
          text: "Anda dapat berhenti memakai gpot kapan saja dan meminta kami menghapus akun Anda. Kami dapat menangguhkan atau menutup akun yang melanggar ketentuan ini atau hukum. Saat akun Anda dihapus, kami menangani data sebagaimana dijelaskan dalam [Kebijakan Privasi](/privacy-policy).",
        },
      ],
    },
    {
      id: "changes",
      heading: "Perubahan ketentuan ini",
      blocks: [
        {
          kind: "p",
          text: 'Kami dapat memperbarui ketentuan ini seiring perubahan layanan. Tanggal "terakhir diperbarui" di bagian atas menunjukkan waktunya. Jika perubahan berdampak material pada pesanan Anda, kami akan memberi tahu lewat email atau di portal sebelum berlaku. Tetap memakai layanan setelah perubahan berarti Anda menerima ketentuan yang diperbarui.',
        },
      ],
    },
    {
      id: "governing-law",
      heading: "Hukum yang berlaku dan sengketa",
      blocks: [
        {
          kind: "p",
          text: "Ketentuan ini diatur oleh hukum Indonesia. Jika ada masalah, hubungi kami dulu di tenggo.eight@gmail.com — kami akan berusaha menyelesaikannya dengan itikad baik. Sengketa yang tidak dapat diselesaikan diajukan ke pengadilan di Indonesia. Ketentuan ini diterbitkan dalam bahasa Inggris dan bahasa Indonesia; jika terdapat perbedaan, versi bahasa Indonesia yang berlaku.",
        },
      ],
    },
    {
      id: "contact",
      heading: "Kontak",
      blocks: [
        {
          kind: "p",
          text: "gpot — tenggo.eight@gmail.com (operator, Indonesia).",
        },
      ],
    },
  ],
};

export const LEGAL_DOCS: Record<Locale, Record<LegalDocSlug, LegalDocument>> = {
  en: { privacy: PRIVACY_EN, terms: TERMS_EN },
  id: { privacy: PRIVACY_ID, terms: TERMS_ID },
};

export const LEGAL_CHROME: Record<Locale, LegalChrome> = {
  en: EN_CHROME,
  id: ID_CHROME,
};
